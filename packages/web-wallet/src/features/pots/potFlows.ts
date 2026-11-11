/**
 * A pot's transactions, one operation each: open with its creator's join, join, add, propose,
 * approve, pay, and refund with the close it may need. The last approval a payment lacks also pays
 * it. Each shows on the pot once nothing more is asked of the user, until its operation ends. The
 * pot's record is saved before its first send, since it holds the only copy of the pot's secret
 * here.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  bestEffort,
  TxInFlightError,
  WalletError,
  type OperationKind,
  type PotAction,
  type PotInvite,
  type PotRecord,
} from "@obsidion/front-core"
import {
  linkChainInfo,
  nextOperationId,
  potLinkInvitee,
  potProposalArgs,
  potProposalHash,
  type ClaimSponsorContext,
  type Pot,
  type PotProposalState,
  type PotService,
  type PotSignedSendOptions,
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
  opts: PotSignedSendOptions
}) => Promise<string>

/** What a send does to the pot. */
interface Change {
  actions: PotAction[]
  /** The account signs the send, so it shows once signed; any other shows at once. */
  signed: boolean
  /** Runs as the send shows. */
  shown?: () => void
}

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
 * One pot transaction as an operation, its `change` on the pot's screen until the operation ends.
 * `moves`: the funds it moves for this account, its row in Activity.
 */
async function send(
  session: Session,
  record: Pick<PotRecord, "secret" | "classId" | "address" | "name">,
  flow: Extract<OperationFlow, "pot" | "pot-add">,
  summary: string,
  change: Change,
  run: Send,
  moves?: { amount: bigint; direction: "in" | "out" },
): Promise<string> {
  const { chain, records } = chainOf(session)
  const operationId = nextOperationId("pot")
  const read = chain.state(record.secret, record.classId)
  const show = () => {
    records.show({ operationId, pot: record.address.toLowerCase(), actions: change.actions })
    change.shown?.()
  }
  if (!change.signed) show()
  let inFlight = false
  try {
    return await runOperation(
      session,
      { operationId, flow, summary },
      async (op) => {
        const kit = await accountKitOf(session)
        const [{ pots, pot }, sponsor] = await Promise.all([
          chain.open(record.secret, record.classId),
          claimSponsorContext({ ...kit, session }, RAIL_REGISTERED),
        ])
        if (moves) await op.transfer(await row(session, kit, record, moves.amount, moves.direction))
        const opts = { operationId, onTxHash: op.sent, ...(change.signed && { onSigned: show }) }
        const txHash = await sendSponsored({ ...kit, session }, sponsor, operationId, () =>
          run({ pots, pot, sponsor, opts }),
        )
        // The operation ends on a read that holds the transaction: the pot never shows without it.
        read.refresh()
        await bestEffort("unknown", read.read())
        return txHash
      },
      (hash) => hash,
    )
  } catch (err) {
    inFlight = err instanceof TxInFlightError
    throw err
  } finally {
    // A send that may still land shows until the chain ends its operation.
    if (!inFlight) records.drop(operationId)
  }
}

/**
 * Makes a pot of the class the profile pins and seats its creator with `buyIn`, in one
 * transaction: saves the pot, then opens it. `shown` runs as the pot shows. A pot whose open
 * surely failed leaves the list.
 */
