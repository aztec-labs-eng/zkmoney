/**
 * Web glue for group links (a long-running shared balance): the same ClaimFPC-sponsored (gasless)
 * rail as every other flavor. A payout is authorized off-chain — a member signs the salted
 * proposal with their pot-signing key and gossips it over XMTP; whoever holds enough signatures
 * submits. This module supplies the web inputs (sponsor context, master secret, amount parsing,
 * activity rows, signature storage + routing) and the fragment round-trips.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { formatUnits } from "viem"
import {
  PaylinkService,
  computeGroupProposalHash,
  encodePaylinkInline,
  decodePaylinkInline,
  encodePotPubkey,
  groupPayoutToRosterAmounts,
  nextOperationId,
  PaylinkActionEnum,
  signGroupProposal,
  type PaylinkParams,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type {
  GroupPayout,
  GroupPayoutMode,
  GroupSignature,
  GroupStatus,
} from "@obsidion/core/types"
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
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import {
  failPaylinkRow,
  finishPaylinkRow,
  redeemPendingDeposits,
  startPaylinkRow,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import type { PotSignatureDelivery } from "./splitLink"
import type { CreateStage, PaymentLink } from "./types"

export type GroupLinkDeps = SponsoredPaylinkDeps

function service(deps: GroupLinkDeps): PaylinkService {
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

/** Decode a group fragment, failing loudly on any other flavor. */
export function decodeGroupFragment(fragment: string): PaylinkParams {
  const params = decodePaylinkInline(fragment)
  if (
    params.paylinkType !== DEFAULT_CONTRACTS.paylinkGroup ||
    !params.members?.length ||
    params.signerPubkeys?.length !== params.members.length
  ) {
    throw new Error("not a group link")
  }
  return params
}

/** The connected account's roster index, or -1 when the viewer is not a member. */
export function groupMemberIndex(params: PaylinkParams, account: { toString(): string }): number {
  const me = account.toString()
  return (params.members ?? []).findIndex((m) => m.toString() === me)
}

async function requireMasterSecret() {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked. Unlock to use this group")
  return masterSecret
}

export interface GroupRosterInput {
  /** Slot 0 is the creator. */
  members: AztecAddress[]
  signerPubkeys: Point[]
  memberTags: string[]
  /** What the members call it. Rides the fragment, never the chain. */
  name?: string
}

/**
 * Create a group (setup tx), then seed the balance with the creator's first contribution when
 * `seedAmountDisplay` is set (a second, separate tx — the group works fine without it).
 */
export async function createGroupLink(
  deps: GroupLinkDeps,
  roster: GroupRosterInput,
  mode: GroupPayoutMode,
  threshold: number,
  seedAmountDisplay?: string,
  onStage?: (stage: CreateStage) => void,
): Promise<PaymentLink> {
  onStage?.("building")
  const svc = service(deps)
  const masterSecret = await requireMasterSecret()

  const sponsor = await claimSponsorContext(deps)
  onStage?.("proving")
  const params = await svc.createSponsoredGroup(
    {
      members: roster.members,
      signerPubkeys: roster.signerPubkeys,
      memberTags: roster.memberTags,
      name: roster.name,
      mode,
      threshold: mode === "creator-only" ? 1 : threshold,
      token: deps.tokenService.tokenAddress,
      masterSecret,
    },
    sponsor,
    { operationId: nextOperationId("paylink-create") },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
  maybeRefuelFpc(deps)

  let seededHuman = 0
  if (seedAmountDisplay) {
    const { human } = await contributeGroupWeb(deps, params, seedAmountDisplay, svc)
    seededHuman = human
  }

  onStage?.("submitting")
  const fragment = encodePaylinkInline(params)
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: seededHuman.toString(),
    status: "unclaimed",
    flavor: "group",
  }
}

