/**
 * The background side of a pot that saves: finding and parking arrivals, the L1 deposit addresses and
 * their rebroadcast, the payout tickets that let anyone push a member's slot to them, claiming what
 * those pushes land, and a driver that runs one pass per pot at a time. None of it signs a pot tx:
 * credits and pushes go out only inside a tapped run. Fronts compose these with the sdk's
 * `PaylinkService` calls.
 */
import { AztecAddress, type EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  POT_ESCROW_TIP_LADDER,
  payoutTicketToWire,
  potEscrowNonce,
  potOutEscrow,
  potOutLeg,
  potOutRecoverySalt,
  potOutSalt,
  signPayoutTicket,
  skyEscrowArgsFromWire,
  skyEscrowArgsToWire,
  skyEscrowRun,
  type PayoutTicket,
  type PotArrival,
  type PotOutDestination,
  type PotOutLeg,
  type TokenService,
} from "@obsidion/sdk"
import { SkyRoute, type SkyEscrowArgs } from "@oxide/experiments/sky/sky_savings.js"
import type { BroadcastL1Operation } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { deriveSkyEscrowSalts } from "../../../oxide/oxideAccountKeys"
import {
  claimDepositsUnder,
  scanPortalDeposits,
  type PortalDeposit,
} from "../../../oxide/savingsMoves"
import { SHARE, savingsValue } from "../savings/savingsMath"

type ScanClient = Pick<PublicClient, "getContractEvents" | "getBlockNumber" | "getBlock">

// ── Arrivals ─────────────────────────────────────────────────────────────────

/** An arrival and the L1 tx that deposited it. */
export type ScannedPotArrival = PotArrival & { txHash?: Hex; blockNumber?: bigint }

/** Every arrival under the pot's member commitments (roster order), from `fromBlock`. */
export async function scanPotArrivals(
  client: ScanClient,
  args: { portal: Address; commitments: (Fr | Hex)[]; fromBlock: bigint },
): Promise<{ arrivals: ScannedPotArrival[]; scanFrom: bigint }> {
  const commitments = args.commitments.map((c) => c.toString().toLowerCase() as Hex)
  const { deposits, scanFrom } = await scanPortalDeposits(client, {
    portal: args.portal,
    commitments,
    fromBlock: args.fromBlock,
  })
  const arrivals = deposits.flatMap((deposit) => {
    const memberIndex = commitments.indexOf(deposit.recipientCommitment.toLowerCase() as Hex)
    return memberIndex < 0
      ? []
      : [
          {
            memberIndex,
            leafIndex: deposit.inboxIndex,
            amount: deposit.amount,
            ...(deposit.txHash ? { txHash: deposit.txHash } : {}),
            ...(deposit.blockNumber !== undefined ? { blockNumber: deposit.blockNumber } : {}),
          },
        ]
  })
  return { arrivals, scanFrom }
}

/** Arrivals not credited yet: `credited` is the pot's arrival nullifier read, in the same order. */
export function pendingPotArrivals(arrivals: PotArrival[], credited: boolean[]): PotArrival[] {
  return arrivals.filter((_, i) => !credited[i])
}

const arrivalKey = (a: PotArrival) => `${a.memberIndex}:${a.leafIndex}:${a.amount}`

/** The credits a proposal names that this wallet's own scan does not hold. A signer refuses any. */
export function unknownPotCredits(credits: PotArrival[], scanned: PotArrival[]): PotArrival[] {
  const seen = new Set(scanned.map(arrivalKey))
  return credits.filter((c) => !seen.has(arrivalKey(c)))
}

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

/**
 * The pot's money as a proposal check sees it, in shares: `cash` is what it holds less arrivals not
 * credited yet, and `unattributed` what no slot accounts for (a plain transfer to the pot). Read the
 * balance and the arrival scan at the same block.
 */
export function potMoney(args: { held: bigint; slots: bigint[]; pending: PotArrival[] }): {
  cash: bigint
  pending: bigint
  unattributed: bigint
} {
  const pending = sum(args.pending.map((a) => a.amount))
  const cash = args.held - pending
  const unattributed = cash - sum(args.slots)
  return { cash, pending, unattributed: unattributed > 0n ? unattributed : 0n }
}

