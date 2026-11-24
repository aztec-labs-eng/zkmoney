/** The card's build config: production defaults, each with a `VITE_XCARD_*` override. */
type Env = Record<string, string | undefined>

export const profileUrl = (env: Env) =>
  env.VITE_XCARD_PROFILE_URL || "https://cdn.zk.money/profiles/v6/current.json"

/** The profile's own L1 RPC refuses log reads this far back; this gateway serves any origin and range. */
export const l1RpcUrl = (env: Env) =>
  env.VITE_XCARD_L1_RPC_URL || "https://mainnet.gateway.tenderly.co"

/** The default gateway answers a million blocks per log read; any other RPC gets the SDK's window. */
export const l1LogWindow = (env: Env) => (env.VITE_XCARD_L1_RPC_URL ? undefined : 1_000_000n)
