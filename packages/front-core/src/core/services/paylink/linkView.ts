/** Cap on `viewLink`'s escrow-note read; see the call site. */
const NOTE_READ_TIMEOUT_MS = 20_000
const SENDER_TAG_CHECK_TIMEOUT_MS = 5_000

/** An email-locked link, or an email lock at creation, while `emailLockedLinksEnabled` is off. */
export class EmailPaylinkUnsupportedError extends Error {
  constructor() {
    super("Email-locked payment links aren't supported in this wallet.")
    this.name = "EmailPaylinkUnsupportedError"
  }
}

/**
 * Decode a link fragment into its display shape — no wallet needed. The fragment names the flavor
 * and nothing else to show: amount, email, memo and funding tx wait for `viewLink` to read the
 * escrow. Status starts unclaimed until `viewLink` reads the nullifier, or retired for a link made
 * on another rollup of this L1 chain.
 *
 * Every inbound link decodes here (`/link`, Home's stash, `viewLink`), so an email link is refused
 * while email-locked links are off, before any signup, Google sign-in or transaction.
 */
export function decodeLink(config: WebWalletConfig, fragment: string): PaymentLink {
  const params = decodePaylinkInline(fragment)
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  if (flavor === "email" && !emailLockedLinksEnabled) throw new EmailPaylinkUnsupportedError()
  const link = linkShape(config.network, fragment, undefined, flavor)
  return isRetiredLink(params, config) ? { ...link, status: "retired" } : link
}

/**
 * A link funded on another rollup of this L1 chain, an earlier generation's: its escrow is not on
 * this rollup, so nothing can claim it here. A link for another L1 chain is not retired; the SDK
 * refuses it.
 */
function isRetiredLink(
  params: { chainId: number; rollupVersion: number },
  config: { l1ChainId: number; profileRollupVersion: string },
): boolean {
  return (
    params.chainId === config.l1ChainId &&
    String(params.rollupVersion) !== config.profileRollupVersion
  )
}
/**
 * `PaylinkService` requires an Account/TokenService in its constructor, but the status and note
 * reads use neither: the memo comes off the token the escrow note names. Placeholders keep the
 * status path runnable before passkey unlock.
 */
function statusService(deps: ViewLinkDeps): PaylinkService {
  const sender =
    deps.account ?? ({ getAddress: () => AztecAddress.ZERO } as unknown as ObsidionAccount)
  return new PaylinkService(deps.wallet, sender, {} as TokenService, deps.contractService)
}

/**
 * The funding transfer's sender tag, kept only when the name registry resolves it to that
 * transfer's sender: the creator writes the tag, so any creator could write any tag. A read that
 * fails drops it.
 */
async function verifiedSenderTag(
  page: PageFacts,
  tag?: string,
  from?: string,
): Promise<string | undefined> {
  if (!tag || !from) return undefined
  try {
    const resolution = await withTimeout(
      resolveTagViaRegistry(page, tag),
      SENDER_TAG_CHECK_TIMEOUT_MS,
    )
    return resolution.status === "resolved" &&
      resolution.l2Address.toLowerCase() === from.toLowerCase()
      ? tag
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Decode a link + read its on-chain status via the paylink nullifier tree
 * (`PaylinkService.isPaylinkClaimed`). Needs only wallet + contractService — no
 * passkey. `resolveLink` also unpacks `from_claimable` so `/link` can withhold Claim
 * during grace; the placeholder sender is enough to reconstruct the escrow.
 */
/** Whether the link's note is spent on chain, read now: the nullifier read the sweep makes. */
export function linkClaimed(deps: ViewLinkDeps, fragment: string): Promise<boolean> {
  return statusService(deps).isPaylinkClaimed(decodePaylinkInline(fragment))
}

export async function viewLink(deps: ViewLinkDeps, fragment: string): Promise<PaymentLink> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(deps.session.page.config, fragment)
  if (link.status === "retired") return link
  const svc = statusService(deps)
  const claimed = await svc.isPaylinkClaimed(params)
  if (claimed) return { ...link, status: "claimed" }
  try {
    // The note read is a PXE simulation that can wait on block sync (the PXE trails the tip; a
    // just-created escrow's note is unreadable until the chain moves on). Bound it so a stalled
    // read cannot pin the screen's status check; without it the link shows as claimable now and
    // the contract still gates the claim.
    const resolved = await withTimeout(svc.resolveLink(params, deps.account), NOTE_READ_TIMEOUT_MS)
    const { page } = deps.session
    const decimals = tokenDecimalsForNetwork(page.config.network)
    const senderTag = await verifiedSenderTag(page, resolved.senderTag, resolved.from)
    return {
      ...link,
      status: "unclaimed",
      amount: formatUnits(resolved.note.amount, decimals),
      tokenAddress: resolved.note.tokenAddress.toString(),
      claimableFrom: resolved.note.claimableFrom,
      claimableUntil: resolved.note.claimableUntil,
      memo: resolved.memo,
      senderTag,
      email: resolved.email,
      commitment: resolved.commitment.toString(),
      txHash: resolved.txHash,
    }
  } catch (e) {
    // A note other than the one the link was made for is refused outright.
    if (e instanceof Error && e.message === PAYLINK_TERMS_REFUSAL)
      throw new WalletError("paylink.termsMismatch", PAYLINK_TERMS_REFUSAL, { cause: e })
    // Note sync failed but nullifier says unclaimed — no amount to show; the watcher retries.
  }
  return { ...link, status: "unclaimed" }
}
