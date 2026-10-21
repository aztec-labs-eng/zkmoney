/**
 * Web glue for pots. Every on-chain pot call rides the ClaimFPC-sponsored rail through
 * `PaylinkService`. Anything that moves the pot is a proposal: members sign it with their pot key
 * and gossip the signature over XMTP; whichever wallet sees enough signatures runs it. Payouts are
 * pushed to each member's own address, never claimed.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  PaylinkService,
  buildPotJoin,
  buildPotSignature,
  derivePotSigningPubkey,
  encodePaylinkInline,
  newPotProposal,
  decodePaylinkInline,
  encodePotPubkey,
  nextOperationId,
  PaylinkActionEnum,
  payoutTicketToWire,
  potProposalToWire,
  signPotJoin,
  signPotProposal,
  type PaylinkParams,
  type PayoutTicketWire,
  type PotArrival,
  type PotExecuteOptions,
  type PotExecution,
  type PotMemberSignature,
  type PotProposal,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus, SplitPayoutMode } from "@obsidion/core/types"
import {
  getActiveNetworkId,
  parseEscrowAmount,
  PotActivityStore,
  PotJoinStore,
  PotOutRefusedError,
  PotSignatureStore,
  PotTicketStore,
  potRunId,
  potRunReason,
  sanitizePotName,
  savingsValue,
  type PotPayoutReason,
  type PotSignatureRow,
} from "@obsidion/front-core"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { sendOrQueue } from "../group/messageOutbox"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { chainBinding, paylinkEscrowAddress, rosterTags } from "./potRoster"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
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

export const WRONG_POT_KEY = "This pot has the wrong key for you."

/** Whether the roster holds this wallet's own pot key at its slot. */
export async function ownPotKeyMatches(
  params: PaylinkParams,
  memberIndex: number,
): Promise<boolean> {
  const listed = params.signerPubkeys?.[memberIndex]
  if (!listed) return false
  const own = await derivePotSigningPubkey(await requireMasterSecret())
  return encodePotPubkey(own) === encodePotPubkey(listed)
}

export interface SplitRosterInput {
  /** Slot 0 is the creator. */
  members: AztecAddress[]
  signerPubkeys: Point[]
  memberTags: string[]
  /** What the members call it. Rides the fragment, never the chain. */
  name?: string
}

/** What the new-pot form decides. */
export interface PotSettings {
  mode: SplitPayoutMode
  threshold: number
  /** Atomic units; absent = no goal. */
  goal?: bigint
  /** Unix seconds; absent = no date. */
  date?: number
  /** A missed goal refunds everyone after `date`; otherwise the members decide then. */
  refundIfMissed: boolean
  /** The pot saves: it holds sUSDS from its first add to its last payout. Fixed at creation. */
  savings: boolean
  /** Anyone holding the link can add: to a DAI pot through a one-time relay, to a saving pot by Sky. */
  anyoneCanAdd?: boolean
  groupId?: string
}

const savingsSync = () => import("./potSavingsSync")

/** The refund date the escrow commits to: only a goal that refunds when missed has one. */
export function potRefundDate(
  settings: Pick<PotSettings, "goal" | "date" | "refundIfMissed">,
): bigint {
  return settings.refundIfMissed && settings.goal && settings.date ? BigInt(settings.date) : 0n
}

