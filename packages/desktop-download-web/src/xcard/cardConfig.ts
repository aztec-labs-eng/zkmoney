/** The card's build config. Each value has a production default and a `VITE_XCARD_*` override. */
type Env = Record<string, string | undefined>

/** The config profile whose current version names the node and the pinned oxide deployment. */
export function profileUrl(env: Env): string {
  return env.VITE_XCARD_PROFILE_URL || "https://cdn.zk.money/profiles/v6/current.json"
}

/**
 * Reads the withdrawal executors' transfers. The profile's own L1 RPC refuses log reads past a few
 * thousand blocks back, and the card must read from the deployment's first block; this gateway
 * answers browsers from any origin and serves the whole range.
 */
export function l1RpcUrl(env: Env): string {
  return env.VITE_XCARD_L1_RPC_URL || "https://mainnet.gateway.tenderly.co"
}

/**
 * Blocks per log read: the default gateway answers a million at once, so the first total is two
 * calls; any other RPC gets the SDK's window, which the profile's own RPC accepts.
 */
export function l1LogWindow(env: Env): bigint | undefined {
  return env.VITE_XCARD_L1_RPC_URL ? undefined : 1_000_000n
}
