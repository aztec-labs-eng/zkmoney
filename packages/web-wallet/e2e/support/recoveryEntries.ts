/**
 * The recovery entries a sign-in reads before the sweep, hidden from one page: the account record a
 * registration broadcast posted under the master secret names the passkey's key, so a leg that must
 * reach the second assertion hides it beside the L1 account.
 */
import { toContractServiceConfig, type ConfigProfile } from "@obsidion/config-client"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { recoverySecret } from "@obsidion/front-core/headless"
import {
  classSiloedTags,
  ContractService,
  DEFAULT_CONTRACTS,
  Fr,
  RecoveryEntryKind,
  recoveryKey,
} from "@obsidion/sdk"
import type { APIRequestContext, Page, Route } from "@playwright/test"
import { readWalletKey } from "./browser"
import { forwardRoute } from "./worldRoute"

type JsonRpcRequest = { id: number | string; method: string; params?: unknown[] }
type JsonRpcResponse = { id: number | string; result?: unknown } & Record<string, unknown>

/** The master secret the page's session cached, as the wallet stores it. */
export async function cachedMasterSecret(page: Page): Promise<string> {
  const raw = await readWalletKey(page, "webwallet.msk")
  if (!raw) throw new Error("the page cached no master key")
  return (JSON.parse(raw) as { msk: string }).msk
}

/** The config profile the wallet build reads: a per-test world's in this process, else the shared stack's. */
async function walletProfile(request: APIRequestContext): Promise<ConfigProfile> {
  const worldProfile = process.env.E2E_PROFILE_URL
  return (await (worldProfile
    ? (await fetch(worldProfile)).json()
    : (await request.get(e2eBuildEnv.VITE_CONFIG_PROFILE_URL)).json())) as ConfigProfile
}

/** The account record's tag under `masterSecret`, siloed under every Noticeboard class the profile names. */
async function accountRecordTags(
  request: APIRequestContext,
  masterSecret: string,
): Promise<Set<string>> {
  const config = toContractServiceConfig(await walletProfile(request))
  const classes = new ContractService(undefined, undefined, undefined, config.network, {
    source: "profile",
    config,
  })
  const { tag } = await recoveryKey(
    RecoveryEntryKind.AccountRecord,
    recoverySecret(Fr.fromHexString(masterSecret)),
  )
  const siloed = await classSiloedTags(classes, DEFAULT_CONTRACTS.noticeboard, tag)
  return new Set(siloed.map((t) => t.toString().toLowerCase()))
}

/** The tags a `getPrivateLogsByTags` request asks for, in its order. */
const askedTags = (request: JsonRpcRequest): string[] =>
  ((request.params?.[0] as { tags?: unknown[] } | undefined)?.tags ?? []).map((asked) =>
    String(typeof asked === "string" ? asked : (asked as { tag: unknown }).tag).toLowerCase(),
  )

/**
 * Makes the account record sealed under `masterSecret` look absent to the page: each
 * `getPrivateLogsByTags` request that asks for one of its siloed tags is forwarded whole, and only
 * those tags' logs are answered empty. Every other tag, the PXE's own tag sync included, keeps the
 * node's answer. `emptied` collects each tag answered empty that really had logs, once its answer
 * is sent. `restore` ends the hiding and leaves the route in place, as {@link hideL1AccountCode}'s.
 */
export async function hideAccountRecord(
  page: Page,
  request: APIRequestContext,
  nodeUrl: string,
  masterSecret: string,
) {
  const hidden = await accountRecordTags(request, masterSecret)
  const emptied: string[] = []
  let hiding = true
  const asksHidden = (rpc: JsonRpcRequest) =>
    rpc.method === "aztec_getPrivateLogsByTags" && askedTags(rpc).some((tag) => hidden.has(tag))
  await page.route(`${new URL(nodeUrl).origin}/**`, async (route: Route) => {
    if (!hiding) return route.fallback()
    const body = route.request().postDataJSON() as JsonRpcRequest | JsonRpcRequest[] | null
    const requests = body === null ? [] : Array.isArray(body) ? body : [body]
    if (!requests.some(asksHidden)) return route.fallback()
    const response = await forwardRoute(route)
    const answered = (await response.json()) as JsonRpcResponse | JsonRpcResponse[]
    const byId = new Map((Array.isArray(answered) ? answered : [answered]).map((a) => [a.id, a]))
    const hadLogs: string[] = []
    const replies = requests.map((rpc) => {
      const real = byId.get(rpc.id) ?? {
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32603, message: "no reply" },
      }
      if (!asksHidden(rpc) || !Array.isArray(real.result)) return real
      const tags = askedTags(rpc)
      const result = (real.result as unknown[][]).map((logs, i) => {
        if (!hidden.has(tags[i]!)) return logs
        if (logs.length > 0) hadLogs.push(tags[i]!)
        return []
      })
      return { ...real, result }
    })
    // The body changes length, so the upstream length and encoding headers no longer describe it.
    const {
      "content-length": _length,
      "content-encoding": _encoding,
      ...headers
    } = response.headers()
    await route.fulfill({
      status: response.status(),
      headers,
      json: Array.isArray(body) ? replies : replies[0],
    })
    emptied.push(...hadLogs)
  })
  return {
    emptied,
    restore: () => {
      hiding = false
    },
  }
}
