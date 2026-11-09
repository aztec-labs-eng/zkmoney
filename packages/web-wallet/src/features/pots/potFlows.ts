/**
 * A pot's transactions, one operation each: open and join when it is made, then add, propose,
 * approve, pay, close and refund. The pot's record is saved before its first send, since it holds
 * the only copy of the pot's secret here.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  resolveAssetConstants,
  trackSubmission,
  TxInFlightError,
  WalletError,
  type OperationKind,
  type PotInvite,
  type PotRecord,
} from "@obsidion/front-core"
import {
  linkChainInfo,
  nextOperationId,
  potLinkInvitee,
  type ClaimSponsorContext,
  type Pot,
  type PotSendOptions,
  type PotService,
} from "@obsidion/sdk"
import { formatUnits } from "viem"
import { fmt } from "../../lib/fmt"
import { accountKitOf, type AccountKit, type Session } from "../../session/session"
import { runOperation, type OperationFlow } from "../operations/operations"
import { claimSponsorContext, noteSubscribed } from "../registration/claimSponsorship"
import { RAIL_REGISTERED } from "../registration/rails"
import copy from "./potFlows.copy"

/** What the new-pot form asks for. Amounts in base units. */
export interface NewPot {
  name: string
  members: number
  threshold: number
  minimum: bigint
  /** The creator's own buy-in. */
  amount: bigint
  /** Unix seconds. */
  expiresAt: bigint
}

type Send = (args: {
  pots: PotService
  pot: Pot
  sponsor: ClaimSponsorContext
  opts: PotSendOptions
}) => Promise<string>

type Transfer = Exclude<OperationKind, { kind?: undefined }>

function chainOf(session: Session) {
  if (!session.potChain || !session.pots) throw new WalletError("wallet.notReady", "no account")
  return { chain: session.potChain, records: session.pots }
}

/**
 * The row a transaction that moves this account's funds shows. The operation holds its hash, so
 * the scanned transfer files no row of its own.
 */
async function row(
  session: Session,
  kit: AccountKit,
  record: Pick<PotRecord, "address" | "name">,
  amount: bigint,
  direction: "in" | "out",
): Promise<Transfer> {
  const token = await kit.tokenService.fetchTokenInformation()
  const asset = resolveAssetConstants(session.network).DAI
  const common = {
    networkId: kit.wallet.networkId.toLowerCase(),
    token: {
      address: token.address,
      name: token.name,
      symbol: token.symbol,
      decimals: token.decimals,
      logo: asset.logo,
      price: asset.price,
      amount: Number(formatUnits(amount, token.decimals)),
    },
    amountAtomic: amount.toString(),
    memo: record.name,
  }
  return direction === "out"
    ? { kind: "send", payload: { ...common, to: record.address } }
    : { kind: "pot-payout", payload: { ...common, from: record.address } }
}

/**
 * One pot transaction as an operation, refreshing the pot's read once it lands. `moves`: the funds
 * it moves for this account, its row in Activity.
 */
async function send(
  session: Session,
  record: Pick<PotRecord, "secret" | "classId" | "address" | "name">,
  flow: Extract<OperationFlow, "pot" | "pot-add">,
  summary: string,
  run: Send,
  moves?: { amount: bigint; direction: "in" | "out" },
): Promise<string> {
  const { chain } = chainOf(session)
  const operationId = nextOperationId("pot")
  const txHash = await runOperation(
    session,
    { operationId, flow, summary },
    async (op) => {
      const kit = await accountKitOf(session)
      const [{ pots, pot }, sponsor] = await Promise.all([
        chain.open(record.secret, record.classId),
        claimSponsorContext({ ...kit, session }, RAIL_REGISTERED),
      ])
      if (moves) await op.transfer(await row(session, kit, record, moves.amount, moves.direction))
      const submission = trackSubmission(session.page.prover.progress, operationId)
      try {
        const hash = await run({ pots, pot, sponsor, opts: { operationId, onTxHash: op.sent } })
        if (sponsor.subscribe) {
          noteSubscribed({ session, account: kit.account }, sponsor.fpcAddress, sponsor.railId)
        }
        session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
        return hash
      } catch (err) {
        // Failed only if the send never reached the node; past it, the chain settles it.
        const inFlight = await submission.survived(kit.wallet.node)
        if (inFlight) throw new TxInFlightError(inFlight, err)
        throw err
      } finally {
        submission.stop()
      }
    },
    (hash) => hash,
  )
  chain.state(record.secret, record.classId).refresh()
  return txHash
}

/**
 * Makes a pot: saves it, opens it and joins it with the creator's own invite. The creator joins
 * like everyone else, so a failed join leaves an open pot the creator can still join.
 */