/** DAI figures for a pot that saves, at the vault's share price. */
export function potDaiValues(
  args: { held: bigint; slots: bigint[]; pending: PotArrival[] },
  sharePrice: bigint,
): { total: bigint; slots: bigint[]; pending: bigint; cash: bigint } {
  const money = potMoney(args)
  return {
    total: savingsValue(args.held, sharePrice),
    slots: args.slots.map((s) => savingsValue(s, sharePrice)),
    pending: savingsValue(money.pending, sharePrice),
    cash: savingsValue(money.cash, sharePrice),
  }
}

export interface PotSavingsScanDeps {
  /** Arrivals under the pot's member commitments. */
  scan(): Promise<PotArrival[]>
  /** The pot's arrival nullifier read, in order. */
  credited(arrivals: PotArrival[]): Promise<boolean[]>
  /** Parks one arrival for the pot; throws while its message has not reached L2. */
  park(arrival: PotArrival): Promise<void>
}

/**
 * One read-only pass: find arrivals not credited yet and park each for the pot, so a run can move
 * it. An arrival that cannot be parked yet waits for the next pass. Sends no tx.
 */
export async function scanPotSavings(deps: PotSavingsScanDeps): Promise<{
  pending: PotArrival[]
  /** The pending arrivals parked to the pot: in its balance, not in a slot yet. */
  parked: PotArrival[]
}> {
  const arrivals = await deps.scan()
  const pending = pendingPotArrivals(arrivals, await deps.credited(arrivals))
  const parked: PotArrival[] = []
  for (const arrival of pending) {
    try {
      await deps.park(arrival)
      parked.push(arrival)
    } catch {
      // Not on L2 yet.
    }
  }
  return { pending, parked }
}

// ── L1 deposit addresses ─────────────────────────────────────────────────────

/**
 * A member's L1 deposit address for a pot that saves: a stake escrow whose run deposits sUSDS to the pot
 * under the member's arrival commitment, recovering to the member's own L1 account. `k` is the member's
 * escrow counter for the pot; `relayerTip` a ladder rung.
 */
export async function buildPotDepositEscrow(args: {
  masterSecret: Fr
  potAddress: AztecAddress
  memberIndex: number
  k: number
  arrivalCommitment: Fr | Hex
  recoveryAccount: EthAddress
  factory: Address
  relayerTip: bigint
  dai: EthAddress
}): Promise<{ escrow: Address; escrowArgs: SkyEscrowArgs; run: BroadcastL1Operation }> {
  const nonce = potEscrowNonce(args.masterSecret, args.potAddress, args.memberIndex, args.k)
  const salts = deriveSkyEscrowSalts(args.masterSecret, nonce)
  const escrowArgs: SkyEscrowArgs = {
    route: SkyRoute.Stake,
    recipientCommitment: args.arrivalCommitment.toString().toLowerCase() as Hex,
    recoveryCommitment: deriveRecoveryCommitment(
      salts.recovery,
      args.recoveryAccount,
    ).toString() as Hex,
    relayerTip: args.relayerTip,
    nonce,
  }
  const { escrow, run } = skyEscrowRun(args.factory, escrowArgs, args.dai)
  return { escrow: escrow.toString() as Address, escrowArgs, run }
}

/** A deposit address is shown again only this long after it was made: the relayer drops a waiting
 * run after 14 days. */
export const POT_DEPOSIT_ADDRESS_REUSE_MS = 12 * 24 * 3_600_000

/**
 * Whether the newest deposit address may be shown again: nothing has reached it, it is young, and
 * its tip still covers a fresh quote. Each run moves the escrow's whole balance once, so a funded
 * address gives way to the next counter.
 */
export function potDepositAddressReusable(args: {
  createdAtMs: number
  fundedAtMs?: number
  balance: bigint
  tipCovers: boolean
  nowMs: number
}): boolean {
  return (
    args.tipCovers &&
    args.fundedAtMs === undefined &&
    args.balance === 0n &&
    args.nowMs - args.createdAtMs < POT_DEPOSIT_ADDRESS_REUSE_MS
  )
}

/** How often one deposit address's run is broadcast again. */
export const POT_DEPOSIT_REBROADCAST_MS = 30 * 60_000

/**
 * Whether an escrow's run should be broadcast again: it holds more than its tip, and its last
 * broadcast is old enough that the relayer has run or dropped it. The relayer reopens the run from
 * the newer broadcast, which covers a second deposit and the 14-day drop. The broadcast is unsigned.
 */
