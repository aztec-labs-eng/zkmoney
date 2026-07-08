import type { ResolvedConfig } from "../config.ts"

export interface RegisterOptions {
  tag: string
  fresh: boolean
  config: ResolvedConfig
}

/**
 * RETIRED with the ens-gateway decommission. Wallet tag registration is
 * App-Attest-gated on the account-service a1 flow, which a CLI bot cannot
 * satisfy; bot-tag registration is deferred to the future XMTP-mapping
 * workstream. The command is kept so existing invocations fail with a clear
 * explanation instead of an unknown-command error.
 */
export async function runRegister(_opts: RegisterOptions): Promise<void> {
  throw new Error(
    "xmtp-bot register is retired: ens-gateway tag registration no longer exists, and " +
      "Registry registration is App-Attest-gated (device-only). Existing registered " +
      "identities keep working; new bot tags await the XMTP-mapping workstream.",
  )
}
