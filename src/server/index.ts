import path from 'node:path'

import { FlightplanDb } from '../db/repository.js'
import { AccountSessionManager } from './accounts.js'
import { createApp } from './app.js'
import { LiveSearchQueue } from './liveQueue.js'
import { SystemNotifier } from './notifier.js'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 5000)
const dbPath = process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3'
const staticDir = process.env.FLIGHTPLAN_STATIC_DIR
const liveDataDir = process.env.FLIGHTPLAN_LIVE_DATA_DIR ?? path.resolve('data', 'live')

const db = new FlightplanDb(dbPath)
const notifier = new SystemNotifier()
const accounts = new AccountSessionManager({ notifier })
const liveQueue = new LiveSearchQueue(db, accounts, { dataDir: liveDataDir })
const app = createApp(db, { staticDir, accounts, liveQueue })

const server = app.listen(port, host, () => {
  console.log(`Flightplan API server listening on http://${host}:${port} (db: ${dbPath})`)
})

server.on('error', async (err) => {
  console.error('Failed to start server:', err)
  await accounts.closeAll()
  db.close()
  process.exit(1)
})

let shuttingDown = false
async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`Received ${signal}, closing managed Chrome sessions and shutting down...`)
  await accounts.closeAll()
  server.close(() => {
    db.close()
    process.exit(0)
  })
}

process.on('SIGINT', () => {
  void shutdown('SIGINT')
})
process.on('SIGTERM', () => {
  void shutdown('SIGTERM')
})