export function potDepositNeedsRebroadcast(args: {
  balance: bigint
  relayerTip: bigint
  broadcastAtMs?: number
  nowMs: number
}): boolean {
  if (args.balance <= args.relayerTip) return false
  return (
    args.broadcastAtMs === undefined ||
    args.nowMs - args.broadcastAtMs >= POT_DEPOSIT_REBROADCAST_MS
  )
}

/** Counters with no used address in a row before a restore stops looking. */
export const POT_ESCROW_SCAN_GAP = 20

/**
 * The deposit addresses a restored wallet made for one pot: counters from 0 over every ladder rung,
 * until {@link POT_ESCROW_SCAN_GAP} counters in a row hold none that `used` (funded or deployed) finds.
 * `next` is the first counter after the last used one.
 */
export async function findPotDepositEscrows(args: {
  escrowAt: (k: number, relayerTip: bigint) => Promise<Address>
  used: (escrow: Address) => Promise<boolean>
  gap?: number
}): Promise<{ found: { k: number; relayerTip: bigint; escrow: Address }[]; next: number }> {
  const gap = args.gap ?? POT_ESCROW_SCAN_GAP
  const found: { k: number; relayerTip: bigint; escrow: Address }[] = []
  let empty = 0
  let k = 0
  for (; empty < gap; k++) {
    let any = false
    for (const relayerTip of POT_ESCROW_TIP_LADDER) {
      const escrow = await args.escrowAt(k, relayerTip)
      if (await args.used(escrow)) {
        found.push({ k, relayerTip, escrow })
        any = true
      }
    }
    empty = any ? 0 : empty + 1
  }
  const last = found.at(-1)
  return { found, next: last ? last.k + 1 : 0 }
}

// ── Payout tickets ───────────────────────────────────────────────────────────

/** How long a ticket is good for, and when a wallet signs a fresh one. */
export const POT_TICKET_TTL_SECONDS = 24n * 3600n
export const POT_TICKET_REFRESH_SECONDS = 6n * 3600n
/** A ticket refuses a push whose fees are over a tenth of it. */
const MIN_OUT_FEE_MULTIPLE = 10n

const withMargin = (quoted: bigint) => (quoted * 11n + 9n) / 10n

/** The tips a push carries: a fresh quote's plus 10%. */
export const potOutTips = (quote: { escrowTip: bigint; releaseTip: bigint }) => ({
  escrowTip: withMargin(quote.escrowTip),
  releaseTip: withMargin(quote.releaseTip),
})

/** Fresh quotes for one push, in DAI except the sUSDS portal's cut. */
export interface PotOutQuote {
  escrowTip: bigint
  releaseTip: bigint
  /** The sUSDS portal's cut on the burn, in shares. */
  withdrawalCutShares: bigint
  /** The DAI portal's cut on the escrow's deposit. */
  depositCut: bigint
  /** DAI one `SHARE` redeems for. */
  sharePrice: bigint
}

/**
 * Sign this member's destination for their slot: an unstake escrow whose run deposits DAI to their own
 * account, recovering to their own L1 account, tips a fresh quote plus 10%, good for 24 hours. Its
 * minimum is ten times one push's fees in shares, so no push pays out mostly in fees.
 */
export async function buildPotPayoutTicket(args: {
  masterSecret: Fr
  member: AztecAddress
  recoveryAccount: EthAddress
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  slot: number
  /** The member's escrow counter for this pot. */
  k: number
  factory: Address
  l1Executor: EthAddress
  dai: EthAddress
  quote: PotOutQuote
  /** Unix seconds. */
  now: bigint
}): Promise<PayoutTicket> {
  if (args.quote.sharePrice <= 0n) throw new Error("no share price")
  const nonce = potEscrowNonce(args.masterSecret, args.potAddress, args.slot, args.k)
  const salts = deriveSkyEscrowSalts(args.masterSecret, nonce)
  const { escrowTip, releaseTip } = potOutTips(args.quote)
  const destination = {
    factory: args.factory,
    escrowArgs: {
      route: SkyRoute.Unstake,
      recipientCommitment: (
        await computeRecipientCommitment(salts.recipient, args.member)
      ).toString() as Hex,
      recoveryCommitment: deriveRecoveryCommitment(
        salts.recovery,
        args.recoveryAccount,
      ).toString() as Hex,
      relayerTip: escrowTip,
      nonce,
    },
    releaseTip,
  }
  const feesDai = escrowTip + releaseTip + args.quote.depositCut
  const feeShares =
    (feesDai * SHARE + args.quote.sharePrice - 1n) / args.quote.sharePrice +
    args.quote.withdrawalCutShares
  const minOut = MIN_OUT_FEE_MULTIPLE * feeShares
  const validUntil = args.now + POT_TICKET_TTL_SECONDS
  const { userPayloadHash } = potOutEscrow(destination, args.dai)
  const signature = await signPayoutTicket({
    masterSecret: args.masterSecret,
    potAddress: args.potAddress,
    chainId: args.chainId,
    version: args.version,
    slot: args.slot,
    l1Executor: args.l1Executor,
    userPayloadHash,
    minOut,
    validUntil,
  })
  return {
    l1Executor: args.l1Executor,
    destination,
    userPayloadHash,
    minOut,
    validUntil,
    signature,
  }
}

