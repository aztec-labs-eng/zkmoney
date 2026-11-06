import { appendFileSync, chmodSync } from "node:fs"
import type { ResolvedTarget } from "../target/resolve_target.ts"
import { parameters, runPlaygroundCommand } from "./playground_common.ts"

function environment(target: ResolvedTarget, destination: string): void {
  const values = parameters(target, `${target.ssmPrefix}/`)
  const node = values["common/AZTEC_NODE_URL"]
  const l1 = values["common/L1_RPC_URL"]
  if (!node || !l1) throw new Error("Playground settings are missing; prepare the deployment first")
  const browserL1Rpc =
    process.env.VITE_L1_RPC_URL?.trim() || process.env.WEB_WALLET_L1_RPC_URL?.trim() || target.l1RpcUrl
  const variables = {
    NODE_URL: node,
    VITE_NODE_URL: node,
    VITE_NODE_API_KEY: values["deploy/AZTEC_NODE_API_KEY"] ?? "",
    VITE_L1_RPC_URL: browserL1Rpc,
    WEB_WALLET_NODE_URL: node,
    WEB_WALLET_L1_RPC_URL: browserL1Rpc,
    VITE_GOOGLE_CLIENT_ID: values["deploy/GOOGLE_CLIENT_ID"] ?? "",
    V5_ARCHIVE_NODE_URL: values["web-wallet/V5_ARCHIVE_NODE_URL"] ?? target.v5ArchiveNodeUrl ?? "",
    VITE_V5_ARCHIVE_NODE_API_KEY: values["web-wallet/V5_ARCHIVE_NODE_API_KEY"] ?? "",
  }
  for (const value of Object.values(variables)) {
    if (/[\r\n]/.test(value)) throw new Error("Playground build settings must be single-line values")
  }
  appendFileSync(
    destination,
    Object.entries(variables)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
    { mode: 0o600 },
  )
  chmodSync(destination, 0o600)
}

const [selection, destination] = process.argv.slice(2)
if (!destination) throw new Error("Usage: export_env.ts playground/<deployment> <env-file>")
runPlaygroundCommand(selection, (target) => environment(target, destination))
