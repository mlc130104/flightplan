import chalk from 'chalk'
import { Command } from 'commander'
import path from 'node:path'

import { CABINS } from '../core/consts.js'
import { Engine } from '../core/Engine.js'
import { Query } from '../core/Query.js'
import { addDays, validAirportCode, validDate } from '../core/utils.js'
import {
  cleanupOrphanedAssets,
  ingestParsedAwards,
  parseRequestsFromDb,
  saveResultsRequest
} from '../db/ingest.js'
import { FlightplanDb } from '../db/repository.js'
import { hasEngineModule, listEngineModules } from '../engines/index.js'
import { runOfflineMockSearch } from '../engines/mock/index.js'
import { createApp } from '../server/app.js'
import type { Cabin } from '../types.js'

function buildDateRange(start: string, end: string): string[] {
  const dates: string[] = []
  let curr = start
  while (curr <= end) {
    dates.push(curr)
    curr = addDays(curr, 1)
  }
  return dates
}

export function buildCli(): Command {
  const program = new Command()

  program
    .name('flightplan')
    .description('Flightplan 2.0 — airline award availability scraper, parser, and explorer')
    .version('2.0.0-alpha.1')

  program
    .command('auth')
    .description('Launch a persistent browser to authenticate an airline account (handles 2FA/OTP)')
    .argument('<engine>', 'Airline engine code (e.g., NH, CX)')
    .option('-a, --account <name>', 'Profile account identifier', 'default')
    .option('--profile-dir <dir>', 'Custom Playwright persistent profile directory')
    .option('--timeout <sec>', 'Interactive timeout in seconds', (v) => Number(v), 300)
    .action(async (engineId: string, opts) => {
      const id = engineId.toUpperCase()
      if (!hasEngineModule(id)) {
        console.error(chalk.red(`Unsupported engine: ${id}`))
        process.exitCode = 1
        return
      }

      const engine = Engine.fromId(id)
      try {
        console.log(chalk.cyan(`Opening persistent browser for ${id} (account: ${opts.account})...`))
        const { profileDir, loggedIn } = await engine.authenticate({
          account: opts.account,
          profileDir: opts.profileDir,
          timeoutMs: opts.timeout * 1000
        })
        if (loggedIn) {
          console.log(chalk.green(`Authenticated ${id} session saved to ${profileDir}`))
        } else {
          console.log(chalk.yellow(`Session saved to ${profileDir}, but login state could not be confirmed yet.`))
        }
      } finally {
        await engine.close()
      }
    })

  program
    .command('search')
    .description('Search an airline website for award availability over a date range')
    .requiredOption('-w, --website <engine>', 'Airline engine code (e.g., NH, CX, MOCK)')
    .requiredOption('-f, --from <iata>', 'Origin 3-letter IATA code')
    .requiredOption('-t, --to <iata>', 'Destination 3-letter IATA code')
    .requiredOption('-s, --start <date>', 'Start date (YYYY-MM-DD)')
    .option('-e, --end <date>', 'End date (YYYY-MM-DD, defaults to start date)')
    .option('-c, --cabin <cabin>', 'Cabin (first, business, premium, economy)', 'business')
    .option('-q, --quantity <n>', 'Number of seats', (v) => Number(v), 1)
    .option('-o, --oneway', 'One-way search only', false)
    .option('-p, --partners', 'Include partner awards', false)
    .option('-a, --account <name>', 'Profile account identifier', 'default')
    .option('--headless', 'Run browser headless', false)
    .option('--no-parse', 'Skip parsing results into awards table')
    .option('--force', 'Re-run queries even if already stored in database', false)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .option('--data-dir <dir>', 'Directory for saved raw HTML/JSON/screenshots', 'data')
    .action(async (opts) => {
      const engineId = String(opts.website).toUpperCase()
      if (!hasEngineModule(engineId)) {
        console.error(chalk.red(`Unsupported engine: ${engineId}`))
        process.exitCode = 1
        return
      }

      const fromCity = String(opts.from).toUpperCase()
      const toCity = String(opts.to).toUpperCase()
      const startDate = String(opts.start)
      const endDate = String(opts.end ?? opts.start)
      const cabin = String(opts.cabin).toLowerCase() as Cabin

      if (!validAirportCode(fromCity) || !validAirportCode(toCity)) {
        console.error(chalk.red(`Invalid airport code(s): ${fromCity} -> ${toCity}`))
        process.exitCode = 1
        return
      }
      if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) {
        console.error(chalk.red(`Invalid date range: ${startDate}..${endDate}`))
        process.exitCode = 1
        return
      }
      if (!(cabin in CABINS)) {
        console.error(chalk.red(`Invalid cabin: ${cabin}`))
        process.exitCode = 1
        return
      }

      const db = new FlightplanDb(opts.db)
      const dates = buildDateRange(startDate, endDate)
      let engine: Engine | null = null

      try {
        if (engineId !== 'MOCK') {
          engine = Engine.fromId(engineId)
          await engine.initialize({
            account: opts.account,
            headless: opts.headless
          })
        }

        let searched = 0
        let skipped = 0
        let savedAwards = 0

        for (const departDate of dates) {
          const returnDate = opts.oneway ? null : departDate
          if (!opts.force) {
            const existing = db.findExistingRequest({
              engine: engineId,
              fromCity,
              toCity,
              departDate,
              returnDate,
              cabin,
              quantity: opts.quantity
            })
            if (existing) {
              skipped += 1
              continue
            }
          }

          const stem = `${engineId}-${fromCity}-${toCity}-${departDate}-${Date.now()}`
          const query = new Query({
            partners: opts.partners,
            cabin,
            quantity: opts.quantity,
            fromCity,
            toCity,
            departDate,
            returnDate,
            json: { path: path.join(opts.dataDir, `${stem}.json`), gzip: true },
            html: { path: path.join(opts.dataDir, `${stem}.html`), gzip: true },
            screenshot: engineId === 'MOCK' ? {} : { path: path.join(opts.dataDir, `${stem}.png`) }
          })

          const results =
            engineId === 'MOCK'
              ? await runOfflineMockSearch(query)
              : await engine!.search(query)

          searched += 1
          const requestId = saveResultsRequest(db, results)

          if (!results.ok) {
            console.error(chalk.red(`[${departDate}] Search error: ${results.error?.message}`))
            continue
          }

          if (opts.parse) {
            const awards = results.awards
            const ids = ingestParsedAwards(db, requestId, awards)
            savedAwards += ids.length
            console.log(
              chalk.green(`[${departDate}] Saved ${ids.length} award rows (${awards.length} fares)`)
            )
          } else {
            console.log(chalk.cyan(`[${departDate}] Captured raw assets (request #${requestId})`))
          }
        }

        console.log(
          chalk.bold(
            `Done: ${searched} searched, ${skipped} skipped, ${savedAwards} award rows saved.`
          )
        )
      } finally {
        if (engine) {
          await engine.close()
        }
        db.close()
      }
    })

  program
    .command('parse')
    .description('Parse stored raw request assets into the SQLite awards table')
    .option('-w, --website <engine>', 'Filter by engine code (e.g., NH, CX)')
    .option('--force', 'Re-parse all requests, even those already parsed', false)
    .option('-v, --verbose', 'Print each parsed award', false)
    .option('--prune-failed', 'Delete failed requests and their asset files', false)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .action((opts) => {
      if (opts.website && !hasEngineModule(opts.website)) {
        console.error(chalk.red(`Unsupported engine: ${opts.website}`))
        process.exitCode = 1
        return
      }

      const db = new FlightplanDb(opts.db)
      try {
        const summary = parseRequestsFromDb(db, {
          engine: opts.website,
          force: opts.force,
          pruneFailed: opts.pruneFailed,
          onParsedAward: opts.verbose
            ? (award) => {
                const flight = award.flight!
                const segs = flight.segments.map((s) => s.flight).join('-')
                console.log(
                  `  [${flight.fromCity} -> ${flight.toCity}] ${flight.date} ${segs} (${award.mileageCost ?? '?'} mi): ${award.fareToken()}`
                )
              }
            : undefined
        })

        for (const fail of summary.failed) {
          console.error(chalk.red(`Request #${fail.requestId} failed: ${fail.error}`))
        }
        console.log(
          chalk.green(
            `Processed ${summary.processed} request(s), saved ${summary.awardsSaved} award row(s), ${summary.failed.length} failed.`
          )
        )
      } finally {
        db.close()
      }
    })

  program
    .command('stats')
    .description('Print database request, award, and route summary statistics')
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      try {
        const stats = db.getStats()
        console.log(
          chalk.bold(
            `Database (${opts.db}): ${stats.totalRequests} requests, ${stats.totalAwards} awards`
          )
        )
        if (stats.routes.length === 0) {
          console.log('  (no awards stored)')
          return
        }
        for (const r of stats.routes) {
          console.log(
            `  ${r.engine.padEnd(4)} ${r.fromCity} -> ${r.toCity}  ${String(r.awardCount).padStart(4)} awards  (${r.minDate}..${r.maxDate})`
          )
        }
      } finally {
        db.close()
      }
    })

  program
    .command('cleanup')
    .description('Remove orphaned asset files on disk and requests with missing assets')
    .option('--dry-run', 'Show what would be deleted without modifying disk or DB', false)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .option('--data-dir <dir>', 'Directory containing raw assets', 'data')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      try {
        const summary = cleanupOrphanedAssets(db, opts.dataDir, { dryRun: opts.dryRun })
        const prefix = opts.dryRun ? '[dry-run] Would remove' : 'Removed'
        console.log(
          `${prefix} ${summary.removedRequests} orphaned request(s) and ${summary.removedFiles.length} orphaned file(s).`
        )
      } finally {
        db.close()
      }
    })

  program
    .command('server')
    .description('Launch the Flightplan Express API server')
    .option('--port <port>', 'HTTP port', (v) => Number(v), Number(process.env.PORT ?? 5000))
    .option('--db <path>', 'SQLite database path', process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      const app = createApp(db)
      const server = app.listen(opts.port, () => {
        console.log(
          chalk.green(`Flightplan API server listening on http://localhost:${opts.port} (db: ${opts.db})`)
        )
      })
      server.on('error', (err) => {
        console.error(chalk.red(`Server error: ${err.message}`))
        db.close()
        process.exit(1)
      })
      const shutdown = () => {
        server.close(() => {
          db.close()
          process.exit(0)
        })
      }
      process.on('SIGINT', shutdown)
      process.on('SIGTERM', shutdown)
    })

  program.addHelpText(
    'after',
    '\nRegistered engines:\n' +
      listEngineModules()
        .map((m) => `  ${m.config.id.padEnd(6)} ${m.config.name}`)
        .join('\n')
  )

  return program
}
