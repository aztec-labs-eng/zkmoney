import { parseArgs } from "node:util"
import { startCaptureServer, VIEWS_PATH } from "./server.mjs"

// The capture server for a browser: its fixtures (`?backupFixture=`, `?flowFixture=`) exist only here.
const { values } = parseArgs({ options: { port: { type: "string" } } })
const { server, origin } = await startCaptureServer(Number(values.port ?? 5499))
console.log(`Serving ${origin}${VIEWS_PATH}`)
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => void server.close().then(() => process.exit(0)))