/** Whether the tips a ticket offers still cover fresh quotes. */
export const ticketCoversQuote = (
  ticket: PayoutTicket,
  quote: Pick<PotOutQuote, "escrowTip" | "releaseTip">,
) =>
  ticket.destination.escrowArgs.relayerTip >= quote.escrowTip &&
  ticket.destination.releaseTip >= quote.releaseTip

/** A member re-signs when their newest ticket is near expiry or its tips no longer cover a quote. */
export function ticketNeedsRefresh(
  newest: PayoutTicket | undefined,
  args: { now: bigint; quote: Pick<PotOutQuote, "escrowTip" | "releaseTip"> },
): boolean {
  if (!newest) return true
  if (newest.validUntil - args.now <= POT_TICKET_REFRESH_SECONDS) return true
  return !ticketCoversQuote(newest, args.quote)
}

/** The newest unexpired ticket whose tips cover fresh quotes; pushers wait when there is none. */
export function pickPayoutTicket(
  tickets: PayoutTicket[],
  args: { now: bigint; quote: Pick<PotOutQuote, "escrowTip" | "releaseTip"> },
): PayoutTicket | undefined {
  return tickets
    .filter((t) => t.validUntil > args.now && ticketCoversQuote(t, args.quote))
    .sort((a, b) => (a.validUntil > b.validUntil ? -1 : a.validUntil < b.validUntil ? 1 : 0))[0]
}

/** What landing a payout needs from a ticket: its escrow's nonce and the member's commitment. */
export interface PotPayoutKey {
  destination: { escrowArgs: Pick<SkyEscrowArgs, "recipientCommitment" | "nonce"> }
}

/**
 * The payout keys of this member's escrow counters `0..count-1`. Every device of the account derives
 * the same ones, so a payout pushed to a ticket signed on another device still lands.
 */
export async function potPayoutKeys(args: {
  masterSecret: Fr
  potAddress: AztecAddress
  slot: number
  member: AztecAddress
  count: number
}): Promise<PotPayoutKey[]> {
  return Promise.all(
    Array.from({ length: args.count }, async (_, k) => {
      const nonce = potEscrowNonce(args.masterSecret, args.potAddress, args.slot, k)
      const salts = deriveSkyEscrowSalts(args.masterSecret, nonce)
      const recipientCommitment = (
        await computeRecipientCommitment(salts.recipient, args.member)
      ).toString() as Hex
      return { destination: { escrowArgs: { recipientCommitment, nonce } } }
    }),
  )
}

/**
 * Claims what pushes landed under this member's tickets: every DAI portal deposit under each ticket's
 * commitment, with the salt its nonce derives. A ticket's escrow is reused across chunks, so one ticket
 * can land many deposits. Returns the inbox indexes claimed now.
 */
export async function landPotPayouts(args: {
  client: ScanClient
  daiPortal: Address
  fromBlock: bigint
  tickets: PotPayoutKey[]
  claimed: ReadonlySet<string>
  claimer: Pick<TokenService, "claimSweptDeposit">
  member: AztecAddress
  masterSecret: Fr
}): Promise<{ claimed: string[]; landed: PortalDeposit[]; scanFrom: bigint; error?: unknown }> {
  const byCommitment = new Map(
    args.tickets.map((t) => [t.destination.escrowArgs.recipientCommitment.toLowerCase(), t]),
  )
  const { deposits, scanFrom } = await scanPortalDeposits(args.client, {
    portal: args.daiPortal,
    commitments: [...byCommitment.keys()] as Hex[],
    fromBlock: args.fromBlock,
  })
  const claimed: string[] = []
  let error: unknown
  for (const [commitment, ticket] of byCommitment) {
    const result = await claimDepositsUnder(
      deposits.filter((d) => d.recipientCommitment.toLowerCase() === commitment),
      {
        claimed: new Set([...args.claimed, ...claimed]),
        claimer: args.claimer,
        recipient: args.member,
        sharedSecretSalt: deriveSkyEscrowSalts(
          args.masterSecret,
          ticket.destination.escrowArgs.nonce,
        ).recipient,
      },
    )
    claimed.push(...result.claimed)
    error ??= result.error
  }
  const landed = landedOf(deposits, claimed)
  return error === undefined ? { claimed, landed, scanFrom } : { claimed, landed, scanFrom, error }
}

