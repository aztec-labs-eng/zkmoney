import { useCallback, useMemo, useReducer, useRef } from "react"
import { NO_FROM } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import { useAccountContext, useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import {
  base64UrlToBytes,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  bytesToBase64Url,
  claimFpcSponsoredFee,
  findLinkPayloads,
  linkAnnounceInteraction,
  LinkKind,
  linkSecret,
  MAX_LINK_PAYLOAD_BYTES,
  randomLinkSeed,
  registerSponsorFpc,
} from "@obsidion/sdk"
import { showReportableError } from "../../errors/errorModal"
import {
  claimSponsorContext,
  noteSubscribed,
  type ClaimSponsorDeps,
} from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { shortRequestUrl } from "../shortLinks"
import type { ReceiveCode } from "../receive/receiveCode"

/** A code's fragment as the bytes its short link announces, or undefined when they don't fit. */
function codePayload(code: ReceiveCode): Uint8Array | undefined {
  const fragment = code.url.slice(code.url.indexOf("#") + 1)
  const bytes = base64UrlToBytes(fragment)
  return bytes.length > 0 && bytes.length <= MAX_LINK_PAYLOAD_BYTES ? bytes : undefined
}

/**
 * Publish a code under its short link's seed: one sponsored call, no passkey. The FPC subscription
 * pays, folded into this tx when the account has none yet.
 */
async function announceCode(deps: ClaimSponsorDeps, seed: Uint8Array, bytes: Uint8Array) {
  const { wallet, account } = deps
  const user = account.getAddress()
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
  const secret = await linkSecret(LinkKind.Request, seed)
  const innerCalls = (await (await linkAnnounceInteraction(wallet, secret, bytes)).request()).calls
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
  // The user tags the tx, so the FPC's refreshed SubscriptionNote stays discoverable.
  await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: [user],
    fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
  })
  if (sponsor.subscribe) noteSubscribed(account, sponsor.fpcAddress, sponsor.railId)
}

/**
 * The short link to share for a Receive code, and the hand-out that publishes it. Each request gets
 * one seed, and its announce tx goes out once, on the first hand-out: codes re-mint unseen, so only
 * a tap may send it. The code's own link stands in while the wallet can't publish.
 */
export function useShortRequestLink(code: ReceiveCode | undefined) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()
  // One record per request, so the link a tap shares is always the one it publishes.
  const links = useRef(new Map<string, { seed: Uint8Array; published: boolean }>())
  const [, rerender] = useReducer((n: number) => n + 1, 0)

  const deps = useMemo((): ClaimSponsorDeps | undefined => {
    if (!obsidionWallet || !obsidionAccount || !contractService) return undefined
    return { wallet: obsidionWallet, account: obsidionAccount, contractService }
  }, [obsidionWallet, obsidionAccount, contractService])

  const bytes = useMemo(() => (code ? codePayload(code) : undefined), [code])
  let link: { seed: Uint8Array; published: boolean } | undefined
  if (code && bytes && deps) {
    link = links.current.get(code.requestId) ?? { seed: randomLinkSeed(), published: false }
    links.current.set(code.requestId, link)
  }
  const url = link ? shortRequestUrl(link.seed) : code?.url

  const publish = useCallback(() => {
    if (!code || !bytes || !deps) return
    const requestId = code.requestId
    const current = links.current.get(requestId)
    if (!current || current.published) return
    current.published = true
    void announceCode(deps, current.seed, bytes).catch((e: unknown) => {
      // The next hand-out shares and publishes a fresh link rather than one that never resolves.
      links.current.set(requestId, { seed: randomLinkSeed(), published: false })
      rerender()
      showReportableError(e, "request:short-link", {
        message: "Your link couldn't be published, so it won't open. Share it again for a new one.",
      })
    })
  }, [code, bytes, deps])

  return { url, publish }
}

/** The fragment a short request link stands for, or undefined until its announce tx lands. */
export async function resolveShortRequest(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  seed: Uint8Array,
): Promise<string | undefined> {
  const [first] = await findLinkPayloads(node, await linkSecret(LinkKind.Request, seed))
  return first && bytesToBase64Url(first.bytes)
}
