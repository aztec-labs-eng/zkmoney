import { formatUnits } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, tokenDecimalsForNetwork, type Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  decodePaylinkInline,
  PAYLINK_TERMS_REFUSAL,
  PaylinkService,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import { withTimeout } from "../../../utils/withTimeout"
import type { RegistryTagResolution } from "../RegistryTagResolver"

/** Cap on `viewLink`'s escrow-note read; see the call site. */
export const NOTE_READ_TIMEOUT_MS = 20_000
const SENDER_TAG_CHECK_TIMEOUT_MS = 5_000

/**
 * `claimed`: the nullifier is spent, by a claim or the sender's refund. `expired`: unspent past `claimableUntil` by
 * chain time (`withExpiry`). `retired`: made on an earlier rollup of this chain; its funds go back to the sender.
 */
export type LinkStatus = "unclaimed" | "claimed" | "expired" | "retired"

export type LinkFlavor = "direct" | "email"

/** A paylink as its fragment and its escrow note show it. */
export interface LinkView {
  /** The self-contained reconstruction payload (base64url CBOR, rides the URL fragment). */
  fragment: string
  /**
   * Display amount in the wallet token, read from the escrow note: absent until that lands and once
   * the note is spent. The link's own figure is unsigned text and never shown. A creator's copy carries
   * the amount it was made with.
   */
  amount?: string
  /** Source token read from the escrow note. */
  tokenAddress?: string
  status: LinkStatus
  flavor: LinkFlavor
  /** Email the claim is locked to (email flavor only), off the funding transfer's created lane. */
  email?: string
  /** The claim commitment the escrow note binds (email flavor only), hex. */
  commitment?: string
  /** Unix seconds the claim window opens (`from_claimable`). From the escrow note or this device's create row. */
  claimableFrom?: number
  /** Unix seconds the claim window closes (`until_claimable`), from the escrow note. */
  claimableUntil?: number
  /** L2 tx that funded the escrow. Known once the create lands; a link minted before that carries none. */
  txHash?: string
  /** Creator's memo, off the escrow's funding transfer, or set on create. */
  memo?: string
  /** Creator's tag off the funding transfer, kept only once the name registry puts it on its sender. */
  senderTag?: string
}

/** What decoding a link reads of the page: its network, and whether email-locked links are on. */
export interface LinkPageFacts {
  network: Network
  l1ChainId: number
  /** The rollup the page's profile pins: a link made on another rollup of this L1 chain is retired. */
  profileRollupVersion: string
  emailLockedLinks: boolean
}

/** Wallet + contract service are enough for the nullifier status read (no passkey). */
export interface LinkViewDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  /** When present, `sync_note` simulates from this account instead of the placeholder. */
  account?: ObsidionAccount
  facts: LinkPageFacts
  /** `tag`'s name registry resolution, which the funding transfer's sender must match. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
}

/** An email-locked link, or an email lock at creation, while email-locked links are off. */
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
export function decodeLink(facts: LinkPageFacts, fragment: string): LinkView {
  const params = decodePaylinkInline(fragment)
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  if (flavor === "email" && !facts.emailLockedLinks) throw new EmailPaylinkUnsupportedError()
  const link: LinkView = { fragment, status: "unclaimed", flavor }
  return isRetiredLink(params, facts) ? { ...link, status: "retired" } : link
}

/**
 * A link funded on another rollup of this L1 chain, an earlier generation's: its escrow is not on
 * this rollup, so nothing can claim it here. A link for another L1 chain is not retired; the SDK
 * refuses it.
 */
export function isRetiredLink(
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
function statusService(
  deps: Pick<LinkViewDeps, "wallet" | "contractService" | "account">,
): PaylinkService {
  const sender =
    deps.account ?? ({ getAddress: () => AztecAddress.ZERO } as unknown as ObsidionAccount)
  return new PaylinkService(deps.wallet, sender, {} as TokenService, deps.contractService)
}

/**
 * The funding transfer's sender tag, kept only when the name registry resolves it to that
 * transfer's sender: the creator writes the tag, so any creator could write any tag. A read that
 * fails drops it.
 */
export async function verifiedSenderTag(
  resolveTag: LinkViewDeps["resolveTag"],
  tag?: string,
  from?: string,
): Promise<string | undefined> {
  if (!tag || !from) return undefined
  try {
    const resolution = await withTimeout(resolveTag(tag), SENDER_TAG_CHECK_TIMEOUT_MS)
    return resolution.status === "resolved" &&
      resolution.l2Address.toLowerCase() === from.toLowerCase()
      ? tag
      : undefined
  } catch {
    return undefined
  }
}

/** Whether the link's note is spent on chain, read now: the nullifier read the sweep makes. */
export function linkClaimed(
  deps: Pick<LinkViewDeps, "wallet" | "contractService" | "account">,
  fragment: string,
): Promise<boolean> {
  return statusService(deps).isPaylinkClaimed(decodePaylinkInline(fragment))
}

/** The block the link's note was spent in, read now; undefined while it is unspent. */
export function linkClaimBlock(
  deps: Pick<LinkViewDeps, "wallet" | "contractService" | "account">,
  fragment: string,
): Promise<number | undefined> {
  return statusService(deps).paylinkClaimBlock(decodePaylinkInline(fragment))
}

/**
 * Decode a link + read its on-chain status via the paylink nullifier tree
 * (`PaylinkService.isPaylinkClaimed`). Needs only wallet + contractService — no
 * passkey. `resolveLink` also unpacks `from_claimable` so `/link` can withhold Claim
 * during grace; the placeholder sender is enough to reconstruct the escrow.
 */
export async function viewLink(deps: LinkViewDeps, fragment: string): Promise<LinkView> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(deps.facts, fragment)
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
    const decimals = tokenDecimalsForNetwork(deps.facts.network)
    const senderTag = await verifiedSenderTag(deps.resolveTag, resolved.senderTag, resolved.from)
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
