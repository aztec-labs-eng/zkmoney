import { fileURLToPath } from "url"
import { resolve } from "path"
import { isSupportedVersion, type ConfigProfile } from "@obsidion/config-client"
import { assertL1RpcSimulates } from "@obsidion/core/oxide"
import { loadProfileFile } from "./profiles.ts"

export async function assertProfileL1RpcSimulates(
  profile: ConfigProfile,
  fetchImpl?: typeof fetch,
): Promise<void> {
  if (profile.network !== "mainnet") return
  const version = profile.versions[profile.current]
  if (!isSupportedVersion(version)) return
  await assertL1RpcSimulates(version.l1RpcUrl, fetchImpl)
}

async function main() {
  const [path] = process.argv.slice(2)
  if (!path) throw new Error("usage: check:l1-rpc <profile.json>")
  await assertProfileL1RpcSimulates(loadProfileFile(path).profile)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(`FAIL ${(e as Error).message}`)
    process.exit(1)
  })
}
