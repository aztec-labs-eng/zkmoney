export type EnvironmentId = string

/** Current: live network. Older: superseded but still producing blocks. Frozen: closed, anchored
 * to its last proven checkpoint. Archived: frozen and infra retired, snapshot-only data. */
export type EnvLifecycle = "current" | "older" | "frozen" | "archived"

export type EndpointHealth = "ok" | "degraded" | "down"

export interface EnvironmentEndpoints {
  l1Rpc: string
  node?: string
  snapshot?: string
  tee?: string
  fpc?: string
}

/**
 * One manifest history entry: the environment tuple every flow pins. A portal maps 1:1 to the L2
 * token it issued, so "v5 + OxidePortalV1_BOLD" and "v5 + OxidePortalV2_BOLD" are two distinct
 * environments that happen to share a rollup version.
 */
export interface Environment {
  id: EnvironmentId
  chainId: number
  rollupVersion: string
  portalName: string
  portalAddress: string
  /** Friendly deposit-window label, set only when two portals share a rollup version. */
  portalLabel?: string
  l2Token: { symbol: string; address: string }
  endpoints: EnvironmentEndpoints
  lifecycle: EnvLifecycle
  frozenAt?: string
  checkpoint?: string
  health: { l1Rpc: EndpointHealth; snapshot: EndpointHealth; tee: EndpointHealth }
}
