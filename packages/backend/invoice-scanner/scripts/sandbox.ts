/**
 * The service on a local sandbox: the escrow depositor wired, every payment on the wallet route,
 * and the demo invoice's DKIM key answered from a file instead of DNS.
 *
 *   pnpm start:sandbox
 *
 * Needs the sandbox stack up (`scripts/dev-env/sandbox-up.sh`) and the depositor funded
 * (`pnpm sandbox:fund`). Env is applied before `app.ts` reads it; see `./sandbox/env.ts`.
 */

import { readFileSync } from "node:fs"

import { applySandboxEnv } from "./sandbox/env.js"
import { publishKeyRecords } from "./sandbox/dkimKeys.js"

applySandboxEnv()

const keysFile = process.env.INVOICE_SCANNER_DKIM_KEYS_FILE!
const { records } = JSON.parse(readFileSync(keysFile, "utf8")) as {
  records: Record<string, string>
}
publishKeyRecords(records)
console.log(`[sandbox] ${Object.keys(records).length} DKIM key record(s) answered from ${keysFile}`)

// After the env: the app and the SDK under it read `process.env` as they load.
const { serve } = await import("../app.js")
await serve()