/** Mint a pot's link. Nothing goes on chain until the first contribution. */
export async function createSplitLink(
  deps: SplitLinkDeps,
  roster: SplitRosterInput,
  settings: PotSettings,
  onStage?: (stage: CreateStage) => void,
): Promise<PaymentLink> {
  onStage?.("building")
  const masterSecret = await requireMasterSecret()
  // A pot that cannot save here (no Sky deployment, or a frozen portal) is a DAI pot.
  const saving = settings.savings ? await (await savingsSync()).potSavingsChoice() : undefined
  const params = await service(deps).mintSplitLink({
    members: roster.members,
    signerPubkeys: roster.signerPubkeys,
    mode: settings.mode,
    threshold: settings.mode === "creator-only" ? 1 : settings.threshold,
    expiresAt: potRefundDate(settings),
    token: saving?.token ?? deps.tokenService.tokenAddress,
    ...(saving && { arrivalPortal: saving.arrivalPortal }),
    goal: settings.goal,
    date: settings.date,
    groupId: settings.groupId,
    masterSecret,
  })
  params.memberTags = roster.memberTags
  params.name = roster.name
  if (settings.anyoneCanAdd) params.potOpen = true

  onStage?.("submitting")
  const fragment = encodePaylinkInline(params)
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: "0",
    status: "unclaimed",
    flavor: "split",
  }
}

