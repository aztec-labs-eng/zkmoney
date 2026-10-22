import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { NO_FROM } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import {
  RequestStorage,
  trackSubmission,
  TxInFlightError,
  useAccountContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import {
  base64UrlToBytes,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  bytesToBase64Url,
  claimFpcSponsoredFee,
  type ContractService,
  findLinkPayloads,
  linkAnnounceInteraction,
  LinkKind,
  type LinkLocatorClasses,
  linkSecret,
  MAX_LINK_PAYLOAD_BYTES,
  randomLinkSeed,
  registerSponsorFpc,
  shortLinksEnabled,
} from "@obsidion/sdk"
import { requestAmountLabel } from "../../ui/format"
import { requestLinkOperationId } from "../operations/operationEntries"
import { getOperationStore, runOperation } from "../operations/operations"
import {
  claimSponsorContext,
  noteSubscribed,
  type ClaimSponsorDeps,
} from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { shortRequestUrl } from "../shortLinks"
import type { ReceiveCode } from "../receive/receiveCode"

/** What a short link publishes: a request, its full link and its amount. A Receive code is one. */
export type ShareableRequest = Pick<ReceiveCode, "requestId" | "url" | "amount">

/** A code's fragment as the bytes its short link announces, or undefined when they don't fit. */
function codePayload(code: ShareableRequest): Uint8Array | undefined {
  const fragment = code.url.slice(code.url.indexOf("#") + 1)
  const bytes = base64UrlToBytes(fragment)
  return bytes.length > 0 && bytes.length <= MAX_LINK_PAYLOAD_BYTES ? bytes : undefined
}

/**
 * Publish a code under its short link's seed: one sponsored call, no passkey. The FPC subscription
 * pays, folded into this tx when the account has none yet.
 */
async function announceCode(
  deps: ClaimSponsorDeps,
  seed: Uint8Array,
  bytes: Uint8Array,
  operationId: string,
) {
  const { wallet, account, contractService } = deps
  const user = account.getAddress()
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
  const secret = await linkSecret(LinkKind.Request, seed)
  const announce = await linkAnnounceInteraction(wallet, contractService, secret, bytes)
  const innerCalls = (await announce.request()).calls
  const common = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact,
    railId: sponsor.railId,
    policy: sponsor.policy,
    user,
    innerCalls,
    // The locator matches the rail's `ByAny` entry: no class witness.
    classWitnesses: [],
  }
  const payload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
    : await buildClaimSponsorPayload(common)
  // The operation is this tx's only record, and holds its hash once sent.
  const submission = trackSubmission(operationId, () => {})
  try {
    // The user tags the tx, so the FPC's refreshed SubscriptionNote stays discoverable.
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId,
    })
  } catch (e) {
    const inFlight = await submission.survived(wallet.node)
    if (inFlight) throw new TxInFlightError(inFlight, e)
    throw e
  } finally {
    await submission.stop()
  }
  if (sponsor.subscribe) noteSubscribed(account, sponsor.fpcAddress, sponsor.railId)
}

/** Resolves once the chain settles a sent operation; rejects once it fails. */
function chainOutcome(operationId: string): Promise<void> {
  const store = getOperationStore()
  return new Promise((resolve, reject) => {
    const check = () => {
      const record = store.get(operationId)
      if (record?.state === "settled") resolve()
      else if (!record || record.state === "failed") reject(new Error(record?.error ?? "dropped"))
      else return
      off()
    }
    const off = store.onListChanged(check)
    check()
  })
}

/** Publish a code as an operation the bell lists; resolves once the chain includes it. */
async function publishCode(
  deps: ClaimSponsorDeps,
  requestId: string,
  seed: Uint8Array,
  bytes: Uint8Array,
  amount: number,
): Promise<void> {
  const operationId = requestLinkOperationId(requestId)
  const summary = `Request for ${amount > 0 ? requestAmountLabel(amount) : "any amount"}`
  try {
    await runOperation({ operationId, flow: "request-link", summary }, async () => {
      // No screen waits on it, so the bell reports how it ends.
      await getOperationStore().markHandedOff(operationId)
      await announceCode(deps, seed, bytes, operationId)
    })
  } catch (e) {
    if (!(e instanceof TxInFlightError)) throw e
    await chainOutcome(operationId)
  }
}

/** `idle` until handed out; `failed` already holds the fresh seed the next hand-out publishes. */
export type ShortLinkStatus = "idle" | "publishing" | "ready" | "failed"

interface ShortLink {
  seed: Uint8Array
  status: ShortLinkStatus
}

/**
 * The short link to share for a request, and the hand-out that publishes it. Each request gets
 * one seed, and its announce tx goes out once, on the first hand-out: codes re-mint unseen, so only
 * a tap may send it. The code's own link stands in while the wallet can't publish, on a deployment
 * that states no locator, and in the QR until the short one resolves.
 */
export function useShortRequestLink(code: ShareableRequest | undefined) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()
  // One record per request, so the link a tap shares is always the one it publishes.
  const links = useRef(new Map<string, ShortLink>())
  const [, rerender] = useReducer((n: number) => n + 1, 0)

  const enabled = useShortLinksEnabled(contractService)
  const deps = useMemo((): ClaimSponsorDeps | undefined => {
    if (!obsidionWallet || !obsidionAccount || !contractService || !enabled) return undefined
    return { wallet: obsidionWallet, account: obsidionAccount, contractService }
  }, [obsidionWallet, obsidionAccount, contractService, enabled])

  const bytes = useMemo(() => (code ? codePayload(code) : undefined), [code])
  let link: ShortLink | undefined
  if (code && bytes && deps) {
    link = links.current.get(code.requestId) ?? { seed: randomLinkSeed(), status: "idle" }
    links.current.set(code.requestId, link)
  }
  const url = link ? shortRequestUrl(link.seed) : code?.url
  const status = link?.status ?? "idle"
  const qrUrl = status === "ready" ? url : code?.url

  const publish = useCallback(() => {
    if (!code || !bytes || !deps) return
    const requestId = code.requestId
    const current = links.current.get(requestId)
    if (!current || current.status === "publishing" || current.status === "ready") return
    current.status = "publishing"
    rerender()
    void publishCode(deps, requestId, current.seed, bytes, code.amount).then(
      () => {
        current.status = "ready"
        rerender()
        // Later shares of this request, from Activity too, use the short link.
        void Promise.resolve()
          .then(() => RequestStorage.get().setShortLink(requestId, shortRequestUrl(current.seed)))
          .catch((e: unknown) => console.warn("[request] short link not saved:", e))
      },
      (e: unknown) => {
        // The next hand-out shares and publishes a fresh link rather than one that never resolves.
        links.current.set(requestId, { seed: randomLinkSeed(), status: "failed" })
        rerender()
        // The bell row and Receive tell the user; no dialog for a background publish.
        console.warn("[request] short link not published:", e)
      },
    )
  }, [code, bytes, deps])

  return { url, qrUrl, status, publish }
}

function useShortLinksEnabled(contractService: ContractService | null | undefined): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    if (!contractService) return
    let stopped = false
    void shortLinksEnabled(contractService).then((on) => !stopped && setEnabled(on))
    return () => {
      stopped = true
    }
  }, [contractService])
  return enabled
}

/** The fragment a short request link stands for, or undefined until its announce tx lands. */
export async function resolveShortRequest(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: LinkLocatorClasses,
  seed: Uint8Array,
): Promise<string | undefined> {
  const secret = await linkSecret(LinkKind.Request, seed)
  const [first] = await findLinkPayloads(node, contractService, secret)
  return first && bytesToBase64Url(first.bytes)
}