/** Contribute to the group (any member, any amount, repeatable). Records a PAY activity row. */
export async function contributeGroupWeb(
  deps: GroupLinkDeps,
  paramsOrFragment: PaylinkParams | string,
  amountDisplay: string,
  reuseService?: PaylinkService,
): Promise<{ txHash: string; human: number }> {
  const params =
    typeof paramsOrFragment === "string" ? decodeGroupFragment(paramsOrFragment) : paramsOrFragment
  const svc = reuseService ?? service(deps)
  const { atomic, human } = parseEscrowAmount(amountDisplay, decimals())
  await redeemPendingDeposits(deps)

  const queueId = await startPaylinkRow(deps, svc, "paylink-create", PaylinkActionEnum.PAY, human, {
    flavor: "group",
  })
  try {
    const sponsor = await claimSponsorContext(deps)
    const txHash = await svc.contributeSponsoredGroup(params, atomic, sponsor, {
      operationId: nextOperationId("paylink-create"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc(deps)
    await finishPaylinkRow(queueId, txHash, { payToEmailSecret: params.secret.toString() })
    return { txHash, human }
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/**
 * Sign a payout proposal locally (no tx, no passkey: the master secret is in memory), remember the
 * signature, and gossip it to every other member so any of them can execute. The wire carries the
 * roster-ordered amounts a receiver rebuilds the sparse proposal from.
 */
export async function signGroupPayoutWeb(
  deps: GroupLinkDeps,
  fragment: string,
  payout: GroupPayout,
): Promise<{ proposalHash: string; signature: string; deliveries: PotSignatureDelivery[] }> {
  const params = decodeGroupFragment(fragment)
  const meIdx = groupMemberIndex(params, deps.account.getAddress())
  if (meIdx < 0) throw new Error("not a member of this group")
  const masterSecret = await requireMasterSecret()
  const groupAddress = await paylinkEscrowAddress(fragment, params)
  const { signature, proposalHash } = await signGroupProposal({
    masterSecret,
    groupAddress,
    ...(await chainBinding(deps.wallet)),
    payout,
  })
  const members = params.members!
  const amountsAtomic = groupPayoutToRosterAmounts(payout, members.length).map((a) => a.toString())
  await PotSignatureStore.get().addIfAbsent(groupAddress.toString(), {
    proposalHash,
    amountsAtomic,
    memberIndex: meIdx,
    pubkey: encodePotPubkey(params.signerPubkeys![meIdx]!),
    signature,
    salt: payout.salt,
    closesGroup: payout.close ?? false,
    mine: true,
    receivedAt: Date.now(),
  })

  const broadcaster = getRequestBroadcaster()
  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  const tags = await rosterTags(params)
  const deliveries = await Promise.all(
    members.map(async (_, memberIndex): Promise<PotSignatureDelivery | null> => {
      if (memberIndex === meIdx) return null
      const tag = tags[memberIndex] ?? null
      if (!tag || !broadcaster || !senderTag || !networkId) {
        return { memberIndex, tag, delivered: false }
      }
      try {
        const result = await broadcaster.broadcastPotSignature({
          recipientXmtpAddress: await resolveXmtpAddress(tag),
          potAddress: groupAddress.toString(),
          networkId,
          proposalHash,
          amountsAtomic,
          memberIndex: meIdx,
          senderTag,
          signature,
          salt: payout.salt,
          closesGroup: payout.close ?? false,
          potKind: "group",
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

/**
 * Execute a payout (or a close) with the signatures this device holds (one sponsored tx). The
 * executor's own leg, when they have one, is what the activity feed records.
 */
export async function executeGroupPayoutWeb(
  deps: GroupLinkDeps,
  fragment: string,
  payout: GroupPayout,
  signatures: GroupSignature[],
): Promise<string> {
  const params = decodeGroupFragment(fragment)
  const svc = service(deps)
  const meIdx = groupMemberIndex(params, deps.account.getAddress())
  const legIndex = payout.recipients.indexOf(meIdx)
  const myLeg = legIndex >= 0 ? payout.amounts[legIndex] ?? 0n : 0n
  const queueId =
    myLeg > 0n
      ? await startPaylinkRow(
          deps,
          svc,
          "paylink-claim",
          PaylinkActionEnum.CLAIM,
          Number(formatUnits(myLeg, decimals())),
          { flavor: "group" },
        )
      : undefined
  try {
    const sponsor = await claimSponsorContext(deps)
    const send = payout.close ? svc.closeSponsoredGroup : svc.executeSponsoredGroupPayout
    const txHash = await send.call(svc, params, payout, signatures, sponsor, {
      operationId: nextOperationId("send"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc(deps)
    if (queueId) await finishPaylinkRow(queueId, txHash)
    return txHash
  } catch (e) {
    if (queueId) failPaylinkRow(queueId, e)
    throw e
  }
}

/** The signatures this device knows for one group, across proposals. */
export async function knownGroupSignatures(
  fragment: string,
): Promise<{ groupAddress: string; rows: PotSignatureRow[] }> {
  const params = decodeGroupFragment(fragment)
  const groupAddress = (await paylinkEscrowAddress(fragment, params)).toString()
  const rows = await PotSignatureStore.get().list(groupAddress)
  return { groupAddress, rows }
}

/**
 * Full on-chain view of the group. Reconstructing the escrow is also what registers each roster
 * member's tag secret, so this call is the "open" a member's device needs before it can see what
 * the group paid.
 */
export async function groupLinkStatus(
  deps: GroupLinkDeps,
  fragment: string,
): Promise<{ params: PaylinkParams; status: GroupStatus }> {
  const params = decodeGroupFragment(fragment)
  const status = await service(deps).getGroupStatus(params)
  return { params, status }
}

/** The proposal hash a set of signatures has to match to be usable for `payout`. */
export function groupProposalHash(payout: GroupPayout): string {
  return computeGroupProposalHash(payout)
}