export async function createPot(
  session: Session,
  draft: NewPot,
  /** The pot is saved: its screen can show it while it opens. */
  saved?: (record: PotRecord) => void,
): Promise<PotRecord> {
  const { chain, records } = chainOf(session)
  const kit = await accountKitOf(session)
  const secret = Fr.random()
  const invites = Array.from({ length: draft.members }, () => Fr.random())
  const [{ pot }, { chainId, rollupVersion }] = await Promise.all([
    chain.open(secret.toString()),
    linkChainInfo(kit.wallet),
  ])
  const record: PotRecord = {
    address: pot.instance.address.toString().toLowerCase(),
    secret: secret.toString(),
    classId: pot.instance.currentContractClassId.toString(),
    chainId,
    rollupVersion,
    name: draft.name,
    invite: invites[0]!.toString(),
    invites: invites.slice(1).map(String),
    addedAt: session.page.now(),
  }
  await records.apply(record.address, { type: "added", record })
  saved?.(record)
  const token = kit.tokenService.tokenAddress
  const { maxNoteAmount } = await session.page.chain.tokenImmutablesOf(token.toString()).read()
  const config = {
    token,
    transferCap: maxNoteAmount,
    minContribution: draft.minimum,
    threshold: draft.threshold,
    maxMembers: draft.members,
    expiresAt: draft.expiresAt,
  }
  const invitees = await Promise.all(invites.map(potLinkInvitee))
  await send(session, record, "pot", fmt(copy.open, { name: draft.name }), (a) =>
    a.pots.open(a.pot, config, invitees, a.sponsor, a.opts),
  )
  await joinPot(session, record, draft.amount)
  return record
}

/** Saves the pot an invite link opens. A pot saved before keeps its own invite. */
export async function saveInvite(session: Session, invite: PotInvite): Promise<PotRecord> {
  const { chain, records } = chainOf(session)
  const { pot } = await chain.open(invite.potSecret.toString(), invite.classId.toString())
  const record: PotRecord = {
    address: pot.instance.address.toString().toLowerCase(),
    secret: invite.potSecret.toString(),
    classId: invite.classId.toString(),
    chainId: invite.chainId,
    rollupVersion: invite.rollupVersion,
    name: invite.name,
    invite: invite.inviteSecret.toString(),
    addedAt: session.page.now(),
  }
  return (await records.apply(record.address, { type: "added", record })) ?? record
}

/** Claims the record's invite with `amount`, the account's tag on it. */
export function joinPot(session: Session, record: PotRecord, amount: bigint) {
  const tag = session.identity.get().value?.handle
  return send(
    session,
    record,
    "pot-add",
    fmt(copy.join, { name: record.name }),
    (a) => a.pots.join(a.pot, Fr.fromHexString(record.invite), amount, tag, a.sponsor, a.opts),
    { amount, direction: "out" },
  )
}

export function addToPot(session: Session, record: PotRecord, amount: bigint, label: string) {
  const tag = session.identity.get().value?.handle
  const summary = fmt(copy.add, { amount: label, name: record.name })
  return send(
    session,
    record,
    "pot-add",
    summary,
    (a) => a.pots.contribute(a.pot, amount, tag, a.sponsor, a.opts),
    { amount, direction: "out" },
  )
}

export function proposePayment(
  session: Session,
  record: PotRecord,
  payment: { recipient: AztecAddress; amount: bigint; validUntil: bigint },
  summary: string,
) {
  const proposal = { ...payment, salt: Fr.random() }
  return send(session, record, "pot", summary, (a) =>
    a.pots.propose(a.pot, proposal, a.sponsor, a.opts),
  )
}

export function approvePayment(session: Session, record: PotRecord, hash: Fr, summary: string) {
  return send(session, record, "pot", summary, (a) =>
    a.pots.approve(a.pot, hash, a.sponsor, a.opts),
  )
}

/** Runs an approved payment; one that pays this account shows its funds coming in. */
export function payOut(
  session: Session,
  record: PotRecord,
  proposal: Parameters<PotService["execute"]>[1] & { approvers: AztecAddress[] },
  summary: string,
  toMe: boolean,
) {
  return send(
    session,
    record,
    "pot",
    summary,
    (a) => a.pots.execute(a.pot, proposal, proposal.approvers, a.sponsor, a.opts),
    toMe ? { amount: proposal.amount, direction: "in" } : undefined,
  )
}

/** Closes the pot down once it expired, then refunds this account its part, `refund`. */
export async function closeAndRefund(
  session: Session,
  record: PotRecord,
  closed: boolean,
  refund: bigint,
) {
  if (!closed) {
    await send(session, record, "pot", fmt(copy.close, { name: record.name }), (a) =>
      a.pots.closeDown(a.pot, a.sponsor, a.opts),
    )
  }
  const { account } = await accountKitOf(session)
  return send(
    session,
    record,
    "pot",
    fmt(copy.refund, { name: record.name }),
    (a) => a.pots.refund(a.pot, account.getAddress(), a.sponsor, a.opts),
    { amount: refund, direction: "in" },
  )
}
