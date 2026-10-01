/**
 * Web glue for pots (shared-balance paylinks that pay out once): the same ClaimFPC-sponsored rail
 * as the direct/email flavors — every on-chain split leg rides a NO_FROM FPC batch via the
 * sponsored split methods on `PaylinkService`. Payout approval is off-chain: a member signs the
 * proposal with their pot-signing key and gossips it over XMTP; whoever holds enough signatures
 * executes. This module supplies the web inputs (sponsor context, master secret, amount parsing,
 * activity rows, signature storage + routing) and the fragment round-trips.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { formatUnits } from "viem"
import {
  PaylinkService,
  encodePaylinkInline,
  decodePaylinkInline,
  encodePotPubkey,
  nextOperationId,
  PaylinkActionEnum,
  signPotProposal,
  type PaylinkParams,
  type PotMemberSignature,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus, SplitPayoutMode } from "@obsidion/core/types"
import {
  getActiveNetworkId,
  parseEscrowAmount,
  PotSignatureStore,
  type PotSignatureRow,
} from "@obsidion/front-core"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { chainBinding, paylinkEscrowAddress, rosterTags } from "./potRoster"
import { getConfig } from "../../config/env"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import {
  failPaylinkRow,
  finishPaylinkRow,
  redeemPendingDeposits,
  startPaylinkRow,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import type { CreateStage, PaymentLink } from "./types"

export type SplitLinkDeps = SponsoredPaylinkDeps

function service(deps: SplitLinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
}

function decimals(): number {
  return tokenDecimalsForNetwork(getConfig().network)
}

/** Decode a split fragment, failing loudly on any other flavor. */
export function decodeSplitFragment(fragment: string): PaylinkParams {
  const params = decodePaylinkInline(fragment)
  if (
    params.paylinkType !== "paylinkSplit" ||
    !params.members?.length ||
    params.signerPubkeys?.length !== params.members.length
  ) {
    throw new Error("not a pot link")
  }
  return params
}

/** The connected account's roster index, or -1 when the viewer is not a member. */
export function splitMemberIndex(params: PaylinkParams, account: { toString(): string }): number {
  const me = account.toString()
  return (params.members ?? []).findIndex((m) => m.toString() === me)
}

async function requireMasterSecret() {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked. Unlock to use this pot")
  return masterSecret
}

export interface SplitRosterInput {
  /** Slot 0 is the creator. */
  members: AztecAddress[]
  signerPubkeys: Point[]
  memberTags: string[]
  /** What the members call it. Rides the fragment, never the chain. */
  name?: string
}

/**
 * Create a pot: mint its link, which nothing on chain has to see, then seed it with the creator's
 * first contribution when `seedAmountDisplay` is set (the pot's first tx — it works fine without).
 */
export async function createSplitLink(
  deps: SplitLinkDeps,
  roster: SplitRosterInput,
  mode: SplitPayoutMode,
  threshold: number,
  expiryDays: number,
  seedAmountDisplay?: string,
  onStage?: (stage: CreateStage) => void,
): Promise<PaymentLink> {
  onStage?.("building")
  const svc = service(deps)
  const masterSecret = await requireMasterSecret()
  const block = await deps.wallet.node.getBlock("latest" as never)
  if (!block) throw new Error("no L2 block — is the node running?")
  const expiresAt = block.header.globalVariables.timestamp + BigInt(expiryDays) * 86400n

  const params = await svc.mintSplitLink({
    members: roster.members,
    signerPubkeys: roster.signerPubkeys,
    mode,
    threshold: mode === "creator-only" ? 1 : threshold,
    expiresAt,
    token: deps.tokenService.tokenAddress,
    masterSecret,
  })
  params.memberTags = roster.memberTags
  params.name = roster.name

  let seededHuman = 0
  if (seedAmountDisplay) {
    const { human } = await fundSplitLinkWeb(deps, params, seedAmountDisplay, svc)
    seededHuman = human
  }

  onStage?.("submitting")
  const fragment = encodePaylinkInline(params)
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: seededHuman.toString(),
    status: "unclaimed",
    flavor: "split",
  }
}

