import type { ResolvedConfig } from "../config.ts"

export interface RegisterOptions {
  tag: string
  fresh: boolean
  config: ResolvedConfig
}

export async function runRegister(_opts: RegisterOptions): Promise<void> {
  throw new Error(
    "xmtp-bot register is retired: ens-gateway tag registration no longer exists, and " +
      "Registry registration is App-Attest-gated (device-only). Existing registered " +
      "identities keep working; new bot tags await the XMTP-mapping workstream.",
  )
}
