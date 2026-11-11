/**
 * A pot's transactions, one operation each: open, join, add, propose, approve, pay, close and
 * refund. The last approval a payment lacks also pays it. The pot's record is saved before its first send, since it holds the only copy of the
 * pot's secret here.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  bestEffort,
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
import { fmt } from "../../lib/fmt"
import { accountKitOf, type AccountKit, type Session } from "../../session/session"
import { runOperation, type OperationFlow } from "../operations/operations"
import { claimSponsorContext, sendSponsored } from "../registration/claimSponsorship"
import { RAIL_REGISTERED } from "../registration/rails"
import { rowToken } from "../token/rowToken"
import copy from "./potFlows.copy"

/** The terms the new-pot form sets. Amounts in base units. */
export interface NewPot {
  name: string
  members: number
  threshold: number
  minimum: bigint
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
  const common = {
    networkId: kit.wallet.networkId.toLowerCase(),
    token: rowToken(session.network, token, amount),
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
      return sendSponsored({ ...kit, session }, sponsor, operationId, () =>
        run({ pots, pot, sponsor, opts: { operationId, onTxHash: op.sent } }),
      )
    },
    (hash) => hash,
  )
  chain.state(record.secret, record.classId).refresh()
  return txHash
}

/**
 * Makes a pot of the class the profile pins: saves it, then opens it. The creator then joins with
 * the record's `invite` like everyone else. A pot whose open surely failed leaves the list.
 */
export async function createPot(session: Session, draft: NewPot): Promise<PotRecord> {
  const { chain, records } = chainOf(session)
  const pinned = session.page.config.potClassId
  if (!pinned) throw new WalletError("invariant", "no pot class pinned")
  const classId = Fr.fromHexString(pinned).toString()
  const kit = await accountKitOf(session)
  const secret = Fr.random()
  const invites = Array.from({ length: draft.members }, () => Fr.random())
  const token = kit.tokenService.tokenAddress
  const [{ pot }, { chainId, rollupVersion }, { maxNoteAmount }, invitees] = await Promise.all([
    chain.open(secret.toString(), classId),
    linkChainInfo(kit.wallet),
    session.page.chain.tokenImmutablesOf(token.toString()).read(),
    Promise.all(invites.map(potLinkInvitee)),
  ])
  const record: PotRecord = {
    address: pot.instance.address.toString().toLowerCase(),
    secret: secret.toString(),
    classId,
    chainId,
    rollupVersion,
    name: draft.name,
    invite: invites[0]!.toString(),
    invites: invites.slice(1).map(String),
    addedAt: session.page.now(),
  }
  const config = {
    token,
    transferCap: maxNoteAmount,
    minContribution: draft.minimum,
    threshold: draft.threshold,
    maxMembers: draft.members,
    expiresAt: draft.expiresAt,
  }
  await records.apply(record.address, { type: "added", record })
  try {
    await send(session, record, "pot", fmt(copy.open, { name: draft.name }), (a) =>
      a.pots.open(a.pot, config, invitees, a.sponsor, a.opts),
    )
  } catch (err) {
    // No one else holds its secret yet, and it holds no funds.
    if (!(err instanceof TxInFlightError)) {
      await bestEffort(
        "unknown",
        records.apply(record.address, { type: "hidden", at: session.page.now() }),
      )
    }
    throw err
  }
  return record
}

/**
 * Saves the pot an invite link opens. A pot saved before keeps its keys, and takes the link's
 * invite while this account has not `joined`.
 */
export async function saveInvite(
  session: Session,
  invite: PotInvite,
  joined: boolean,
): Promise<PotRecord> {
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
  const saved = (await records.apply(record.address, { type: "added", record })) ?? record
  if (joined) return saved
  return (await records.apply(record.address, { type: "invited", invite: record.invite })) ?? saved
}

/** Claims the record's invite with `amount`, the account's tag on it. */
export async function joinPot(session: Session, record: PotRecord, amount: bigint) {
  const { chain } = chainOf(session)
  const [state, invitee] = await Promise.all([
    chain.state(record.secret, record.classId).read(),
    potLinkInvitee(Fr.fromHexString(record.invite)),
  ])
  if (state.members.some((m) => m.invitee.equals(invitee))) {
    throw new WalletError("pot.inviteTaken", record.address)
  }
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
  payment: { recipient: AztecAddress; amount: bigint; validUntil: bigint; label: string },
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

type Approved = Parameters<PotService["execute"]>[1] & { approvers: AztecAddress[] }

/** Runs an approved payment; one that pays this account shows its funds coming in. */
export function payOut(
  session: Session,
  record: PotRecord,
  proposal: Approved,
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

/** Gives a payment the last approval it lacks and runs it, in one transaction. */
export function approveAndPayOut(
  session: Session,
  record: PotRecord,
  proposal: Approved,
  summary: string,
  toMe: boolean,
) {
  return send(
    session,
    record,
    "pot",
    summary,
    (a) => a.pots.approveAndExecute(a.pot, proposal, proposal.approvers, a.sponsor, a.opts),
    toMe ? { amount: proposal.amount, direction: "in" } : undefined,
  )
}

/**
 * Refunds this account its part, `refund`, of an expired pot, closing it down first unless a fresh
 * read shows another member did.
 */
export async function closeAndRefund(session: Session, record: PotRecord, refund: bigint) {
  const { chain } = chainOf(session)
  const read = chain.state(record.secret, record.classId)
  read.refresh()
  if (!(await read.read()).refunds) {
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