export async function createPot(
  session: Session,
  draft: NewPot,
  buyIn: bigint,
  shown: (record: PotRecord) => void,
): Promise<void> {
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
  const tag = session.identity.get().value?.handle
  const creator = {
    invitee: invitees[0]!,
    account: kit.account.getAddress(),
    shares: buyIn,
    ...(tag ? { tag } : {}),
  }
  const actions: PotAction[] = [
    { type: "open", config, invitees, at: BigInt(Math.floor(session.page.now() / 1000)) },
    { type: "join", member: creator },
  ]
  await records.apply(record.address, { type: "added", record })
  try {
    await send(
      session,
      record,
      "pot-add",
      fmt(copy.open, { name: draft.name }),
      { actions, signed: true, shown: () => shown(record) },
      (a) =>
        a.pots.openAndJoin(a.pot, config, invitees, invites[0]!, buyIn, tag, a.sponsor, a.opts),
      { amount: buyIn, direction: "out" },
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
  const [state, invitee, { account }] = await Promise.all([
    chain.state(record.secret, record.classId).read(),
    potLinkInvitee(Fr.fromHexString(record.invite)),
    accountKitOf(session),
  ])
  if (state.members.some((m) => m.invitee.equals(invitee))) {
    throw new WalletError("pot.inviteTaken", record.address)
  }
  const tag = session.identity.get().value?.handle
  const member = {
    invitee,
    account: account.getAddress(),
    shares: amount,
    ...(tag ? { tag } : {}),
  }
  return send(
    session,
    record,
    "pot-add",
    fmt(copy.join, { name: record.name }),
    { actions: [{ type: "join", member }], signed: true },
    (a) => a.pots.join(a.pot, Fr.fromHexString(record.invite), amount, tag, a.sponsor, a.opts),
    { amount, direction: "out" },
  )
}

/**
 * Adds `amount`, shown as `label`, to the shares this account `held`. `shown` runs as the add
 * shows.
 */
export async function addToPot(
  session: Session,
  record: PotRecord,
  add: { amount: bigint; label: string; held: bigint },
  shown: () => void,
) {
  const { account } = await accountKitOf(session)
  const tag = session.identity.get().value?.handle
  const { amount, held } = add
  return send(
    session,
    record,
    "pot-add",
    fmt(copy.add, { amount: add.label, name: record.name }),
    {
      actions: [{ type: "add", account: account.getAddress(), amount, from: held }],
      signed: true,
      shown,
    },
    (a) => a.pots.contribute(a.pot, amount, tag, a.sponsor, a.opts),
    { amount, direction: "out" },
  )
}

/** Proposes `payment`, which counts as this account's approval. `shown` runs as it shows. */
export async function proposePayment(
  session: Session,
  record: PotRecord,
  payment: { recipient: AztecAddress; amount: bigint; validUntil: bigint; label: string },
  summary: string,
  shown: () => void,
) {
  const { account } = await accountKitOf(session)
  const proposal = { ...payment, salt: Fr.random() }
  const hash = await potProposalHash(potProposalArgs(proposal))
  const proposed = { ...proposal, hash, proposer: account.getAddress() }
  return send(
    session,
    record,
    "pot",
    summary,
    { actions: [{ type: "propose", proposal: proposed }], signed: true, shown },
    (a) => a.pots.propose(a.pot, proposal, a.sponsor, a.opts),
  )
}

export async function approvePayment(
  session: Session,
  record: PotRecord,
  hash: Fr,
  summary: string,
) {
  const { account } = await accountKitOf(session)
  return send(
    session,
    record,
    "pot",
    summary,
    { actions: [{ type: "approve", hash, account: account.getAddress() }], signed: true },
    (a) => a.pots.approve(a.pot, hash, a.sponsor, a.opts),
  )
}

/** Runs an approved payment; one that pays this account shows its funds coming in. */
export function payOut(
  session: Session,
  record: PotRecord,
  proposal: PotProposalState,
  summary: string,
  toMe: boolean,
) {
  return send(
    session,
    record,
    "pot",
    summary,
    { actions: [{ type: "pay", hash: proposal.hash }], signed: false },
    (a) => a.pots.execute(a.pot, proposal, proposal.approvers, a.sponsor, a.opts),
    toMe ? { amount: proposal.amount, direction: "in" } : undefined,
  )
}

/** Gives a payment the last approval it lacks and runs it, in one transaction. */
export async function approveAndPayOut(
  session: Session,
  record: PotRecord,
  proposal: PotProposalState,
  summary: string,
  toMe: boolean,
) {
  const { account } = await accountKitOf(session)
  const { hash } = proposal
  return send(
    session,
    record,
    "pot",
    summary,
    {
      actions: [
        { type: "approve", hash, account: account.getAddress() },
        { type: "pay", hash },
      ],
      signed: true,
    },
    (a) => a.pots.approveAndExecute(a.pot, proposal, proposal.approvers, a.sponsor, a.opts),
    toMe ? { amount: proposal.amount, direction: "in" } : undefined,
  )
}

/**
 * Refunds this account its part, `refund`, of an expired pot, closing it down in the same
 * transaction unless a fresh read shows another member did.
 */
export async function closeAndRefund(session: Session, record: PotRecord, refund: bigint) {
  const { chain } = chainOf(session)
  const read = chain.state(record.secret, record.classId)
  read.refresh()
  const [state, { account }] = await Promise.all([read.read(), accountKitOf(session)])
  const me = account.getAddress()
  const closed = state.refunds !== undefined
  const refunded: PotAction = { type: "refund", account: me }
  return send(
    session,
    record,
    "pot",
    fmt(copy.refund, { name: record.name }),
    { actions: closed ? [refunded] : [{ type: "close" }, refunded], signed: false },
    (a) =>
      closed
        ? a.pots.refund(a.pot, me, a.sponsor, a.opts)
        : a.pots.closeDownAndRefund(a.pot, me, a.sponsor, a.opts),
    { amount: refund, direction: "in" },
  )
}
