import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { PLACEHOLDERS } from "../../../tooling/sandbox-env/scripts/e2e-world/placeholders"
import { expect, test } from "../support/test"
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
 * off its own origin to the relay, or to a flow documented as outside it
 * (docs/architecture/edge-and-network.md#egress-outside-ohttp). It records both wallets' requests, workers' included,
 * through onboarding, a sync, a SIPA deposit address and a send.
 */
type Exception = { why: string; matches: (url: URL) => boolean }

const origin = (o: string) => (url: URL) => url.origin === o

/** Documented flows outside OHTTP that these steps reach. Each entry names its row in the egress inventory. */
const OUTSIDE_OHTTP: Exception[] = [
  {
    why: "the config profile and the Oxide manifest it names: served like the bundle",
    matches: origin(PLACEHOLDERS.config),
  },
  {
    why: "the Oxide enclave: Oxide's client calls the global fetch",
    matches: origin(PLACEHOLDERS.enclave),
  },
  { why: "consented usage events", matches: origin("http://analytics.e2e.invalid") },
  {
    why: "the domain eligibility leaves: above the gateway's response cap, read by a worker",
    matches: (url) =>
      url.origin === PLACEHOLDERS.account && url.pathname === "/domain/eligibility/leaves",
  },
  {
    why: "bb.js's CRS download before a first proof",
    matches: (url) => ["crs.aztec-cdn.foundation", "crs.aztec-labs.com"].includes(url.hostname),
  },
  { why: "XMTP", matches: (url) => url.hostname.endsWith(".xmtp.network") },
]

/**
 * Data-plane clients not yet given the OHTTP fetch. Each one is a leak: delete its entry when its client is wired, and
 * the spec then holds the line.
 */
const KNOWN_GAPS: Exception[] = [
  {
    why: "the Oxide client's L1 reads (ContractService `l1RpcUrl`) and the TEE co-signer's (`teeSignerSource`)",
    matches: origin(PLACEHOLDERS.l1),
  },
]

const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12

/** Every http(s) request `context` makes off `walletOrigin`, as URLs. */
function recordEgress(context: BrowserContext, walletOrigin: string): URL[] {
  const seen: URL[] = []
  context.on("request", (request) => {
    const url = new URL(request.url())
    if (/^https?:$/.test(url.protocol) && url.origin !== walletOrigin) seen.push(url)
  })
  return seen
}

test("a pinned wallet reaches its node, L1, account service and resolver only through the relay", async ({
  browser,
  baseURL,
  context,
  page,
}) => {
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

  const egress = [...recipientEgress, ...senderEgress]
  const relayed = egress.filter((url) => url.origin === PLACEHOLDERS.relay)
  const outside = [
    ...new Set(egress.filter((url) => url.origin !== PLACEHOLDERS.relay).map((u) => u.href)),
  ]
  const unexplained = outside.filter((href) => {
    const url = new URL(href)
    return ![...OUTSIDE_OHTTP, ...KNOWN_GAPS].some((exception) => exception.matches(url))
  })

  expect(relayed.length, "requests through the relay").toBeGreaterThan(0)
  expect(unexplained, "requests outside the relay and its documented exceptions").toEqual([])
})