/** The deposits behind `claimed`, once each. */
function landedOf(deposits: PortalDeposit[], claimed: string[]): PortalDeposit[] {
  const keys = new Set(claimed)
  return deposits.filter((d) => keys.delete(d.inboxIndex.toString()))
}

// ── Out legs ─────────────────────────────────────────────────────────────────

function outBuildArgs(destination: PotOutDestination) {
  const { recipientCommitment: _, ...escrowArgs } = skyEscrowArgsToWire(destination.escrowArgs)
  void _
  return {
    factory: destination.factory.toLowerCase(),
    escrowArgs,
    releaseTip: destination.releaseTip.toString(),
  }
}

/** A burn of `amount` shares to member `memberIndex`, through the payout ticket they signed. */
export function buildPotMemberOut(args: {
  ticket: PayoutTicket
  memberIndex: number
  amount: bigint
  dai: EthAddress
  /** The sUSDS portal's cut, for display. */
  fpcCut: bigint
}): PotOutLeg {
  const { destination, l1Executor } = args.ticket
  return {
    ...potOutLeg(destination, { l1Executor, amount: args.amount, dai: args.dai }),
    build: {
      kind: "member",
      ...outBuildArgs(destination),
      fpcCut: args.fpcCut.toString(),
      member: { memberIndex: args.memberIndex, ticket: payoutTicketToWire(args.ticket) },
    },
  }
}

/**
 * A burn of `amount` shares to anyone by their tag, outside the pot or a member with no fresh ticket:
 * an unstake escrow under a salt every link holder can compute, recovering to the recipient's own L1
 * account, tips a fresh quote plus 10%.
 */
export async function buildPotOutsiderOut(args: {
  linkSecret: Fr
  recipient: AztecAddress
  recipientTag: string
  /** The recipient's L1 account, as the Registry names it. */
  recipientAccount: EthAddress
  factory: Address
  l1Executor: EthAddress
  dai: EthAddress
  quote: { escrowTip: bigint; releaseTip: bigint }
  amount: bigint
  fpcCut: bigint
  nonce?: Hex
}): Promise<PotOutLeg> {
  const nonce = (args.nonce ?? Fr.random().toString()).toLowerCase() as Hex
  const tips = potOutTips(args.quote)
  const destination: PotOutDestination = {
    factory: getAddress(args.factory),
    escrowArgs: {
      route: SkyRoute.Unstake,
      recipientCommitment: (
        await computeRecipientCommitment(potOutSalt(args.linkSecret, nonce), args.recipient)
      )
        .toString()
        .toLowerCase() as Hex,
      recoveryCommitment: deriveRecoveryCommitment(
        potOutRecoverySalt(args.linkSecret, nonce),
        args.recipientAccount,
      )
        .toString()
        .toLowerCase() as Hex,
      relayerTip: tips.escrowTip,
      nonce,
    },
    releaseTip: tips.releaseTip,
  }
  return {
    ...potOutLeg(destination, { l1Executor: args.l1Executor, amount: args.amount, dai: args.dai }),
    build: {
      kind: "outsider",
      ...outBuildArgs(destination),
      fpcCut: args.fpcCut.toString(),
      outsider: { recipient: args.recipient.toString(), recipientTag: args.recipientTag },
    },
  }
}