/** Contribute to the pot (any member, any amount, repeatable). Records a PAY activity row. */
export async function fundSplitLinkWeb(
  deps: SplitLinkDeps,
  paramsOrFragment: PaylinkParams | string,
  amountDisplay: string,
  reuseService?: PaylinkService,
): Promise<{ txHash: string; human: number }> {
  const params =
    typeof paramsOrFragment === "string" ? decodeSplitFragment(paramsOrFragment) : paramsOrFragment
  const svc = reuseService ?? service(deps)
  const { atomic, human } = parseEscrowAmount(amountDisplay, decimals())
  // Parked L1 funding deposits are claimed lazily by the first spend — same rail as the
  // direct-link create.
  await redeemPendingDeposits(deps)

  const { queueId, operationId } = await startPaylinkRow(
    deps,
    svc,
    "paylink-create",
    PaylinkActionEnum.PAY,
    human,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const txHash = await svc.fundSponsoredSplitLink(params, atomic, sponsor, { operationId })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    maybeRefuelFpc(deps)
    await finishPaylinkRow(queueId, txHash, { payToEmailSecret: params.secret.toString() })
    return { txHash, human }
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/**
 * Count money that reached the escrow outside `fund` — a deposit to one of the pot's addresses, or
 * a plain transfer — as the creator's contribution. Creator only. Records a PAY activity row.
 */
export async function creditSplitLinkWeb(
  deps: SplitLinkDeps,
  paramsOrFragment: PaylinkParams | string,
  atomic: bigint,
  reuseService?: PaylinkService,
): Promise<{ txHash: string; human: number }> {
  const params =
    typeof paramsOrFragment === "string" ? decodeSplitFragment(paramsOrFragment) : paramsOrFragment
  const svc = reuseService ?? service(deps)
  const human = Number(formatUnits(atomic, decimals()))
  const { queueId, operationId } = await startPaylinkRow(
    deps,
    svc,
    "paylink-create",
    PaylinkActionEnum.PAY,
    human,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const txHash = await svc.creditSponsoredSplitLink(params, atomic, sponsor, { operationId })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    maybeRefuelFpc(deps)
    await finishPaylinkRow(queueId, txHash, { payToEmailSecret: params.secret.toString() })
    return { txHash, human }
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/** Where a signature went: one outcome per other roster member. */
export interface PotSignatureDelivery {
  memberIndex: number
  tag: string | null
  delivered: boolean
}

/**
 * Sign a payout proposal locally (no tx, no passkey: the master secret is in memory), remember
 * the signature, and gossip it to every other member so any of them can execute. `amounts` is one
 * atomic value per member, roster order, summing to the pot.
 */
export async function signSplitPayout(
  deps: SplitLinkDeps,
  fragment: string,
  amounts: bigint[],
): Promise<{ proposalHash: string; signature: string; deliveries: PotSignatureDelivery[] }> {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  if (meIdx < 0) throw new Error("not a member of this pot")
  const masterSecret = await requireMasterSecret()
  const potAddress = await paylinkEscrowAddress(fragment, params)
  const { signature, proposalHash } = await signPotProposal({
    masterSecret,
    potAddress,
    ...(await chainBinding(deps.wallet)),
    amounts,
  })
  const amountsAtomic = amounts.map((a) => a.toString())
  await PotSignatureStore.get().addIfAbsent(potAddress.toString(), {
    proposalHash,
    amountsAtomic,
    memberIndex: meIdx,
    pubkey: encodePotPubkey(params.signerPubkeys![meIdx]!),
    signature,
    mine: true,
    receivedAt: Date.now(),
  })

  const broadcaster = getRequestBroadcaster()
  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  const tags = await rosterTags(params)
  const deliveries = await Promise.all(
    params.members!.map(async (_, memberIndex): Promise<PotSignatureDelivery | null> => {
      if (memberIndex === meIdx) return null
      const tag = tags[memberIndex] ?? null
      if (!tag || !broadcaster || !senderTag || !networkId) {
        return { memberIndex, tag, delivered: false }
      }
      try {
        const result = await broadcaster.broadcastPotSignature({
          recipientXmtpAddress: await resolveXmtpAddress(tag),
          potAddress: potAddress.toString(),
          networkId,
          proposalHash,
          amountsAtomic,
          memberIndex: meIdx,
          senderTag,
          signature,
        })
        return { memberIndex, tag, delivered: result.status === "sent" }
      } catch {
        return { memberIndex, tag, delivered: false }
      }
    }),
  )
  return {
    proposalHash,
    signature,
    deliveries: deliveries.filter((d): d is PotSignatureDelivery => d !== null),
  }
}

/** Execute the payout with the signatures this device holds for `amounts` (one sponsored tx). */
export async function executeSplitPayout(
  deps: SplitLinkDeps,
  fragment: string,
  amounts: bigint[],
  signatures: PotMemberSignature[],
): Promise<string> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  const txHash = await svc.distributeSponsoredSplit(params, amounts, signatures, sponsor, {
    operationId: nextOperationId("send"),
  })
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc(deps)
  return txHash
}

/** The signatures this device knows for one pot, grouped by proposal (most-signed first). */
export async function knownSplitSignatures(
  fragment: string,
): Promise<{ potAddress: string; rows: PotSignatureRow[] }> {
  const params = decodeSplitFragment(fragment)
  const potAddress = (await paylinkEscrowAddress(fragment, params)).toString()
  const rows = await PotSignatureStore.get().list(potAddress)
  return { potAddress, rows }
}

/** Pull the caller's decided payout share. Records a CLAIM activity row. */
export async function claimSplitPayoutWeb(
  deps: SplitLinkDeps,
  fragment: string,
  amountHuman: number,
): Promise<string> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const { queueId, operationId } = await startPaylinkRow(
    deps,
    svc,
    "paylink-claim",
    PaylinkActionEnum.CLAIM,
    amountHuman,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const txHash = await svc.claimSponsoredSplitPayout(params, sponsor, { operationId })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    await finishPaylinkRow(queueId, txHash)
    return txHash
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/** Reclaim the caller's own contributions after expiry. Records a CLAIM_BACK activity row. */
export async function reclaimSplitWeb(
  deps: SplitLinkDeps,
  fragment: string,
  amountHuman: number,
): Promise<string> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const { queueId, operationId } = await startPaylinkRow(
    deps,
    svc,
    "paylink-refund",
    PaylinkActionEnum.CLAIM_BACK,
    amountHuman,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const txHash = await svc.refundSponsoredSplitLink(params, sponsor, { operationId })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    await finishPaylinkRow(queueId, txHash)
    return txHash
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/** Full on-chain view of the link for the /link screen. */
export async function splitLinkStatus(
  deps: SplitLinkDeps,
  fragment: string,
): Promise<{ params: PaylinkParams; status: SplitLinkStatus }> {
  const params = decodeSplitFragment(fragment)
  const status = await service(deps).getSplitLinkStatus(params)
  return { params, status }
}

export function formatSplitAmount(atomic: bigint): string {
  return formatUnits(atomic, decimals())
}