/** Contribute to the pot (any member, any amount, repeatable). Records a PAY activity row. */
export async function fundSplitLinkWeb(
  deps: SplitLinkDeps,
  paramsOrFragment: PaylinkParams | string,
  amountDisplay: string,
): Promise<{ txHash: string; human: number }> {
  const params =
    typeof paramsOrFragment === "string" ? decodeSplitFragment(paramsOrFragment) : paramsOrFragment
  const svc = service(deps)
  const { atomic, human } = parseEscrowAmount(amountDisplay, decimals())
  // Parked L1 funding deposits are claimed lazily by the first spend.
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

/** Where a signature went: one outcome per other roster member. */
export interface PotSignatureDelivery {
  memberIndex: number
  tag: string | null
  delivered: boolean
}

/** Gossip signed proposals to every other member; the outbox keeps whatever does not go out now. */
async function broadcastPotRow(
  params: PaylinkParams,
  potAddress: string,
  meIdx: number,
  rows: Pick<PotSignatureRow, "proposalHash" | "proposal" | "bundleId" | "signature">[],
): Promise<PotSignatureDelivery[]> {
  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  const tags = await rosterTags(params)
  const potName = sanitizePotName(params.name)
  const others = params.members!.map((_, i) => i).filter((i) => i !== meIdx)
  const routable = others.map((i) => tags[i]).filter((tag): tag is string => !!tag)
  const delivered = new Map<string, boolean>()
  if (senderTag && networkId) {
    for (const row of rows) {
      let content
      try {
        content = buildPotSignature({
          potAddress,
          networkId,
          proposalHash: row.proposalHash,
          proposal: row.proposal,
          ...(row.bundleId ? { bundleId: row.bundleId } : {}),
          memberIndex: meIdx,
          senderTag,
          signature: row.signature,
          ...(potName ? { potName } : {}),
        })
      } catch {
        routable.forEach((tag) => delivered.set(tag, false))
        continue
      }
      for (const d of await sendOrQueue(row.signature, routable, content)) {
        delivered.set(d.tag, (delivered.get(d.tag) ?? true) && d.delivered)
      }
    }
  }
  return others.map((memberIndex) => {
    const tag = tags[memberIndex] ?? null
    return { memberIndex, tag, delivered: !!tag && delivered.get(tag) === true }
  })
}

/**
 * Approve proposals with this wallet's pot key (no tx, no passkey prompt), remember the
 * signatures, and gossip them so any member can run them. Several proposals signed together share
 * a bundle id.
 */
export async function signPotProposals(
  deps: SplitLinkDeps,
  fragment: string,
  proposals: PotProposal[],
): Promise<{ signed: PotSignatureRow[]; deliveries: PotSignatureDelivery[] }> {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  if (meIdx < 0) throw new Error("not a member of this pot")
  if (!(await ownPotKeyMatches(params, meIdx))) throw new Error(WRONG_POT_KEY)
  const masterSecret = await requireMasterSecret()
  const potAddress = await paylinkEscrowAddress(fragment, params)
  const binding = await chainBinding(deps.wallet)
  const bundleId = proposals.length > 1 ? crypto.randomUUID() : undefined
  const signed: PotSignatureRow[] = []
  for (const proposal of proposals) {
    const { signature, proposalHash } = await signPotProposal({
      masterSecret,
      potAddress,
      ...binding,
      proposal,
    })
    const row: PotSignatureRow = {
      proposalHash,
      proposal: potProposalToWire(proposal),
      ...(bundleId ? { bundleId } : {}),
      memberIndex: meIdx,
      pubkey: encodePotPubkey(params.signerPubkeys![meIdx]!),
      signature,
      mine: true,
      receivedAt: Date.now(),
    }
    await PotSignatureStore.get(webStorage).addIfAbsent(potAddress.toString(), row)
    signed.push(row)
  }
  const deliveries = await broadcastPotRow(params, potAddress.toString(), meIdx, signed)
  return { signed, deliveries }
}

/** Send this wallet's signature on a proposal again to the members who have not signed it. */
export async function nudgePotProposal(
  deps: SplitLinkDeps,
  fragment: string,
  row: PotSignatureRow,
): Promise<PotSignatureDelivery[]> {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  const potAddress = await paylinkEscrowAddress(fragment, params)
  return broadcastPotRow(params, potAddress.toString(), meIdx, [row])
}

/**
 * Run an approved proposal on the sponsored rail, from the user's tap: one signature covers the run,
 * the credits it needs and the payout pushes after it. Resolves once the run lands; `followUps`
 * carries the pushes. In a pot that saves, a burn is checked again before it runs, a pay credits the
 * parked arrivals it needs, and whoever it paid by tag is told how to claim it.
 */
export async function runPotProposal(
  deps: SplitLinkDeps,
  fragment: string,
  proposal: PotProposal,
  signatures: PotMemberSignature[],
): Promise<PotExecution> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const reason = potRunReason(proposal.action)
  const run = async (options: PotExecuteOptions) => {
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const result = await svc.executeSponsoredPotProposal(params, proposal, signatures, sponsor, {
      operationId: nextOperationId("send"),
      origin: "tap",
      ...options,
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    maybeRefuelFpc(deps)
    // Before the run returns, so the read that shows it finds it ran here and the bell stays quiet.
    await notePotRuns(fragment, params, [result.txHash], reason)
    void result.followUps.then(({ txHashes, error }) => {
      void notePotRuns(fragment, params, txHashes, reason)
      if (error) console.warn("[pots] payouts left to send", error)
    })
    return result
  }
  if (!svc.splitSaves(params)) return run({})
  const sync = await savingsSync()
  const pot = await paylinkEscrowAddress(fragment, params)
  if (proposal.out) {
    const problem = await sync.potOutProblem(deps.wallet, params, pot, proposal.out)
    if (problem) throw new PotOutRefusedError(problem)
  }
  const arrivals =
    proposal.action === "pay" && !proposal.credits?.length
      ? parkedArrivals(sync, pot.toString())
      : undefined
  const result = await run({
    ...(await savingsOptions(deps, params, pot.toString())),
    ...(arrivals?.length ? { arrivals } : {}),
  })
  if (proposal.out?.build?.kind === "outsider") {
    void sync
      .sendPotPaid(proposal.out, params)
      .catch((e) => console.warn("[pots] the payee was not told how to claim", e))
  }
  return result
}

/** The arrivals this wallet's last pass parked and the pot has not credited: what a run may count. */
function parkedArrivals(sync: Awaited<ReturnType<typeof savingsSync>>, pot: string): PotArrival[] {
  return sync
    .potPendingArrivals(pot)
    .filter((a) => a.parked)
    .map(({ memberIndex, leafIndex, amount }) => ({ memberIndex, leafIndex, amount }))
}

/** A pot that saves burns through the Sky deployment, and pushes to each member's ticket. */
async function savingsOptions(deps: SplitLinkDeps, params: PaylinkParams, pot: string) {
  const sync = await savingsSync()
  const [outflow, tickets] = await Promise.all([
    sync.potOutflow(deps.wallet),
    sync.potTicketSource(pot, params.members?.length ?? 0),
  ])
  return { outflow, tickets }
}

/** The pot activity this device writes: runs it sent, and what pots that save paid it. */
export function potActivityStore(): PotActivityStore {
  return PotActivityStore.get(webStorage)
}

/** Remembers what this device's runs paid out as, so the members' receives can say so. */
export async function notePotRuns(
  fragment: string,
  params: PaylinkParams,
  txHashes: string[],
  reason: PotPayoutReason | undefined,
): Promise<void> {
  if (!reason || txHashes.length === 0) return
  try {
    const potAddress = (await paylinkEscrowAddress(fragment, params)).toString()
    const potName = sanitizePotName(params.name)
    for (const txHash of txHashes) {
      await potActivityStore().add({
        kind: "run",
        id: potRunId(txHash),
        at: Date.now(),
        txHash,
        reason,
        potAddress,
        fragment,
        ...(potName && { potName }),
      })
    }
  } catch (e) {
    console.warn("[pots] run not recorded", e)
  }
}

const sending = new Map<string, Promise<string[]>>()

/**
 * Pay out what the pot owes its members, from a member's tap: payouts left after it ended, or past
 * the refund date every member's own money. A pot that saves credits its parked arrivals first. No
 * tx it sends is signed by the account, so it raises no passkey. One run per pot at a time.
 */
export function sendPotPayouts(
  deps: SplitLinkDeps,
  fragment: string,
  options: { afterRefundDate?: boolean; reason?: PotPayoutReason } = {},
): Promise<string[]> {
  const running = sending.get(fragment)
  if (running) return running
  const run = (async () => {
    const params = decodeSplitFragment(fragment)
    const svc = service(deps)
    let saving = {}
    if (svc.splitSaves(params)) {
      const pot = (await paylinkEscrowAddress(fragment, params)).toString()
      const arrivals = parkedArrivals(await savingsSync(), pot)
      saving = {
        ...(await savingsOptions(deps, params, pot)),
        ...(arrivals.length && { arrivals }),
      }
    }
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const hashes = await svc.pushSplitCredits(params, {
      sponsor,
      afterRefundDate: options.afterRefundDate,
      operationId: nextOperationId("send"),
      ...saving,
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    await notePotRuns(fragment, params, hashes, options.reason)
    return hashes
  })().finally(() => sending.delete(fragment))
  sending.set(fragment, run)
  return run
}

/**
 * "Refund everyone" past the refund date, from one tap. Every slot is pushed to its member with no
 * passkey. A DAI pot's deposits by address sit in no slot, so they need a signed refund: this wallet
 * signs one with its pot key, runs it when that signature alone approves it (one passkey, pushes
 * included), and otherwise sends it to the others after the pushes.
 */
export async function refundEveryone(
  deps: SplitLinkDeps,
  fragment: string,
  byAddress: bigint[],
): Promise<void> {
  const params = decodeSplitFragment(fragment)
  const extras = params.members!.map((_, i) => byAddress[i] ?? 0n)
  if (service(deps).splitSaves(params) || extras.every((v) => v === 0n)) {
    await sendPotPayouts(deps, fragment, { afterRefundDate: true, reason: "refund" })
    return
  }
  const refund = async () => {
    const { status } = await splitLinkStatus(deps, fragment)
    return newPotProposal("refund", params.members!.length, {
      shares: extras,
      slotsTotal: status.potTotal,
      approvedActions: status.approvedActions,
    })
  }
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  const alone =
    params.potMode === "creator-only" ? meIdx === 0 : (params.potThreshold ?? Infinity) <= 1
  if (alone) {
    const proposal = await refund()
    const { signed } = await signPotProposals(deps, fragment, [proposal])
    await runPotProposal(
      deps,
      fragment,
      proposal,
      signed.map((r) => ({ memberIndex: r.memberIndex, signature: r.signature })),
    )
    return
  }
  await sendPotPayouts(deps, fragment, { afterRefundDate: true, reason: "refund" })
  await signPotProposals(deps, fragment, [await refund()])
}

/**
 * What the pot raised toward its goal, in DAI: every contribution, and every add no slot holds yet.
 * Spending never lowers it. Undefined for a pot that saves without a share price. A DAI pot raised at
 * least what it holds.
 */
export function potRaised(
  status: Pick<SplitLinkStatus, "contributions" | "held">,
  opts: { saves: boolean; sharePrice?: bigint; uncounted?: bigint },
): bigint | undefined {
  const added = status.contributions.reduce((a, c) => a + c.amount, 0n) + (opts.uncounted ?? 0n)
  if (opts.saves)
    return opts.sharePrice === undefined ? undefined : savingsValue(added, opts.sharePrice)
  return added > status.held ? added : status.held
}

/**
 * Whether the pot owes payouts a tap would send now: payouts left after it ended, or, past the
 * refund date, the members' own money. With a goal, only when what was raised fell short of it; an
 * unknown `raised` never refunds. `uncounted` is each member's money no slot holds yet.
 */
export function potHasCreditsToPush(
  status: SplitLinkStatus,
  nowSec: bigint,
  goal?: { goal: bigint; raised: bigint | undefined },
  uncounted: bigint[] = [],
): boolean {
  if (status.ended) return status.pendingPayouts.length > 0 || uncounted.some((v) => v > 0n)
  if (status.expiresAt === 0n || nowSec <= status.expiresAt) return false
  if (goal && (goal.raised === undefined || goal.raised >= goal.goal)) return false
  return status.slots.some((s) => s > 0n) || uncounted.some((v) => v > 0n)
}

/** {@link potHasCreditsToPush}'s goal check for a pot, or undefined when it has no goal. */
export function potGoalCheck(
  params: Pick<PaylinkParams, "potGoal">,
  status: Pick<SplitLinkStatus, "contributions" | "held">,
  opts: { saves: boolean; sharePrice?: bigint; uncounted?: bigint },
): { goal: bigint; raised: bigint | undefined } | undefined {
  return params.potGoal === undefined
    ? undefined
    : { goal: params.potGoal, raised: potRaised(status, opts) }
}

/** The signatures this device knows for one pot. */
export async function knownSplitSignatures(
  fragment: string,
): Promise<{ potAddress: string; rows: PotSignatureRow[] }> {
  const params = decodeSplitFragment(fragment)
  const potAddress = (await paylinkEscrowAddress(fragment, params)).toString()
  const rows = await PotSignatureStore.get(webStorage).list(potAddress)
  return { potAddress, rows }
}

/** Which of `hashes` have run, or were superseded or cancelled. */
export async function executedPotProposals(
  deps: SplitLinkDeps,
  fragment: string,
  hashes: string[],
): Promise<Set<string>> {
  if (hashes.length === 0) return new Set()
  const flags = await service(deps).executedPotProposals(decodeSplitFragment(fragment), hashes)
  return new Set(hashes.filter((_, i) => flags[i]).map((h) => h.toLowerCase()))
}

/** Full on-chain view of the pot. */
export async function splitLinkStatus(
  deps: SplitLinkDeps,
  fragment: string,
): Promise<{ params: PaylinkParams; status: SplitLinkStatus }> {
  const params = decodeSplitFragment(fragment)
  const status = await service(deps).getSplitLinkStatus(params)
  return { params, status }
}

// ── Join attestations ────────────────────────────────────────────────────────
// A pot opens once every member has attested, with its pot key, that it holds this pot at this
// address. A receiver that had not opened the pot yet drops an attestation, so each wallet sends
// its own again to any member whose attestation arrived after the last send to them.

export function potJoinStore(): PotJoinStore {
  return PotJoinStore.get(webStorage)
}

const joinSentKey = (potAddress: string) => `webwallet.pot.joinSent.${potAddress.toLowerCase()}`

function readJoinSent(potAddress: string): Record<number, number> {
  try {
    return JSON.parse(walletStorage.getItem(joinSentKey(potAddress)) ?? "{}") as Record<
      number,
      number
    >
  } catch {
    return {}
  }
}

/** The slots that have attested, as this device knows it; in a pot that saves, with a payout ticket. */
export async function potJoinedSlots(fragment: string): Promise<number[]> {
  const params = decodeSplitFragment(fragment)
  const potAddress = (await paylinkEscrowAddress(fragment, params)).toString()
  const saves = !!params.potArrivalPortal && !params.potArrivalPortal.isZero()
  const rows = (await potJoinStore().list(potAddress)).filter((r) => !saves || r.payoutTicket)
  return [...new Set(rows.map((r) => r.memberIndex))].sort((a, b) => a - b)
}

/** Attest this wallet's slot and send it to every member who may not have it yet. */
export async function syncPotJoin(deps: SplitLinkDeps, fragment: string): Promise<void> {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  if (meIdx < 0 || !(await ownPotKeyMatches(params, meIdx))) return
  const potAddress = await paylinkEscrowAddress(fragment, params)
  const store = potJoinStore()
  const rows = await store.list(potAddress.toString())
  let mine = rows.find((r) => r.memberIndex === meIdx)
  if (!mine) {
    const { ownSwapRecoverer } = await import("../withdraw/withdrawGateway")
    const { account } = await ownSwapRecoverer(await getOxideTuple(getConfig()))
    const l1Account = EthAddress.fromString(account)
    const member = deps.account.getAddress()
    // A pot that saves opens once every slot has said where its money goes.
    let payoutTicket: PayoutTicketWire | undefined
    if (service(deps).splitSaves(params)) {
      const sync = await savingsSync()
      const version = await sync.potVersionGate(params)
      if (version) throw new Error(version)
      payoutTicket = payoutTicketToWire(await sync.signOwnPayoutTicket(deps, potAddress, meIdx))
    }
    const signature = await signPotJoin({
      masterSecret: await requireMasterSecret(),
      potAddress,
      ...(await chainBinding(deps.wallet)),
      memberIndex: meIdx,
      member,
      l1Account,
    })
    mine = {
      memberIndex: meIdx,
      member: member.toString(),
      l1Account: l1Account.toString(),
      signature,
      ...(payoutTicket && { payoutTicket }),
      mine: true,
      receivedAt: Date.now(),
    }
    await store.addIfAbsent(potAddress.toString(), mine)
  }

  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  if (!senderTag || !networkId) return
  const sent = readJoinSent(potAddress.toString())
  const tags = await rosterTags(params)
  // The newest ticket rides the join, so a member opening the pot late still gets a live one.
  const [newest] = mine.payoutTicket
    ? await PotTicketStore.get(webStorage).list(
        potAddress.toString(),
        Math.floor(Date.now() / 1000),
        meIdx,
      )
    : []
  const payoutTicket = newest?.ticket ?? mine.payoutTicket
  const due: { i: number; tag: string }[] = []
  for (let i = 0; i < params.members!.length; i++) {
    if (i === meIdx) continue
    const theirs = rows.find((r) => r.memberIndex === i)
    const last = sent[i]
    if (last !== undefined && (!theirs || theirs.receivedAt <= last)) continue
    const tag = tags[i]
    if (tag) due.push({ i, tag })
  }
  if (due.length === 0) return
  let content
  try {
    content = buildPotJoin({
      potAddress: potAddress.toString(),
      networkId,
      memberIndex: meIdx,
      member: mine.member,
      l1Account: mine.l1Account,
      senderTag,
      signature: mine.signature,
      ...(payoutTicket && { payoutTicket }),
    })
  } catch {
    return
  }
  // A join the outbox holds counts as sent: it goes out once the member can be reached.
  await sendOrQueue(
    mine.signature,
    due.map((d) => d.tag),
    content,
  )
  const now = Date.now()
  for (const d of due) sent[d.i] = now
  walletStorage.setItem(joinSentKey(potAddress.toString()), JSON.stringify(sent))
}
