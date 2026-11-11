// Writes `<dir>/sandbox.json`, the pin a sandbox build bakes to reach the mock relay at `<relayUrl>`:
//   tsx mock-ohttp-relay/writePin.ts <dir> <relayUrl>
// pins/sandbox.json is this file for the E2E world's relay.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { sandboxPin } from "./mockOhttp.js"

const [dir, relayUrl] = process.argv.slice(2)
if (!dir || !relayUrl) throw new Error("usage: writePin.ts <dir> <relayUrl>")
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, "sandbox.json"), `${JSON.stringify(await sandboxPin(relayUrl), null, 2)}\n`)