/** What the recipient of a burn by tag needs to claim it once its escrow has run. */
export async function potPaidClaim(
  out: PotOutLeg,
  args: { linkSecret: Fr; dai: EthAddress },
): Promise<{ escrow: Address; nonce: Hex; salt: Fr; recoverySalt: Fr } | undefined> {
  const outsider = out.build?.outsider
  if (out.build?.kind !== "outsider" || !outsider) return undefined
  const nonce = out.build.escrowArgs.nonce.toLowerCase() as Hex
  const salt = potOutSalt(args.linkSecret, nonce)
  const recipientCommitment = (
    await computeRecipientCommitment(salt, AztecAddress.fromStringUnsafe(outsider.recipient))
  ).toString()
  const { escrow } = potOutEscrow(
    {
      factory: getAddress(out.build.factory),
      escrowArgs: skyEscrowArgsFromWire({
        ...out.build.escrowArgs,
        recipientCommitment: recipientCommitment.toLowerCase(),
      }),
      releaseTip: BigInt(out.build.releaseTip),
    },
    args.dai,
  )
  return {
    escrow: getAddress(escrow.toString()),
    nonce,
    salt,
    recoverySalt: potOutRecoverySalt(args.linkSecret, nonce),
  }
}

/**
 * Claims a payment a pot made to this account from outside it: the DAI portal deposits its escrow
 * made under `salt`, which the payer's `pot-paid` message carried. Returns the inbox indexes claimed.
 */
export async function landPotPaid(args: {
  client: ScanClient
  portal: Address
  fromBlock: bigint
  salt: Fr
  recipient: AztecAddress
  claimed: ReadonlySet<string>
  claimer: Pick<TokenService, "claimSweptDeposit">
}): Promise<{ claimed: string[]; landed: PortalDeposit[]; scanFrom: bigint; error?: unknown }> {
  const commitment = (await computeRecipientCommitment(args.salt, args.recipient)).toString() as Hex
  const { deposits, scanFrom } = await scanPortalDeposits(args.client, {
    portal: args.portal,
    commitments: [commitment],
    fromBlock: args.fromBlock,
  })
  const result = await claimDepositsUnder(deposits, {
    claimed: args.claimed,
    claimer: args.claimer,
    recipient: args.recipient,
    sharedSecretSalt: args.salt,
  })
  const landed = landedOf(deposits, result.claimed)
  return result.error === undefined
    ? { claimed: result.claimed, landed, scanFrom }
    : { claimed: result.claimed, landed, scanFrom, error: result.error }
}

// ── Driver ───────────────────────────────────────────────────────────────────

export interface PotRunDriverOptions {
  /** One read-only pass for one pot: scans, parks, claims. */
  run: (pot: string) => Promise<void>
  /** Waits between failed passes; the last repeats. */
  retryDelaysMs?: number[]
  onError?: (pot: string, error: unknown) => void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/**
 * Runs background passes one at a time per pot. A request while a pass runs folds into one more pass
 * after it; a failed pass is tried again after a growing wait until one succeeds or a new request comes.
 */
export class PotRunDriver {
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly attempts = new Map<string, number>()
  private readonly timers = new Map<string, unknown>()
  private stopped = false
  private readonly delays: number[]
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  constructor(private readonly opts: PotRunDriverOptions) {
    this.delays = opts.retryDelaysMs?.length
      ? opts.retryDelaysMs
      : [5_000, 30_000, 120_000, 600_000]
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer =
      opts.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  /** Whether a pass for `pot` is running now. */
  busy(pot: string): boolean {
    return this.running.has(pot.toLowerCase())
  }

  /** Asks for a pass. Resolves when the pass that covers this request has finished. */
  request(pot: string): Promise<void> {
    const key = pot.toLowerCase()
    if (this.stopped) return Promise.resolve()
    const timer = this.timers.get(key)
    if (timer !== undefined) {
      this.clearTimer(timer)
      this.timers.delete(key)
    }
    const current = this.running.get(key)
    if (current) {
      this.again.add(key)
      return current.then(() => this.running.get(key) ?? undefined)
    }
    const pass = this.pass(key)
    this.running.set(key, pass)
    return pass
  }

  stop(): void {
    this.stopped = true
    for (const timer of this.timers.values()) this.clearTimer(timer)
    this.timers.clear()
  }

  private async pass(key: string): Promise<void> {
    let failed = false
    try {
      await this.opts.run(key)
      this.attempts.delete(key)
    } catch (error) {
      failed = true
      this.opts.onError?.(key, error)
    }
    this.running.delete(key)
    if (this.stopped) return
    if (this.again.delete(key)) {
      void this.request(key)
      return
    }
    if (failed) {
      const attempt = this.attempts.get(key) ?? 0
      this.attempts.set(key, attempt + 1)
      const wait = this.delays[Math.min(attempt, this.delays.length - 1)]!
      this.timers.set(
        key,
        this.setTimer(() => {
          this.timers.delete(key)
          void this.request(key)
        }, wait),
      )
    }
  }
}
