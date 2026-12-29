import chalk from 'chalk'
import { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import {
  importBundle,
  isFlightplanBundlePayload,
  serializeExportTransfer
} from '../core/bundleTransfer.js'
import { CABINS } from '../core/consts.js'
import {
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_SEARCH_SETTINGS,
  type ExportFormat
} from '../core/defaults.js'
import { Engine, type BrowserChannel } from '../core/Engine.js'
import { importOfflineCapture } from '../core/offlineImport.js'
import { Query } from '../core/Query.js'
import {
  cleanupAssets,
  ingestParsedAwards,
  parseRequestsFromDb,
  saveResultsRequest
} from '../db/ingest.js'
import { FlightplanDb } from '../db/repository.js'
import { getEngineModule, hasEngineModule, listEngineModules } from '../engines/index.js'
import { runOfflineMockSearch } from '../engines/mock/index.js'
import { AccountSessionManager } from '../server/accounts.js'
import { createApp } from '../server/app.js'
import { LiveSearchQueue } from '../server/liveQueue.js'
import { SystemNotifier } from '../server/notifier.js'
import type { Cabin } from '../types.js'
import { planSearchDates } from './dateRules.js'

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
    .option('--profile-dir <dir>', 'Custom persistent browser profile directory')
    .option('--channel <channel>', 'Browser channel (chrome, msedge, chromium)', 'chrome')
    .option('--cdp-url <url>', 'Attach to an existing Chrome/Edge CDP endpoint')
    .option('--timeout <sec>', 'Interactive sign-in timeout in seconds', (v) => Number(v), 300)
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
          channel: opts.channel as BrowserChannel,
          cdpUrl: opts.cdpUrl,
          lockOwner: 'cli',
          timeoutMs: opts.timeout * 1000,
          onPrompt: (msg) => {
            console.log(chalk.yellow(msg))
          }
        })
        if (loggedIn) {
          console.log(chalk.green(`Authenticated ${id} session saved to ${profileDir}`))
        } else {
          console.error(
            chalk.yellow(
              `Session saved to ${profileDir}, but login state was not confirmed within ${opts.timeout}s.`
            )
          )
          process.exitCode = 1
        }
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
      } finally {
        await engine.close()
      }
    })

  program
    .command('search')
    .description('Search an airline website for award availability over a date range')
    .requiredOption('-w, --website <engine>', 'Airline engine code (e.g., NH, CX, AS, AV, BA, MOCK)')
    .requiredOption('-f, --from <iata>', 'Origin 3-letter IATA code')
    .requiredOption('-t, --to <iata>', 'Destination 3-letter IATA code')
    .requiredOption('-s, --start <date>', 'Start date (YYYY-MM-DD)')
    .option('-e, --end <date>', 'End date (YYYY-MM-DD, defaults to start date)')
    .option(
      '-c, --cabin <cabin>',
      'Cabin (economy, premium, business, first)',
      DEFAULT_SEARCH_SETTINGS.cabin
    )
    .option('-q, --quantity <n>', 'Number of seats', (v) => Number(v), DEFAULT_SEARCH_SETTINGS.quantity)
    .option('-o, --oneway', 'One-way search (default)', DEFAULT_SEARCH_SETTINGS.oneWay)
    .option('--roundtrip', 'Round-trip search (requires --return-date or --trip-days)', false)
    .option('--return-date <date>', 'Fixed return date (YYYY-MM-DD) for roundtrip search')
    .option('--trip-days <days>', 'Roundtrip length in local calendar days', (v) => Number(v))
    .option('--include-reverse-boundary', 'Include legacy reverse boundary check', false)
    .option('-p, --partners', 'Include partner awards (default)', DEFAULT_SEARCH_SETTINGS.partners)
    .option('--no-partners', 'Exclude partner awards')
    .option('-a, --account <name>', 'Profile account identifier', 'default')
    .option('--profile-dir <dir>', 'Custom persistent browser profile directory')
    .option('--channel <channel>', 'Browser channel (chrome, msedge, chromium)', 'chrome')
    .option('--cdp-url <url>', 'Attach to an existing Chrome/Edge CDP endpoint')
    .option(
      '--auth-timeout <sec>',
      'Interactive sign-in timeout in seconds when not logged in',
      (v) => Number(v),
      300
    )
    .option('--no-interactive-auth', 'Fail immediately if not signed in instead of waiting in browser')
    .option(
      '--ttl-hours <hours>',
      'Freshness TTL in hours before re-searching',
      (v) => Number(v),
      DEFAULT_SEARCH_SETTINGS.freshnessTtlHours
    )
    .option('--headless', 'Run browser headless', false)
    .option('--no-parse', 'Skip parsing results into awards table')
    .option('--force', 'Re-run queries even if fresh in database', false)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .option('--data-dir <dir>', 'Directory for saved raw HTML/JSON/screenshots', 'data')
    .action(async (opts) => {
      const engineId = String(opts.website).toUpperCase()
      if (!hasEngineModule(engineId)) {
        console.error(chalk.red(`Unsupported engine: ${engineId}`))
        process.exitCode = 1
        return
      }

      const mod = getEngineModule(engineId)
      const fromCity = String(opts.from).toUpperCase()
      const toCity = String(opts.to).toUpperCase()
      const startDate = String(opts.start)
      const endDate = String(opts.end ?? opts.start)
      const cabin = String(opts.cabin).toLowerCase() as Cabin
      const isRoundtrip = Boolean(opts.roundtrip || opts.returnDate || opts.tripDays !== undefined)
      const oneway = !isRoundtrip

      let plannedPairs
      try {
        plannedPairs = planSearchDates({
          fromCity,
          toCity,
          startDate,
          endDate,
          cabin,
          quantity: opts.quantity,
          oneway,
          returnDate: opts.returnDate,
          tripDays: opts.tripDays,
          includeReverseBoundary: Boolean(opts.includeReverseBoundary),
          config: mod.config
        })
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
        return
      }

      const db = new FlightplanDb(opts.db)
      let engine: Engine | null = null

      try {
        if (engineId !== 'MOCK') {
          engine = Engine.fromId(engineId)
          await engine.initialize({
            account: opts.account,
            profileDir: opts.profileDir,
            channel: opts.channel as BrowserChannel,
            cdpUrl: opts.cdpUrl,
            headless: opts.headless,
            interactiveAuth: !opts.headless && opts.interactiveAuth !== false,
            authTimeoutMs: opts.authTimeout * 1000,
            lockOwner: 'cli',
            onAuthPrompt: (msg) => {
              console.log(chalk.yellow(msg))
            },
            onAuthSuccess: () => {
              console.log(
                chalk.green(`[${engineId}] Sign-in detected — continuing search in warm session...`)
              )
            }
          })
        }

        let searched = 0
        let skipped = 0
        let savedAwards = 0

        for (const pair of plannedPairs) {
          const legFrom = pair.reverse ? toCity : fromCity
          const legTo = pair.reverse ? fromCity : toCity
          if (!opts.force) {
            const existing = db.findFreshSuccessfulRequest(
              {
                engine: engineId,
                accountScope: opts.account,
                partners: Boolean(opts.partners),
                fromCity: legFrom,
                toCity: legTo,
                departDate: pair.departDate,
                returnDate: pair.returnDate,
                cabin,
                quantity: opts.quantity
              },
              opts.ttlHours
            )
            if (existing) {
              skipped += 1
              continue
            }
          }

          const stem = `${engineId}-${legFrom}-${legTo}-${pair.departDate}-${Date.now()}`
          const query = new Query({
            partners: opts.partners,
            cabin,
            quantity: opts.quantity,
            fromCity: legFrom,
            toCity: legTo,
            departDate: pair.departDate,
            returnDate: pair.returnDate,
            json: { path: path.join(opts.dataDir, `${stem}.json`), gzip: true },
            html: { path: path.join(opts.dataDir, `${stem}.html`), gzip: true },
            screenshot: engineId === 'MOCK' ? {} : { path: path.join(opts.dataDir, `${stem}.png`) }
          })

          const results =
            engineId === 'MOCK'
              ? await runOfflineMockSearch(query)
              : await engine!.search(query)

          searched += 1
          const requestId = saveResultsRequest(db, results, {
            accountScope: opts.account,
            source: 'search'
          })

          if (!results.ok) {
            console.error(chalk.red(`[${pair.departDate}] Search error: ${results.error?.message}`))
            continue
          }

          if (opts.parse) {
            const awards = results.awards
            const ids = ingestParsedAwards(db, requestId, awards, {
              parserVersion: mod.config.parserVersion,
              requestFromCity: legFrom,
              requestToCity: legTo
            })
            savedAwards += ids.length
            console.log(
              chalk.green(`[${pair.departDate}] Saved ${ids.length} award rows (${awards.length} offers)`)
            )
          } else {
            console.log(chalk.cyan(`[${pair.departDate}] Captured raw assets (request #${requestId})`))
          }
        }

        console.log(
          chalk.bold(
            `Done: ${searched} searched, ${skipped} skipped, ${savedAwards} award rows saved.`
          )
        )
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
      } finally {
        if (engine) {
          await engine.close()
        }
        db.close()
      }
    })

  program
    .command('export')
    .description('Export cached search results as Portable JSON (flightplan-bundle/v1) or CSV')
    .option('-o, --out <path>', 'Output file path (prints to stdout when omitted)')
    .option('--format <format>', 'Export format (json or csv)', DEFAULT_EXPORT_SETTINGS.format)
    .option('-w, --engine <codes>', 'Comma-separated airline engine codes (e.g., CX,AS)')
    .option('-f, --from <codes>', 'Comma-separated origin IATA/metro codes (e.g., HKG,TPE)')
    .option('-t, --to <codes>', 'Comma-separated destination IATA/metro codes (e.g., TYO,LON)')
    .option('-s, --start <date>', 'Start flight date (YYYY-MM-DD)')
    .option('-e, --end <date>', 'End flight date (YYYY-MM-DD)')
    .option('-c, --cabin <cabins>', 'Comma-separated cabins (economy,premium,business,first)')
    .option('--open-only', 'Exclude waitlisted offers', !DEFAULT_EXPORT_SETTINGS.includeWaitlisted)
    .option('--no-scratchpad', 'Exclude Scratchpad pinned candidates (JSON only)')
    .option('--gzip', 'Compress output with gzip (.gz)', DEFAULT_EXPORT_SETTINGS.gzip)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .action((opts) => {
      const format = String(opts.format).toLowerCase() as ExportFormat
      if (format !== 'json' && format !== 'csv') {
        console.error(chalk.red(`Unsupported export format: ${opts.format} (expected json or csv)`))
        process.exitCode = 1
        return
      }
      const parseList = (raw?: string) =>
        raw
          ? raw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined

      const gzip = Boolean(opts.gzip || (typeof opts.out === 'string' && opts.out.toLowerCase().endsWith('.gz')))
      const db = new FlightplanDb(opts.db)
      try {
        const result = serializeExportTransfer(db, {
          format,
          engines: parseList(opts.engine),
          fromCities: parseList(opts.from),
          toCities: parseList(opts.to),
          startDate: opts.start,
          endDate: opts.end,
          cabins: parseList(opts.cabin)?.map((c) => c.toLowerCase() as Cabin),
          includeWaitlisted: !opts.openOnly,
          includeScratchpad: opts.scratchpad !== false,
          gzip
        })

        if (opts.out && opts.out !== '-') {
          const outPath = path.resolve(opts.out)
          fs.mkdirSync(path.dirname(outPath), { recursive: true })
          fs.writeFileSync(outPath, result.buffer)
          console.log(
            chalk.green(
              `Exported ${result.stats.awards} flight(s), ${result.stats.offers} offer(s)` +
                (format === 'json' ? `, ${result.stats.scratchpad} scratchpad pin(s)` : '') +
                ` to ${outPath}`
            )
          )
        } else {
          process.stdout.write(result.buffer)
        }
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
      } finally {
        db.close()
      }
    })

  program
    .command('import')
    .description('Import a Flightplan JSON bundle or an authorized raw airline capture / HAR')
    .option('--bundle <path>', 'Path to exported Flightplan bundle (.json or .json.gz)')
    .option('-w, --website <engine>', 'Airline engine code for raw capture (e.g., NH, CX, AS, AV, BA)')
    .option('-f, --from <iata>', 'Origin 3-letter IATA code for raw capture')
    .option('-t, --to <iata>', 'Destination 3-letter IATA code for raw capture')
    .option('-s, --start <date>', 'Departure date (YYYY-MM-DD) for raw capture')
    .option('--return-date <date>', 'Return date (YYYY-MM-DD)')
    .option('-c, --cabin <cabin>', 'Cabin (economy, premium, business, first)')
    .option('-q, --quantity <n>', 'Requested passengers', (v) => Number(v), DEFAULT_SEARCH_SETTINGS.quantity)
    .option('-p, --partners', 'Include partner awards (default)', DEFAULT_SEARCH_SETTINGS.partners)
    .option('--no-partners', 'Exclude partner awards')
    .option('-a, --account <scope>', 'Account/import scope identifier', 'imported')
    .option('--file <path>', 'Path to Flightplan bundle OR saved JSON/HTML response file')
    .option('--har <path>', 'Path to HAR file (extracts single matching body only)')
    .option('--url-match <pattern>', 'URL substring to match inside HAR (auto-defaulted per engine)')
    .option('--asset-name <name>', 'Asset name passed to parser', 'results')
    .option('--asset-type <type>', 'Override asset type (json or html)')
    .option('--captured-at <iso>', 'Capture timestamp (ISO-8601)')
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .option('--data-dir <dir>', 'Directory for stored raw assets', 'data')
    .action(async (opts) => {
      const db = new FlightplanDb(opts.db)
      try {
        // Auto-detect Flightplan portable bundle (`--bundle` or `--file` containing `flightplan-bundle/v1`)
        const candidateBundlePath = opts.bundle ?? (!opts.website && opts.file ? opts.file : null)
        let treatAsBundle = Boolean(opts.bundle)
        let bundleBuffer: Buffer | null = null

        if (!treatAsBundle && opts.file && fs.existsSync(opts.file)) {
          const rawBuf = fs.readFileSync(opts.file)
          try {
            const ungz =
              rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
                ? zlib.gunzipSync(rawBuf)
                : rawBuf
            const parsed = JSON.parse(ungz.toString('utf8'))
            if (isFlightplanBundlePayload(parsed)) {
              treatAsBundle = true
              bundleBuffer = ungz
            }
          } catch {
            // not a JSON bundle; continue to raw capture import
          }
        }

        if (treatAsBundle) {
          const filePath = candidateBundlePath ?? opts.file
          if (!filePath || !fs.existsSync(filePath)) {
            throw new Error(`Bundle file not found: ${filePath ?? '(missing --bundle/--file)'}`)
          }
          const summary = importBundle(db, bundleBuffer ?? fs.readFileSync(filePath))
          console.log(
            chalk.green(
              `Imported bundle (${summary.schema}): ${summary.importedRequests} new request(s) (${summary.skippedRequests} skipped), ${summary.awardsSaved} flight(s), ${summary.offersSaved} offer(s), ${summary.scratchpadUpserted} scratchpad pin(s).`
            )
          )
          return
        }

        if (!opts.website || !opts.from || !opts.to || !opts.start) {
          throw new Error(
            'Raw airline capture import requires --website, --from, --to, and --start (or pass a flightplan-bundle/v1 file via --bundle / --file).'
          )
        }

        const result = await importOfflineCapture(db, {
          engine: opts.website,
          fromCity: opts.from,
          toCity: opts.to,
          departDate: opts.start,
          returnDate: opts.returnDate ?? null,
          cabin: opts.cabin ? (String(opts.cabin).toLowerCase() as Cabin) : null,
          quantity: opts.quantity,
          partners: opts.partners,
          accountScope: opts.account,
          capturedAt: opts.capturedAt,
          dataDir: opts.dataDir,
          assetName: opts.assetName,
          assetType: opts.assetType,
          inputPath: opts.file,
          harPath: opts.har,
          urlMatch: opts.urlMatch
        })

        if (result.skippedDuplicate) {
          console.log(
            chalk.yellow(
              `Skipped duplicate import (request #${result.requestId}, capturedAt: ${result.capturedAt})`
            )
          )
        } else {
          console.log(
            chalk.green(
              `Imported request #${result.requestId}: ${result.awardsSaved} itinerary row(s), ${result.offersSaved} offer(s).`
            )
          )
        }
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
      } finally {
        db.close()
      }
    })

  program
    .command('parse')
    .description('Parse stored raw request assets into the SQLite awards & offers tables')
    .option('-w, --website <engine>', 'Filter by engine code (e.g., NH, CX)')
    .option('--force', 'Re-parse all requests, even those already parsed', false)
    .option('-v, --verbose', 'Print each parsed award', false)
    .option('--prune-failed', 'Delete failed pending requests and their asset files', false)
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
            `Processed ${summary.processed} request(s), saved ${summary.awardsSaved} award row(s), ${summary.offersSaved} offer(s), ${summary.failed.length} failed.`
          )
        )
      } finally {
        db.close()
      }
    })

  program
    .command('stats')
    .description('Print database request, award, offer, and route summary statistics')
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      try {
        const stats = db.getStats()
        console.log(
          chalk.bold(
            `Database (${opts.db}): ${stats.totalRequests} requests, ${stats.totalAwards} awards, ${stats.totalOffers} offers`
          )
        )
        if (stats.routes.length === 0) {
          console.log('  (no awards stored)')
          return
        }
        for (const r of stats.routes) {
          console.log(
            `  ${r.engine.padEnd(4)} ${r.fromCity} -> ${r.toCity}  ${String(r.awardCount).padStart(4)} awards / ${String(r.offerCount).padStart(4)} offers  (${r.minDate}..${r.maxDate})`
          )
        }
      } finally {
        db.close()
      }
    })

  program
    .command('cleanup')
    .description('Remove orphaned, expired, or failed asset files and requests')
    .option('--dry-run', 'Preview affected requests and files without modifying disk or DB', false)
    .option('--older-than <duration>', 'Remove requests older than duration (e.g. P2M, P30D, PT24H, 30d)')
    .option('--prune-failed', 'Remove failed requests and their unshared assets', false)
    .option('--db <path>', 'SQLite database path', 'db/database.sqlite3')
    .option('--data-dir <dir>', 'Directory containing raw assets', 'data')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      try {
        const summary = cleanupAssets(db, opts.dataDir, {
          dryRun: opts.dryRun,
          olderThan: opts.olderThan,
          pruneFailed: opts.pruneFailed
        })
        const prefix = opts.dryRun ? '[dry-run] Would remove' : 'Removed'
        console.log(
          `${prefix} ${summary.removedRequests} request(s) and ${summary.removedFiles.length} file(s)` +
            (summary.preservedSharedFiles.length > 0
              ? ` (preserved ${summary.preservedSharedFiles.length} shared file(s)).`
              : '.')
        )
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)))
        process.exitCode = 1
      } finally {
        db.close()
      }
    })

  program
    .command('server')
    .description('Launch the Flightplan Express API server')
    .option('--host <host>', 'Bind host address (loopback by default)', process.env.HOST ?? '127.0.0.1')
    .option('--port <port>', 'HTTP port', (v) => Number(v), Number(process.env.PORT ?? 5000))
    .option('--db <path>', 'SQLite database path', process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3')
    .option('--static-dir <dir>', 'Optional built client static directory (e.g., client/dist)')
    .action((opts) => {
      const db = new FlightplanDb(opts.db)
      const accounts = new AccountSessionManager({ notifier: new SystemNotifier() })
      const liveQueue = new LiveSearchQueue(db, accounts)
      const app = createApp(db, { staticDir: opts.staticDir, accounts, liveQueue })
      const server = app.listen(opts.port, opts.host, () => {
        console.log(
          chalk.green(
            `Flightplan API server listening on http://${opts.host}:${opts.port} (db: ${opts.db})`
          )
        )
      })
      server.on('error', async (err) => {
        console.error(chalk.red(`Server error: ${err.message}`))
        await accounts.closeAll()
        db.close()
        process.exit(1)
      })
      let closing = false
      const shutdown = async () => {
        if (closing) return
        closing = true
        await accounts.closeAll()
        server.close(() => {
          db.close()
          process.exit(0)
        })
      }
      process.on('SIGINT', () => {
        void shutdown()
      })
      process.on('SIGTERM', () => {
        void shutdown()
      })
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
