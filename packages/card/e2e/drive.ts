// The driver that the lead's `wallet_e2e.sh` runs: `node e2e/drive.ts`, with STACK_JSON, AZTEC_NODE_URL and
// L1_RPC_URL in the environment. It runs the wallet-driven e2e test through vitest, which resolves the wallet's
// workspace packages from source.
import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..")
const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "vitest.e2e.config.ts"], {
  cwd: pkg,
  stdio: "inherit",
  env: process.env,
})
process.exit(run.status ?? 1)
