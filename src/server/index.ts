import { FlightplanDb } from '../db/repository.js'
import { createApp } from './app.js'

const port = Number(process.env.PORT ?? 5000)
const dbPath = process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3'

const db = new FlightplanDb(dbPath)
const app = createApp(db)

const server = app.listen(port, () => {
  console.log(`Flightplan API server listening on http://localhost:${port} (db: ${dbPath})`)
})

server.on('error', (err) => {
  console.error('Failed to start server:', err)
  db.close()
  process.exit(1)
})

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down...`)
  server.close(() => {
    db.close()
    process.exit(0)
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
