/**
 * The card's build config. Each value has a production default and a `VITE_XCARD_*` override; a PR
 * build names its PR so its card opens that PR's wallet preview.
 */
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

/** The wallet that confirms a donation: a PR's own preview, else the given or the production one. */
export function walletOrigin(env: Env): string {
  if (env.VITE_XCARD_WALLET_ORIGIN) return env.VITE_XCARD_WALLET_ORIGIN.replace(/\/$/, "")
  const pr = env.VERCEL_GIT_PULL_REQUEST_ID || env.XCARD_PR_NUMBER
  return pr && /^\d+$/.test(pr)
    ? `https://wallet-pr-${pr}.preview.zk.money`
    : "https://wallet.zk.money"
}
