import {
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
  parseKeyConfigs,
  selectKeyConfig,
  type BhttpRequest,
  type BhttpResponse,
  type Field,
  type KeyConfig,
} from "@obsidion/ohttp"
import {
  ohttpKeyConfigBytes,
  parseOhttpPin,
  type ConfigOhttpBlock,
  type ResolvedWalletProfile,
} from "@obsidion/config-client"

export type CanaryCheck = "node" | "l1" | "account"

export interface CanaryPlan {
  relay: { name: string; url: string }
  keyConfig: KeyConfig
  nodeUrl: string
  l1RpcUrl: string
  accountServiceUrl: string
}

export interface CanaryReport {
  event: "ohttp.canary"
  tier?: string
  relay?: string
  ok: boolean
  /** Per check, "ok" or a short failure reason. */
  checks: Partial<Record<CanaryCheck | "plan", string>>
  latencyMs: Partial<Record<CanaryCheck, number>>
}

/** What the plan reads from the live profile: its OHTTP block and the targets' URLs. */
export type CanaryProfile = Pick<ResolvedWalletProfile, "nodeUrl"> & {
  profile: { ohttp?: ConfigOhttpBlock }
  version: { l1RpcUrl: string; accountServiceUrl: string }
}

export interface PlanOverrides {
  /** A relay name from the pin, in place of the one the profile picks. */
  relay?: string
  nodeUrl?: string
  l1RpcUrl?: string
}

/**
 * The relay a wallet on this profile uses: its live stand-in pick, else the independent relay.
 * The published block is the committed pin, so its key is the one shipped builds hold.
 */
export function canaryPlan(resolved: CanaryProfile, overrides: PlanOverrides = {}): CanaryPlan {
  const block = resolved.profile.ohttp
  if (!block) throw new Error("the profile names no OHTTP gateway")
  const { relay: pick, ...fields } = block
  const pin = parseOhttpPin(fields)
  const name = overrides.relay ?? pick
  const relay = name
    ? pin.relays.find((r) => r.name === name)
    : pin.relays.find((r) => r.independent)
  if (!relay) throw new Error(`the pin lists no relay "${name}"`)
  return {
    relay: { name: relay.name, url: relay.url },
    keyConfig: selectKeyConfig(parseKeyConfigs(ohttpKeyConfigBytes(pin))),
    nodeUrl: overrides.nodeUrl ?? resolved.nodeUrl,
    l1RpcUrl: overrides.l1RpcUrl ?? resolved.version.l1RpcUrl,
    accountServiceUrl: resolved.version.accountServiceUrl,
  }
}

export interface RunOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: () => number
  tier?: string
}

const NODE_BATCH = ["aztec_getNodeInfo", "aztec_getBlockNumber", "aztec_getChainTips"]
const L1_BATCH = ["eth_chainId", "eth_blockNumber"]

/**
 * The synthetic check: representative wallet reads, sent as a pinned build sends them, through the
 * relay to the gateway and on to each target. Every check runs, whatever the one before did.
 */
export async function runCanary(plan: CanaryPlan, options: RunOptions = {}): Promise<CanaryReport> {
  const now = options.now ?? Date.now
  const send = sender(plan, options)
  const checks: Record<CanaryCheck, () => Promise<void>> = {
    node: async () => expectBatch(await send(jsonRpc(plan.nodeUrl, NODE_BATCH)), NODE_BATCH),
    l1: async () => expectBatch(await send(jsonRpc(plan.l1RpcUrl, L1_BATCH)), L1_BATCH),
    account: async () => {
      const url = new URL("domain/info", withSlash(plan.accountServiceUrl))
      expectOk(await send(bhttp("GET", url, new Uint8Array(0))))
    },
  }
  const report: CanaryReport = {
    event: "ohttp.canary",
    ...(options.tier ? { tier: options.tier } : {}),
    relay: plan.relay.name,
    ok: true,
    checks: {},
    latencyMs: {},
  }
  for (const [name, check] of Object.entries(checks) as [CanaryCheck, () => Promise<void>][]) {
    const start = now()
    try {
      await check()
      report.checks[name] = "ok"
    } catch (error) {
      report.ok = false
      report.checks[name] = error instanceof CanaryFailure ? error.reason : "error"
    }
    report.latencyMs[name] = Math.round(now() - start)
  }
  return report
}

/** A run that could not build its plan: the profile, or the pin in it, is unusable. */
export function planFailure(tier?: string): CanaryReport {
  return {
    event: "ohttp.canary",
    ...(tier ? { tier } : {}),
    ok: false,
    checks: { plan: "error" },
    latencyMs: {},
  }
}

/** A failure with a low-cardinality reason, safe to log and to alarm on. */
class CanaryFailure extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

function sender(plan: CanaryPlan, options: RunOptions) {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 20_000
  return async (request: BhttpRequest): Promise<BhttpResponse> => {
    const sealed = await encapsulateRequest(plan.keyConfig, encodeRequest(request))
    let response: Response
    try {
      response = await fetchImpl(plan.relay.url, {
        method: "POST",
        headers: { "content-type": MEDIA_TYPE_REQUEST },
        body: sealed.encapsulated,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw new CanaryFailure("relayUnreachable")
    }
    if (response.status !== 200) {
      await response.body?.cancel()
      throw new CanaryFailure(`relay${response.status}`)
    }
    if (response.headers.get("content-type")?.split(";")[0]?.trim() !== MEDIA_TYPE_RESPONSE) {
      await response.body?.cancel()
      throw new CanaryFailure("invalidResponse")
    }
    try {
      return decodeResponse(await sealed.openResponse(new Uint8Array(await response.arrayBuffer())))
    } catch {
      throw new CanaryFailure("invalidResponse")
    }
  }
}

function withSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`
}

function bhttp(method: string, url: URL, content: Uint8Array): BhttpRequest {
  const headers: Field[] = [["accept", "application/json"]]
  if (content.length > 0) headers.push(["content-type", "application/json"])
  return {
    method,
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    path: `${url.pathname}${url.search}`,
    headers,
    content,
    trailers: [],
  }
}

function jsonRpc(url: string, methods: string[]): BhttpRequest {
  const body = methods.map((method, id) => ({ jsonrpc: "2.0", id, method, params: [] }))
  return bhttp("POST", new URL(url), new TextEncoder().encode(JSON.stringify(body)))
}

/** A target's own status; a gateway refusal arrives sealed, as a status with no body. */
function expectOk(response: BhttpResponse): void {
  if (response.status !== 200) throw new CanaryFailure(`status${response.status}`)
}

function expectBatch(response: BhttpResponse, methods: string[]): void {
  expectOk(response)
  let items: unknown
  try {
    items = JSON.parse(new TextDecoder().decode(response.content))
  } catch {
    throw new CanaryFailure("malformed")
  }
  if (!Array.isArray(items) || items.length !== methods.length) {
    throw new CanaryFailure("malformed")
  }
  for (const item of items as { error?: unknown; result?: unknown }[]) {
    if (item.error !== undefined) throw new CanaryFailure("rpcError")
    if (item.result === undefined) throw new CanaryFailure("malformed")
  }
}
