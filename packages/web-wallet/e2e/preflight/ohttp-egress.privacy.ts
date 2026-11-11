import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { PLACEHOLDERS } from "../../../tooling/sandbox-env/scripts/e2e-world/placeholders"
import { expect, test, worldRelayedOrigins } from "../support/test"
import type { BrowserContext } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  navigateTo,
  pollBalance,
  sendToTag,
  walletBalance,
} from "../support/wallet"

/**
 * The privacy harness's authority: a build pinned to OHTTP (`dist-ohttp`, the "privacy" project) sends every request
 * off its own origin, and every same-origin `/svc/*` request, to the relay or to a flow documented as outside it
 * (docs/architecture/edge-and-network.md#egress-outside-ohttp). It records both wallets' requests, workers' included,
 * through onboarding, a sync, a SIPA deposit address and a send.
 */
type Egress = {
  url: URL
  /** Same-origin `/svc/*`: the svc proxy forwards it to our services with the client's address. */
  svc: boolean
  method: string
  type: string | undefined
  rpc: RpcCall[]
}
type Exception = { why: string; matches: (egress: Egress) => boolean }

const origin =
  (o: string) =>
  ({ url, svc }: Egress) =>
    !svc && url.origin === o
const svcPath =
  (prefix: string) =>
  ({ url, svc }: Egress) =>
    svc && url.pathname.startsWith(prefix)

/** Documented flows outside OHTTP that these steps reach. Each entry names its row in the egress inventory. */
const OUTSIDE_OHTTP: Exception[] = [
  {
    why: "the config profile and the Oxide manifest it names: served like the bundle",
    matches: origin(PLACEHOLDERS.config),
  },
  {
    why: "the Oxide enclave: Oxide's client calls the global fetch",
    matches: (egress) => origin(PLACEHOLDERS.enclave)(egress) || svcPath("/svc/enclave")(egress),
  },
  {
    why: "consented usage events",
    matches: (egress) =>
      origin(new URL(e2eBuildEnv.VITE_ZKMONEY_API_URL).origin)(egress) ||
      svcPath("/svc/usage")(egress),
  },
  {
    why: "the domain eligibility leaves: above the gateway's response cap, read by a worker",
    matches: (egress) =>
      origin(PLACEHOLDERS.account)(egress) && egress.url.pathname === "/domain/eligibility/leaves",
  },
  {
    why: "bb.js's CRS download before a first proof",
    matches: ({ url }) => ["crs.aztec-cdn.foundation", "crs.aztec-labs.com"].includes(url.hostname),
  },
  {
    why: "XMTP, and its message history server",
    matches: ({ url }) => /\.(xmtp|ephemera)\.network$/.test(url.hostname),
  },
  {
    why: "the wallet-connection libraries: WalletConnect's AppKit limits and telemetry",
    matches: ({ url }) =>
      /(^|\.)(walletconnect\.(org|com)|web3modal\.org|reown\.com)$/.test(url.hostname),
  },
]

/**
 * Data-plane clients not yet given the OHTTP fetch. Each one is a leak: delete its entry when its client is wired, and
 * the spec then holds the line.
 */
const KNOWN_GAPS: Exception[] = [
  {
    why:
      "the Oxide client's L1 reads (ContractService `l1RpcUrl`) and the TEE co-signer's (`teeSignerSource`), " +
      "which send only `eth_call`. A wallet L1 client that goes direct with only `eth_call` also passes; " +
      "RELAYED_TARGETS proves only that some wallet L1 traffic is relayed",
    matches: (egress) =>
      origin(PLACEHOLDERS.l1)(egress) &&
      egress.rpc.length > 0 &&
      egress.rpc.every((call) => call.method === "eth_call"),
  },
]

/** The targets these steps reach through the relay. No step makes a CCIP-read, so none reaches the resolver. */
const RELAYED_TARGETS = [PLACEHOLDERS.node, PLACEHOLDERS.l1, PLACEHOLDERS.account].sort()

const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12

type RpcCall = { method: string; to?: string; selector?: string }

/** A JSON-RPC body's calls, with an `eth_call`'s target and selector. */
function rpcCalls(body: string | null): RpcCall[] {
  type Call = { method?: unknown; params?: [{ to?: string; data?: string; input?: string }] }
  try {
    const parsed = JSON.parse(body ?? "") as Call | Call[]
    return (Array.isArray(parsed) ? parsed : [parsed]).map((call) => {
      const tx = call.method === "eth_call" ? call.params?.[0] : undefined
      const data = tx?.data ?? tx?.input
      return {
        method: String(call.method),
        ...(tx?.to ? { to: tx.to.toLowerCase() } : {}),
        ...(data ? { selector: data.slice(0, 10) } : {}),
      }
    })
  } catch {
    return []
  }
}

/** Every http(s) request `context` makes off `walletOrigin`, and to its `/svc/*`. */
function recordEgress(context: BrowserContext, walletOrigin: string): Egress[] {
  const seen: Egress[] = []
  context.on("request", (request) => {
    const url = new URL(request.url())
    if (!/^https?:$/.test(url.protocol)) return
    const svc = url.origin === walletOrigin
    if (svc && !url.pathname.startsWith("/svc/")) return
    seen.push({
      url,
      svc,
      method: request.method(),
      type: request.headers()["content-type"],
      rpc: rpcCalls(request.postData()),
    })
  })
  return seen
}

test("a pinned wallet reaches its node, L1 and account service only through the relay", async ({
  browser,
  baseURL,
  context,
  page,
}, testInfo) => {
  test.setTimeout(FLOW_TIMEOUT)
  const walletOrigin = new URL(baseURL!).origin

  const recipientContext = await browser.newContext({ baseURL })
  const recipientEgress = recordEgress(recipientContext, walletOrigin)
  const senderEgress = recordEgress(context, walletOrigin)

  const recipientPage = await recipientContext.newPage()
  await addVirtualAuthenticator(recipientContext, recipientPage)
  forwardBrowserProblems(recipientPage, "recipient")
  const recipientTag = suiteHandle("px")
  await onboard(recipientPage, recipientTag, FLOW_TIMEOUT)
  await recipientContext.close()

  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  await onboard(page, suiteHandle("ps"), FLOW_TIMEOUT)
  // The deposit reads its SIPA address, and the balance it waits for is a sync.
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  const before = await walletBalance(page)
  await sendToTag(page, recipientTag, SEND_AMOUNT)
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(before - SEND_AMOUNT)

  const relayedTargets = worldRelayedOrigins()?.sort()
  const egress = [...recipientEgress, ...senderEgress]
  const isRelay = ({ url, svc }: Egress) => !svc && url.origin === PLACEHOLDERS.relay
  const relayed = egress.filter((e) => isRelay(e) && e.method !== "OPTIONS")
  const outside = egress.filter((e) => !isRelay(e))
  const unexplained = [
    ...new Set(
      outside
        .filter((e) => ![...OUTSIDE_OHTTP, ...KNOWN_GAPS].some((exception) => exception.matches(e)))
        .map((e) => `${e.method} ${e.url.href}`),
    ),
  ]
  // What the run saw, for a failure's report.
  await testInfo.attach("egress.json", {
    contentType: "application/json",
    body: JSON.stringify(
      {
        relayedTargets,
        outside: [...new Set(outside.map((e) => `${e.method} ${e.url.origin}${e.url.pathname}`))],
        directL1: [
          ...new Set(
            outside
              .filter(origin(PLACEHOLDERS.l1))
              .flatMap((e) => e.rpc.map((c) => JSON.stringify(c))),
          ),
        ],
      },
      null,
      2,
    ),
  })

  expect(
    relayed.filter((e) => e.method !== "POST" || e.type !== "message/ohttp-req"),
    "relay requests that are not sealed",
  ).toEqual([])
  expect(relayedTargets, "targets reached through the relay").toEqual(RELAYED_TARGETS)
  expect(unexplained, "requests outside the relay and its documented exceptions").toEqual([])
})
