/**
 * Pots that save, in the browser. Such a pot holds only zk-sUSDS: a member's add is a Sky stake that
 * lands on the pot, and every payment out is a Sky unstake to the person paid. This composes
 * front-core's pot savings pieces with the profile's Sky deployment: the payout tickets members sign,
 * the background pass that finds and parks arrivals, and each member's L1 deposit address. Nothing
 * here signs a pot tx: credits and payouts go out only inside a member's tapped run.
 */
import { useSyncExternalStore } from "react"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  PaylinkService,
  POT_SHARE_CAP,
  nextOperationId,
  payoutTicketFromWire,
  payoutTicketProblem,
  payoutTicketToWire,
  potEscrowNonce,
  potEscrowTipRung,
  skyEscrowArgsFromWire,
  skyEscrowArgsToWire,
  skyEscrowRun,
  type AztecPotPaidContent,
  type ObsidionWallet,
  type PaylinkParams,
  type PayoutTicket,
  type PayoutTicketWire,
  type PotArrival,
  type PotOutflow,
  type PotOutLeg,
  type PotTicketSource,
  type SkyEscrowArgsWire,
  type TeeSigner,
} from "@obsidion/sdk"
import {
  AppNotificationStore,
  POT_OTHER_VERSION,
  POT_ESCROW_SCAN_GAP,
  PotRunDriver,
  PotTicketStore,
  SHARE,
  WalletSyncCoordinator,
  arrivalRanEscrow,
  buildPotDepositEscrow,
  buildPotMemberOut,
  buildPotOutsiderOut,
  potOutTips,
  buildPotPayoutTicket,
  checkPotOut,
  findPotDepositEscrows,
  getActiveNetworkId,
  landPotPaid,
  landPotPayouts,
  pickPayoutTicket,
  potDepositAddressReusable,
  potDepositNeedsRebroadcast,
  potEthAddId,
  money,
  potPayoutId,
  potPayoutKeys,
  potPaidClaim,
  potVersionProblem,
  quoteSavingsMove,
  readSavingsPrice,
  readSavingsVault,
  resolveSkyFactory,
  potTitle,
  sanitizePotName,
  savingsValue,
  scanPotArrivals,
  scanPotSavings,
  ticketNeedsRefresh,
  tupleField,
  type PortalDeposit,
  type PotOutQuote,
  type PotPayoutReason,
  type PotTicketVerifier,
  type SavingsDirection,
  type SavingsMoveStage,
  type SavingsPrice,
  type SavingsQuote,
  type ScannedPotArrival,
  type SkyFactory,
} from "@obsidion/front-core"
import { erc20Abi, formatUnits, type Address, type Hex } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { trackBackgroundProve } from "../provingGate"
import { resolveTagViaRegistry } from "../contacts/registryResolution"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { fpcFundingCut } from "../fees/fpcFundingCut"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  activeSavingsSource,
  connectSavingsSigner,
  getSavingsTuple,
} from "../savings/savingsGateway"
import { ownSwapRecoverer, withdrawalOptions } from "../withdraw/withdrawGateway"
import { chainBinding, paylinkEscrowAddress, rosterTags } from "./potRoster"
import {
  WRONG_POT_KEY,
  decodeSplitFragment,
  ownPotKeyMatches,
  potActivityStore,
  potJoinStore,
  splitMemberIndex,
  type SplitLinkDeps,
} from "./splitLink"

const nowSec = () => BigInt(Math.floor(Date.now() / 1000))
/** "2066", "12.5": DAI to two places at most. */
const wholeDai = (atomic: bigint) => formatUnits(atomic - (atomic % 10n ** 16n), 18)
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b

export const potSaves = (params: Pick<PaylinkParams, "potArrivalPortal">): boolean =>
  !!params.potArrivalPortal && !params.potArrivalPortal.isZero()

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

/** A promise kept until it fails, so one read serves every caller and a failure is read again. */
function cached<T>(make: () => Promise<T>, ttlMs = Infinity): () => Promise<T> {
  let held: { at: number; value: Promise<T> } | undefined
  return () => {
    if (held && Date.now() - held.at < ttlMs) return held.value
    const value = make()
    const entry = { at: Date.now(), value }
    held = entry
    value.catch(() => {
      if (held === entry) held = undefined
    })
    return value
  }
}

// ── The profile's Sky deployment ─────────────────────────────────────────────

export interface PotSky {
  main: OxideEnvTuple
  savings: OxideEnvTuple
  factory: SkyFactory
  /** The Sky deployment's withdrawal executor: every burn from a pot that saves goes through it. */
  l1Executor: EthAddress
  dai: EthAddress
}

/** The profile's Sky pieces; undefined where it lists no sUSDS deployment. */
export const potSky = cached(async (): Promise<PotSky | undefined> => {
  const config = getConfig()
  const savings = await getSavingsTuple(config)
  if (!savings?.plainWithdrawalExecutor) return undefined
  const main = await getOxideTuple(config)
  const factory = await resolveSkyFactory(l1PublicClient(config), { main, savings })
  return {
    main,
    savings,
    factory,
    l1Executor: EthAddress.fromString(savings.plainWithdrawalExecutor),
    dai: EthAddress.fromString(factory.dai),
  }
})

async function requireSky(): Promise<PotSky> {
  const sky = await potSky()
  if (!sky) throw new Error("Savings isn't available on this network.")
  return sky
}

const PORTAL_FROZEN_ABI = [
  {
    type: "function",
    name: "$frozen",
    inputs: [],
    outputs: [{ type: "bool" }],
    stateMutability: "view",
  },
] as const

/**
 * What a new pot holds: the profile's zk-sUSDS and its portal, or undefined for a DAI pot where the
 * profile has no Sky deployment, its portal is frozen, or either cannot be read.
 */
export async function potSavingsChoice(): Promise<
  { token: AztecAddress; arrivalPortal: EthAddress } | undefined
> {
  try {
    const sky = await potSky()
    if (!sky) return undefined
    const portal = tupleField(sky.savings, "portal")
    const frozen = await l1PublicClient(getConfig()).readContract({
      address: portal,
      abi: PORTAL_FROZEN_ABI,
      functionName: "$frozen",
    })
    if (frozen) return undefined
    return {
      token: AztecAddress.fromStringUnsafe(sky.savings.l2Token),
      arrivalPortal: EthAddress.fromString(portal),
    }
  } catch {
    return undefined
  }
}

/**
 * Why this pot is unusable here ("Made with another version."), or null: a pot that saves must hold
 * the profile's zk-sUSDS and take arrivals from the portal the manifest pairs with it; a DAI pot
 * must hold the profile's zk-DAI.
 */
export async function potVersionGate(params: PaylinkParams): Promise<string | null> {
  const daiToken = (
    await ContractService.getInstance().getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  )?.toString()
  if (!daiToken) return POT_OTHER_VERSION
  const sky = potSaves(params) ? await potSky().catch(() => undefined) : undefined
  const savings = sky && { token: sky.savings.l2Token, portal: tupleField(sky.savings, "portal") }
  return potVersionProblem(
    {
      token: (params.potToken ?? AztecAddress.fromStringUnsafe(daiToken)).toString(),
      ...(params.potArrivalPortal && { arrivalPortal: params.potArrivalPortal.toString() }),
    },
    { daiToken, ...(savings && { savings }) },
    async (token) =>
      savings && token.toLowerCase() === savings.token.toLowerCase() ? savings.portal : "",
  )
}

// ── Prices and quotes ────────────────────────────────────────────────────────

/** The vault's share price and rate, read at most every 30 seconds. */
export const potSharePrice = cached(async (): Promise<SavingsPrice> => {
  const sky = await requireSky()
  const config = getConfig()
  const client = l1PublicClient(config)
  const vault = await readSavingsVault(client, tupleField(sky.savings, "portal"))
  return readSavingsPrice(client, vault, { l1ChainId: config.l1ChainId })
}, 30_000)

async function quote(direction: SavingsDirection, amount: bigint): Promise<SavingsQuote> {
  const sky = await requireSky()
  const client = l1PublicClient(getConfig())
  return quoteSavingsMove(
    {
      client,
      deployments: { main: sky.main, savings: sky.savings },
      factory: sky.factory,
      cutOf: (portal: Address) => fpcFundingCut(client, portal),
    },
    direction,
    amount,
  )
}

/** The fees of adding `amount` DAI from this wallet's balance. */
export function potAddQuote(amount: bigint): Promise<SavingsQuote> {
  return activeSavingsSource()?.quote("in", amount) ?? quote("in", amount)
}

const REFERENCE_DAI = 100n * 10n ** 18n

/** One push's fees at a fresh price, read at most every five minutes. */
export const potOutQuote = cached(async (): Promise<PotOutQuote> => {
  const { sharePrice } = await potSharePrice()
  const q = await quote("out", ceilDiv(REFERENCE_DAI * SHARE, sharePrice))
  return {
    escrowTip: q.escrowTip,
    releaseTip: q.releaseTip,
    withdrawalCutShares: q.sourceCut,
    depositCut: q.arrivalCut,
    sharePrice,
  }
}, 5 * 60_000)

/**
 * The shares a payment of `dai` burns so the recipient gets `dai`, and the fees on top. `tips` are the
 * ones the payment carries; by default a fresh quote's, as a payment by tag signs them.
 */
export async function potGrossUp(
  dai: bigint,
  tips?: PotOutTips,
): Promise<{ shares: bigint; fee: bigint }> {
  const [{ sharePrice }, carried] = await Promise.all([
    potSharePrice(),
    tips ?? potOutQuote().then(potOutTips),
  ])
  let shares = ceilDiv(dai * SHARE, sharePrice)
  for (let attempt = 0; attempt < 4; attempt++) {
    const q = await quote("out", shares)
    const net = q.net + q.escrowTip + q.releaseTip - carried.escrowTip - carried.releaseTip
    if (net >= dai) return { shares, fee: q.fee + q.net - net }
    shares += ceilDiv((dai - net) * SHARE, sharePrice)
  }
  throw new Error("Fees changed. Try again.")
}

/** DAI for `shares` at `sharePrice`; the identity for a DAI pot. */
export const potValue = (shares: bigint, sharePrice: bigint | undefined): bigint =>
  sharePrice === undefined ? shares : savingsValue(shares, sharePrice)

/** Shares worth `dai` at `sharePrice`. */
export const potShares = (dai: bigint, sharePrice: bigint | undefined): bigint =>
  sharePrice === undefined ? dai : (dai * SHARE) / sharePrice

// ── Burns ────────────────────────────────────────────────────────────────────

const signers = new WeakMap<ObsidionWallet, Promise<TeeSigner>>()

function savingsSigner(wallet: ObsidionWallet, savings: OxideEnvTuple): Promise<TeeSigner> {
  let signer = signers.get(wallet)
  if (!signer) {
    const made = connectSavingsSigner(wallet, savings)
    signers.set(wallet, made)
    made.catch(() => signers.get(wallet) === made && signers.delete(wallet))
    signer = made
  }
  return signer
}

/** Where a pot that saves burns, and the enclave that attests its spends. */
export async function potOutflow(wallet: ObsidionWallet): Promise<PotOutflow> {
  const sky = await requireSky()
  const [{ portal }, teeSigner] = await Promise.all([
    withdrawalOptions(sky.savings),
    savingsSigner(wallet, sky.savings),
  ])
  return {
    sky: sky.savings,
    portal,
    mainBroadcaster: tupleField(sky.main, "l2Broadcaster"),
    dai: sky.dai,
    teeSigner,
  }
}

/**
 * Why a burn must not be approved or run, or null: its escrow, recipient, recovery and payload are
 * rebuilt from the profile, the link and the member's own ticket, never taken from the proposer.
 */
export async function potOutProblem(
  wallet: ObsidionWallet,
  params: PaylinkParams,
  pot: AztecAddress,
  out: PotOutLeg,
): Promise<string | null> {
  const sky = await requireSky()
  const quoted = await potOutQuote()
  return checkPotOut(out, {
    potAddress: pot,
    linkSecret: params.secret,
    ...(await chainBinding(wallet)),
    signerPubkeys: params.signerPubkeys ?? [],
    factory: sky.factory.address,
    l1Executor: sky.l1Executor,
    dai: sky.dai,
    quote: quoted,
    resolveTag: resolveTagViaRegistry,
    now: nowSec(),
  })
}

type PotPayee = { slot: number } | { recipient: AztecAddress; tag: string }
type PotOutTips = ReturnType<typeof potOutTips>

/** A burn to `to` (a roster slot, or anyone by their tag) of enough shares that `dai` lands. */
export async function buildPotPayment(
  params: PaylinkParams,
  pot: AztecAddress,
  to: PotPayee,
  dai: bigint,
): Promise<{ out: PotOutLeg; fee: bigint }> {
  const { shares, fee } = await potGrossUp(dai, await potPaymentTips(params, pot, to))
  return { out: await potPaymentOut(params, pot, to, shares), fee }
}

/** The tips a payment to `to` carries: its ticket's, else a fresh quote's. */
async function potPaymentTips(
  params: PaylinkParams,
  pot: AztecAddress,
  to: PotPayee,
): Promise<PotOutTips | undefined> {
  if (!("slot" in to)) return undefined
  const ticket = (await potTicketSource(pot.toString(), params.members?.length ?? 0))(to.slot)
  return ticket
    ? {
        escrowTip: ticket.destination.escrowArgs.relayerTip,
        releaseTip: ticket.destination.releaseTip,
      }
    : undefined
}

/** `out` again at fresh fees: the same payee and shares. */
export async function repricePotPayment(
  params: PaylinkParams,
  pot: AztecAddress,
  out: PotOutLeg,
): Promise<PotOutLeg> {
  const build = out.build
  const to: PotPayee | undefined =
    build?.kind === "member" && build.member
      ? { slot: build.member.memberIndex }
      : build?.outsider
      ? {
          recipient: AztecAddress.fromStringUnsafe(build.outsider.recipient),
          tag: build.outsider.recipientTag,
        }
      : undefined
  if (!to) throw new Error("This payment can't be proposed again.")
  return potPaymentOut(params, pot, to, out.amount)
}

async function potPaymentOut(
  params: PaylinkParams,
  pot: AztecAddress,
  to: PotPayee,
  shares: bigint,
): Promise<PotOutLeg> {
  const [sky, quoted] = await Promise.all([requireSky(), potOutQuote()])
  const inDai = (v: bigint) => wholeDai(savingsValue(v, quoted.sharePrice))
  if (shares > POT_SHARE_CAP) throw new Error(`Pay at most ${inDai(POT_SHARE_CAP)} DAI at a time.`)
  if ("slot" in to) {
    const tickets = await potTicketSource(pot.toString(), params.members?.length ?? 0)
    const ticket = tickets(to.slot)
    // A member with no fresh ticket is paid by their tag, as anyone outside the pot is.
    if (!ticket) return potPaymentOut(params, pot, await memberPayee(params, to.slot), shares)
    if (shares < ticket.minOut) throw new Error(`Pay at least ${inDai(ticket.minOut)} DAI.`)
    return buildPotMemberOut({
      ticket,
      memberIndex: to.slot,
      amount: shares,
      dai: sky.dai,
      fpcCut: quoted.withdrawalCutShares,
    })
  }
  const resolved = await resolveTagViaRegistry(to.tag)
  if (
    resolved.status !== "resolved" ||
    resolved.l2Address.toLowerCase() !== to.recipient.toString().toLowerCase() ||
    EthAddress.fromString(resolved.account).isZero()
  ) {
    const member = params.members?.some((m) => m.equals(to.recipient))
    throw new Error(member ? unregistered(to.tag) : "No one found with that tag")
  }
  return buildPotOutsiderOut({
    linkSecret: params.secret,
    recipient: to.recipient,
    recipientTag: to.tag,
    recipientAccount: EthAddress.fromString(resolved.account),
    factory: sky.factory.address,
    l1Executor: sky.l1Executor,
    dai: sky.dai,
    quote: quoted,
    amount: shares,
    fpcCut: quoted.withdrawalCutShares,
  })
}

const unregistered = (tag: string) =>
  `${tag ? `@${tag}` : "They"} can't be paid yet: their name isn't registered.`

/** Member `slot` and their tag. */
async function memberPayee(params: PaylinkParams, slot: number): Promise<PotPayee> {
  const recipient = params.members?.[slot]
  const tag = (await rosterTags(params))[slot]
  if (!recipient || !tag) throw new Error(unregistered(""))
  return { recipient, tag }
}

/** Tells whoever a pot paid by tag how to claim it, once it has run. */
export async function sendPotPaid(out: PotOutLeg, params: PaylinkParams): Promise<void> {
  const sky = await requireSky()
  const claim = await potPaidClaim(out, { linkSecret: params.secret, dai: sky.dai })
  const tag = out.build?.outsider?.recipientTag
  const broadcaster = getRequestBroadcaster()
  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  if (!claim || !tag || !broadcaster || !senderTag || !networkId) return
  await broadcaster.broadcastPotPaid({
    recipientXmtpAddress: await resolveXmtpAddress(tag),
    networkId,
    portal: tupleField(sky.main, "portal"),
    escrow: claim.escrow,
    nonce: claim.nonce,
    salt: claim.salt.toString(),
    recoverySalt: claim.recoverySalt.toString(),
    amountAtomic: out.amount,
    senderTag,
  })
}

// ── Escrow counters ──────────────────────────────────────────────────────────

const counterKey = (pot: string, slot: number) =>
  `webwallet.pot.escrowCounter.${pot.toLowerCase()}.${slot}`

function readPotEscrowCounter(pot: string, slot: number): number | undefined {
  const raw = walletStorage.getItem(counterKey(pot, slot))
  const k = Number(raw)
  return raw !== null && Number.isSafeInteger(k) && k >= 0 ? k : undefined
}

/** This member's next escrow counter for the pot, shared by adds, L1 addresses and tickets. */
export function nextPotEscrowCounter(pot: string, slot: number): number {
  const next = readPotEscrowCounter(pot, slot) ?? 0
  walletStorage.setItem(counterKey(pot, slot), String(next + 1))
  return next
}

/** Moves the counter past `k`, never back. */
function raisePotEscrowCounter(pot: string, slot: number, k: number): void {
  if (k > (readPotEscrowCounter(pot, slot) ?? 0))
    walletStorage.setItem(counterKey(pot, slot), String(k))
}

async function masterSecret() {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet is locked. Unlock to use this pot")
  return msk
}

async function memberOf(deps: SplitLinkDeps, fragment: string) {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  if (meIdx < 0) throw new Error("not a member of this pot")
  if (!(await ownPotKeyMatches(params, meIdx))) throw new Error(WRONG_POT_KEY)
  return { params, meIdx, pot: await paylinkEscrowAddress(fragment, params) }
}

// ── Gossip ───────────────────────────────────────────────────────────────────

/** Sends one message to every other member; a member who cannot be reached is skipped. */
async function gossip(
  params: PaylinkParams,
  meIdx: number,
  send: (recipientXmtpAddress: string, senderTag: string, networkId: string) => Promise<unknown>,
): Promise<void> {
  const senderTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  if (!senderTag || !networkId) return
  const tags = await rosterTags(params)
  await Promise.all(
    tags.map(async (tag, i) => {
      if (i === meIdx || !tag) return
      try {
        const recipient = await resolveXmtpAddress(tag)
        if (recipient) await send(recipient, senderTag, networkId)
      } catch {
        // Sent again on a later pass.
      }
    }),
  )
}

// ── Payout tickets ───────────────────────────────────────────────────────────

const ownTicketsKey = (pot: string) => `webwallet.pot.ownTickets.${pot.toLowerCase()}`

/** Every ticket this wallet signed for the pot, expired ones too: their escrows can still land. */
function readOwnTickets(pot: string): PayoutTicketWire[] {
  try {
    const parsed: unknown = JSON.parse(walletStorage.getItem(ownTicketsKey(pot)) ?? "[]")
    return Array.isArray(parsed) ? (parsed as PayoutTicketWire[]) : []
  } catch {
    return []
  }
}

const OWN_TICKETS_KEPT = 20

/**
 * Sign where this member's slot pays out: an unstake escrow to their own balance, recovering to
 * their own L1 account. Kept as theirs, and as one any pusher may use.
 */
export async function signOwnPayoutTicket(
  deps: SplitLinkDeps,
  pot: AztecAddress,
  slot: number,
): Promise<PayoutTicket> {
  const sky = await requireSky()
  const [quoted, recoverer, binding] = await Promise.all([
    potOutQuote(),
    ownSwapRecoverer(sky.main),
    chainBinding(deps.wallet),
  ])
  const ticket = await buildPotPayoutTicket({
    masterSecret: await masterSecret(),
    member: deps.account.getAddress(),
    recoveryAccount: EthAddress.fromString(recoverer.account),
    potAddress: pot,
    ...binding,
    slot,
    k: nextPotEscrowCounter(pot.toString(), slot),
    factory: sky.factory.address,
    l1Executor: sky.l1Executor,
    dai: sky.dai,
    quote: quoted,
    now: nowSec(),
  })
  const wire = payoutTicketToWire(ticket)
  walletStorage.setItem(
    ownTicketsKey(pot.toString()),
    JSON.stringify([...readOwnTickets(pot.toString()), wire].slice(-OWN_TICKETS_KEPT)),
  )
  await PotTicketStore.get(webStorage).add(
    pot.toString(),
    { memberIndex: slot, ticket: wire, mine: true, receivedAt: Date.now() },
    Number(nowSec()),
  )
  return ticket
}

/** Re-sign and gossip this member's ticket when the newest is near expiry or under a fresh quote. */
export async function refreshOwnPotTicket(deps: SplitLinkDeps, fragment: string): Promise<void> {
  const { params, meIdx, pot } = await memberOf(deps, fragment)
  const rows = await PotTicketStore.get(webStorage).list(pot.toString(), Number(nowSec()), meIdx)
  const newest = rows[0] && payoutTicketFromWire(rows[0].ticket)
  if (!ticketNeedsRefresh(newest, { now: nowSec(), quote: await potOutQuote() })) return
  const ticket = payoutTicketToWire(await signOwnPayoutTicket(deps, pot, meIdx))
  const broadcaster = getRequestBroadcaster()
  if (!broadcaster) return
  await gossip(params, meIdx, (recipientXmtpAddress, senderTag, networkId) =>
    broadcaster.broadcastPotPayoutTicket({
      recipientXmtpAddress,
      potAddress: pot.toString(),
      networkId,
      memberIndex: meIdx,
      senderTag,
      ticket,
    }),
  )
}

/** Every ticket this device holds per slot: gossiped ones and those that rode joins. */
async function potTickets(pot: string, memberCount: number): Promise<PayoutTicket[][]> {
  const now = Number(nowSec())
  const [rows, joins] = await Promise.all([
    PotTicketStore.get(webStorage).list(pot, now),
    potJoinStore().list(pot),
  ])
  const bySlot: PayoutTicket[][] = Array.from({ length: memberCount }, () => [])
  const wires = [
    ...rows.map((r) => ({ slot: r.memberIndex, ticket: r.ticket })),
    ...joins.flatMap((j) =>
      j.payoutTicket ? [{ slot: j.memberIndex, ticket: j.payoutTicket }] : [],
    ),
  ]
  for (const { slot, ticket } of wires) {
    try {
      bySlot[slot]?.push(payoutTicketFromWire(ticket))
    } catch {
      // A malformed ticket is never picked.
    }
  }
  return bySlot
}

/** The newest usable ticket per slot, at a fresh quote. */
export async function potTicketSource(pot: string, memberCount: number): Promise<PotTicketSource> {
  const [tickets, quoted] = await Promise.all([potTickets(pot, memberCount), potOutQuote()])
  const now = nowSec()
  return (slot) => pickPayoutTicket(tickets[slot] ?? [], { now, quote: quoted })
}

/** Checks a gossiped ticket against the slot's pot key and the profile's Sky pieces. */
export function createPotTicketVerifier(
  getWallet: () => ObsidionWallet | undefined,
): PotTicketVerifier {
  return {
    async verify({ potAddress, memberIndex, pubkey, ticket, anyExpiry }) {
      const wallet = getWallet()
      if (!wallet) throw new Error("wallet not ready")
      const sky = await potSky()
      if (!sky) return false
      let parsed: PayoutTicket
      try {
        parsed = payoutTicketFromWire(ticket)
      } catch {
        return false
      }
      const problem = await payoutTicketProblem(parsed, {
        potAddress: AztecAddress.fromStringUnsafe(potAddress),
        ...(await chainBinding(wallet)),
        slot: memberIndex,
        pubkey,
        l1Executor: sky.l1Executor,
        factory: sky.factory.address,
        dai: sky.dai,
        now: anyExpiry ? 0n : nowSec(),
      })
      return problem === null
    },
  }
}

// ── Payouts landing in this wallet ───────────────────────────────────────────

/** When an L1 block was made, ms; now when it cannot be read. */
async function blockTimeMs(blockNumber: bigint | undefined): Promise<number> {
  if (blockNumber === undefined) return Date.now()
  return l1PublicClient(getConfig())
    .getBlock({ blockNumber })
    .then(
      (block) => Number(block.timestamp) * 1000,
      () => Date.now(),
    )
}

/** An activity row and a bell entry for each deposit a pot paid into this balance. */
export async function notePotPayouts(
  landed: PortalDeposit[],
  portal: string,
  pot: { potAddress?: string; fragment?: string; potName?: string; reason?: PotPayoutReason },
): Promise<void> {
  const notifications = AppNotificationStore.get(webStorage)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  for (const deposit of landed) {
    const id = potPayoutId(portal, deposit.inboxIndex)
    const at = await blockTimeMs(deposit.blockNumber)
    await potActivityStore().add({
      kind: "payout",
      id,
      at,
      amount: deposit.amount.toString(),
      ...(deposit.txHash && { txHash: deposit.txHash }),
      ...pot,
    })
    await notifications.createIfAbsent({
      id: `pot:paid-you:${id}`,
      producer: "potActivity",
      domain: "pot",
      sourceId: id,
      title: "Payment received",
      description: `${potTitle(pot.potName)} ${
        pot.reason === "refund" ? "refunded" : "paid"
      } you ${money(deposit.amount, decimals)}`,
      timestampMs: at,
      systemIcon: "arrow.down.left",
      severity: "success",
      target: { type: "pot.activity", ...(pot.fragment && { fragment: pot.fragment }) },
    })
  }
}

interface Landing {
  fromBlock: string
  claimed: string[]
}

const landKey = (pot: string) => `webwallet.pot.landing.${pot.toLowerCase()}`

function readLanding(pot: string): Landing | undefined {
  try {
    const parsed = JSON.parse(walletStorage.getItem(landKey(pot)) ?? "null") as Landing | null
    return parsed && typeof parsed.fromBlock === "string" ? parsed : undefined
  } catch {
    return undefined
  }
}

function writeLanding(pot: string, landing: Landing): void {
  walletStorage.setItem(landKey(pot), JSON.stringify(landing))
}

/**
 * Claims into this wallet's balance what pushes paid to its tickets. Tickets signed on another device
 * of the account land too: their escrows come from the same counters, so every counter this device
 * used, and a gap past it, is scanned. A device with no counter yet (`seedCounter`) moves past the
 * ones its own tickets, as other members hold them, already used.
 */
async function landOwnPayouts(
  deps: SplitLinkDeps,
  pot: AztecAddress,
  slot: number,
  sky: PotSky,
  seedCounter: boolean,
  link: { fragment: string; potName?: string },
): Promise<void> {
  const key = pot.toString()
  const landing = readLanding(key) ?? {
    fromBlock: String(sky.savings.deployedAtBlock ?? 0),
    claimed: [],
  }
  const msk = await masterSecret()
  const member = deps.account.getAddress()
  const used = readPotEscrowCounter(key, slot)
  const derived = await potPayoutKeys({
    masterSecret: msk,
    potAddress: pot,
    slot,
    member,
    count: (used ?? 0) + POT_ESCROW_SCAN_GAP,
  })
  if (seedCounter) {
    const known = new Set(
      (await potTickets(key, slot + 1))[slot]!.map((t) =>
        t.destination.escrowArgs.recipientCommitment.toLowerCase(),
      ),
    )
    const matched = derived.flatMap((d, k) =>
      known.has(d.destination.escrowArgs.recipientCommitment.toLowerCase()) ? [k] : [],
    )
    const last = matched.at(-1)
    if (last !== undefined) raisePotEscrowCounter(key, slot, last + 1)
  }
  const own = readOwnTickets(key).flatMap((wire) => {
    try {
      return [payoutTicketFromWire(wire)]
    } catch {
      return []
    }
  })
  const result = await landPotPayouts({
    client: l1PublicClient(getConfig()),
    daiPortal: tupleField(sky.main, "portal"),
    fromBlock: BigInt(landing.fromBlock),
    tickets: [...own, ...derived],
    claimed: new Set(landing.claimed),
    claimer: deps.tokenService,
    member,
    masterSecret: msk,
  })
  writeLanding(key, {
    fromBlock: result.scanFrom.toString(),
    claimed: [...landing.claimed, ...result.claimed],
  })
  await notePotPayouts(result.landed, tupleField(sky.main, "portal"), {
    potAddress: key,
    ...link,
  }).catch((e) => console.warn("[pots] payout row not recorded", e))
  if (result.claimed.length > 0) void WalletSyncCoordinator.refreshBalance()
  if (result.error) throw result.error
}

// ── Payments by tag ──────────────────────────────────────────────────────────

interface PotPaidRow {
  escrow: string
  portal: string
  salt: string
  senderTag: string
  fromBlock: string
  claimed: string[]
}

const POT_PAID_KEY = "webwallet.pot.paid"
/** Blocks scanned before the message arrived, in case the escrow ran first. */
const POT_PAID_SCAN_BACK = 100n

function readPotPaid(): PotPaidRow[] {
  try {
    const parsed: unknown = JSON.parse(walletStorage.getItem(POT_PAID_KEY) ?? "[]")
    return Array.isArray(parsed) ? (parsed as PotPaidRow[]) : []
  } catch {
    return []
  }
}

/** Keeps a `pot-paid` message, so {@link claimPotPaid} claims the payment once its escrow runs. */
export async function recordPotPaid(content: AztecPotPaidContent): Promise<boolean> {
  const rows = readPotPaid()
  if (rows.some((r) => r.escrow.toLowerCase() === content.escrow.toLowerCase())) return false
  const head = await l1PublicClient(getConfig()).getBlockNumber()
  const row: PotPaidRow = {
    escrow: content.escrow.toLowerCase(),
    portal: content.portal,
    salt: content.salt,
    senderTag: content.senderTag,
    fromBlock: (head > POT_PAID_SCAN_BACK ? head - POT_PAID_SCAN_BACK : 0n).toString(),
    claimed: [],
  }
  walletStorage.setItem(POT_PAID_KEY, JSON.stringify([...readPotPaid(), row]))
  return true
}

/**
 * Claims into this wallet's balance every recorded pot payment whose escrow has run. Its salt is the
 * link's, never a ticket's, so a payout {@link landOwnPayouts} claims is never claimed here too.
 */
export async function claimPotPaid(deps: SplitLinkDeps): Promise<void> {
  const client = l1PublicClient(getConfig())
  for (const row of readPotPaid().filter((r) => r.claimed.length === 0)) {
    const result = await landPotPaid({
      client,
      portal: row.portal as Address,
      fromBlock: BigInt(row.fromBlock),
      salt: Fr.fromString(row.salt),
      recipient: deps.account.getAddress(),
      claimed: new Set(row.claimed),
      claimer: deps.tokenService,
    })
    const next = { ...row, fromBlock: result.scanFrom.toString(), claimed: result.claimed }
    walletStorage.setItem(
      POT_PAID_KEY,
      JSON.stringify(readPotPaid().map((r) => (r.escrow === row.escrow ? next : r))),
    )
    await notePotPayouts(result.landed, row.portal, { reason: "pay" }).catch((e) =>
      console.warn("[pots] payment row not recorded", e),
    )
    if (result.claimed.length > 0) void WalletSyncCoordinator.refreshBalance()
    if (result.error) throw result.error
  }
}

// ── Arrivals ─────────────────────────────────────────────────────────────────

interface ArrivalWire {
  memberIndex: number
  leafIndex: string
  amount: string
  /** Parked to the pot by the last pass, so in its balance. */
  parked?: boolean
}

interface ArrivalState {
  scanFrom: string
  /** Arrivals not credited yet, as the last pass left them. */
  pending: ArrivalWire[]
  /** Leaf indexes ever seen, so a rescan of blocks that were not final adds nothing twice. */
  seen: string[]
  /** Shares seen arriving and what they cost in DAI at the price then: the pot's average cost. */
  basisShares: string
  basisCost: string
}

const arrivalKey = (pot: string) => `webwallet.pot.arrivals.${pot.toLowerCase()}`
const arrivalVersion = createExternalState(0)

function readArrivals(pot: string): ArrivalState | undefined {
  try {
    const parsed = JSON.parse(
      walletStorage.getItem(arrivalKey(pot)) ?? "null",
    ) as ArrivalState | null
    return parsed && typeof parsed.scanFrom === "string" ? parsed : undefined
  } catch {
    return undefined
  }
}

function writeArrivals(pot: string, state: ArrivalState): void {
  walletStorage.setItem(arrivalKey(pot), JSON.stringify(state))
  arrivalVersion.set(arrivalVersion.get() + 1)
}

const toArrival = (w: ArrivalWire): PotArrival => ({
  memberIndex: w.memberIndex,
  leafIndex: BigInt(w.leafIndex),
  amount: BigInt(w.amount),
})
const toWire = (a: PotArrival): ArrivalWire => ({
  memberIndex: a.memberIndex,
  leafIndex: a.leafIndex.toString(),
  amount: a.amount.toString(),
})

export interface PotPendingArrival extends PotArrival {
  /** In the pot's balance already; the others are still on their way to L2. */
  parked: boolean
}

/** Arrivals the last pass found and the pot has not credited yet. */
export function potPendingArrivals(pot: string): PotPendingArrival[] {
  return (readArrivals(pot)?.pending ?? []).map((w) => ({ ...toArrival(w), parked: !!w.parked }))
}

/** {@link potPendingArrivals}, re-read whenever a pass records new ones. */
export function usePotPendingArrivals(pot: string | undefined): PotPendingArrival[] {
  useSyncExternalStore(arrivalVersion.subscribe, arrivalVersion.get)
  return pot ? potPendingArrivals(pot) : []
}

/**
 * What the shares held have earned: their DAI value now less what they cost at the price each was
 * seen arriving, at the pot's average cost. Zero until a pass has seen an arrival.
 */
export function potEarned(pot: string, held: bigint, sharePrice: bigint): bigint {
  const state = readArrivals(pot)
  const shares = BigInt(state?.basisShares ?? "0")
  if (shares === 0n || held === 0n) return 0n
  const cost = (held * BigInt(state!.basisCost)) / shares
  const value = savingsValue(held, sharePrice)
  return value > cost ? value - cost : 0n
}

/** Folds a scan into the state: new arrivals join the pending ones and the cost basis. */
export function foldArrivals(
  state: ArrivalState,
  scanned: PotArrival[],
  scanFrom: bigint,
  sharePrice: bigint | undefined,
): ArrivalState {
  const seen = new Set(state.seen)
  const fresh = scanned.filter((a) => !seen.has(a.leafIndex.toString()))
  let shares = BigInt(state.basisShares)
  let cost = BigInt(state.basisCost)
  for (const a of fresh) {
    seen.add(a.leafIndex.toString())
    if (sharePrice === undefined) continue
    shares += a.amount
    cost += savingsValue(a.amount, sharePrice)
  }
  return {
    scanFrom: scanFrom.toString(),
    pending: [...state.pending, ...fresh.map(toWire)],
    seen: [...seen],
    basisShares: shares.toString(),
    basisCost: cost.toString(),
  }
}

/**
 * An activity row for each of this member's arrivals that came through one of its own L1 deposit
 * addresses; an add from Main arrives under the same commitment and has its move's row.
 */
export async function notePotEthAdds(
  arrivals: ScannedPotArrival[],
  args: {
    potAddress: string
    fragment: string
    potName?: string
    escrows: Address[]
    sharePrice: bigint | undefined
  },
): Promise<void> {
  if (args.sharePrice === undefined) return
  const client = l1PublicClient(getConfig())
  for (const arrival of arrivals) {
    if (!arrival.txHash) continue
    const escrow = await arrivalRanEscrow(client, arrival.txHash as Hex, args.escrows)
    if (!escrow) continue
    await potActivityStore().add({
      kind: "ethAdd",
      id: potEthAddId(args.potAddress, arrival.leafIndex),
      at: await blockTimeMs(arrival.blockNumber),
      potAddress: args.potAddress,
      fragment: args.fragment,
      ...(args.potName && { potName: args.potName }),
      amount: savingsValue(arrival.amount, args.sharePrice).toString(),
      escrow,
      txHash: arrival.txHash,
    })
  }
}

// ── The background pass ──────────────────────────────────────────────────────

/**
 * One read-only pass for one pot that saves: refresh this member's ticket, find and park arrivals,
 * find a restored wallet's deposit addresses, broadcast a funded address's run again, and claim what
 * landed for this member. Sends no pot tx and asks for no signature.
 */
async function savingsPass(deps: SplitLinkDeps, fragment: string): Promise<void> {
  const params = decodeSplitFragment(fragment)
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  if (!potSaves(params) || meIdx < 0) return
  const sky = await requireSky()
  const svc = service(deps)
  const client = l1PublicClient(getConfig())
  const { pot, commitments } = await svc.splitArrivalCommitments(params)
  const key = pot.toString()
  const potName = sanitizePotName(params.name)
  const status = await svc.getSplitLinkStatus(params)
  // A ticket is only needed while this member's slot can still be paid out.
  if (!status.ended || (status.slots[meIdx] ?? 0n) > 0n) {
    await refreshOwnPotTicket(deps, fragment).catch((e) =>
      console.warn(`[pots] ticket refresh failed for ${key}`, e),
    )
  }
  let state: ArrivalState = readArrivals(key) ?? {
    scanFrom: String(sky.savings.deployedAtBlock ?? 0),
    pending: [],
    seen: [],
    basisShares: "0",
    basisCost: "0",
  }
  const price = await potSharePrice().then(
    (p) => p.sharePrice,
    () => undefined,
  )
  const result = await scanPotSavings({
    scan: async () => {
      const scan = await scanPotArrivals(client, {
        portal: tupleField(sky.savings, "portal"),
        commitments,
        fromBlock: BigInt(state.scanFrom),
      })
      const seen = new Set(state.seen)
      const fresh = scan.arrivals.filter(
        (a) => a.memberIndex === meIdx && !seen.has(a.leafIndex.toString()),
      )
      state = foldArrivals(state, scan.arrivals, scan.scanFrom, price)
      writeArrivals(key, state)
      await notePotEthAdds(fresh, {
        potAddress: key,
        fragment,
        potName,
        escrows: readSkyAddresses(key, meIdx).map((r) => r.escrow),
        sharePrice: price,
      }).catch((e) => console.warn("[pots] Ethereum add not recorded", e))
      return state.pending.map(toArrival)
    },
    credited: (arrivals) => svc.creditedSplitArrivals(params, arrivals),
    park: (arrival) => svc.parkSplitArrivals(params, [arrival]),
  })
  const parked = new Set(result.parked.map((a) => a.leafIndex))
  writeArrivals(key, {
    ...state,
    pending: result.pending.map((a) => ({ ...toWire(a), parked: parked.has(a.leafIndex) })),
  })
  const seedCounter = readPotEscrowCounter(key, meIdx) === undefined
  if (seedCounter) await restoreSkyAddresses(deps, params, pot, meIdx, sky)
  await rebroadcastFundedSkyAddresses(deps, key, meIdx, sky).catch((e) =>
    console.warn(`[pots] deposit address rebroadcast failed for ${key}`, e),
  )
  await landOwnPayouts(deps, pot, meIdx, sky, seedCounter, {
    fragment,
    ...(potName && { potName }),
  })
}

const passTargets = new Map<string, { deps: SplitLinkDeps; fragment: string }>()
const driver = new PotRunDriver({
  run: async (pot) => {
    const target = passTargets.get(pot)
    if (target) await savingsPass(target.deps, target.fragment)
  },
  onError: (pot, error) => console.warn(`[pots] savings pass failed for ${pot}`, error),
})

/** Asks for a background pass on a pot that saves; one runs per pot at a time. */
export function requestPotSavingsPass(
  deps: SplitLinkDeps,
  fragment: string,
  pot: string,
): Promise<void> {
  passTargets.set(pot.toLowerCase(), { deps, fragment })
  return driver.request(pot)
}

// ── Adding to the pot ────────────────────────────────────────────────────────

/** The slot a chip-in from outside the roster is credited to: the creator's, who the pot raises for. */
export const CHIP_IN_SLOT = 0

/** A member adds under their own slot; anyone else, only to a pot open to the link, under {@link CHIP_IN_SLOT}. */
async function adderOf(deps: SplitLinkDeps, fragment: string) {
  const params = decodeSplitFragment(fragment)
  if (splitMemberIndex(params, deps.account.getAddress()) >= 0) return memberOf(deps, fragment)
  if (!params.potOpen) throw new Error("not a member of this pot")
  return { params, meIdx: CHIP_IN_SLOT, pot: await paylinkEscrowAddress(fragment, params) }
}

/**
 * Moves `amount` DAI from this wallet's balance into the pot, as a stake under the adder's slot salt.
 * Salts are computable by any link holder, and the credit pays only the salt's slot.
 */
export async function addToSavingPot(
  deps: SplitLinkDeps,
  fragment: string,
  amount: bigint,
  onStage: (stage: SavingsMoveStage) => void = () => {},
): Promise<void> {
  const { params, meIdx, pot } = await adderOf(deps, fragment)
  const version = await potVersionGate(params)
  if (version) throw new Error(version)
  const source = activeSavingsSource()
  if (!source) throw new Error("Savings is still loading. Try again in a moment.")
  const { salts } = await service(deps).splitArrivalCommitments(params)
  const k = nextPotEscrowCounter(pot.toString(), meIdx)
  await source.moveToPot(
    {
      potAddress: pot.toString(),
      memberIndex: meIdx,
      arrivalSalt: salts[meIdx]!,
      nonce: potEscrowNonce(await masterSecret(), pot, meIdx, k),
      name: sanitizePotName(params.name) ?? "Pot",
    },
    amount,
    onStage,
  )
}

// ── L1 deposit addresses ─────────────────────────────────────────────────────

interface SkyAddressRow {
  escrow: Address
  k: number
  factory: Address
  escrowArgs: SkyEscrowArgsWire
  /** Unix ms. Absent on a row a restore found. */
  createdAt?: number
  /** When DAI was first seen at it; the next deposit gets a fresh address. */
  fundedAt?: number
  /** The last broadcast of its run. */
  broadcastAt?: number
}

const skyAddressKey = (pot: string, slot: number) =>
  `webwallet.pot.skyAddresses.${pot.toLowerCase()}.${slot}`

function readSkyAddresses(pot: string, slot: number): SkyAddressRow[] {
  try {
    const parsed: unknown = JSON.parse(walletStorage.getItem(skyAddressKey(pot, slot)) ?? "[]")
    return Array.isArray(parsed) ? (parsed as SkyAddressRow[]) : []
  } catch {
    return []
  }
}

function saveSkyAddress(pot: string, slot: number, row: SkyAddressRow): void {
  const rows = readSkyAddresses(pot, slot).filter((r) => r.escrow !== row.escrow)
  walletStorage.setItem(skyAddressKey(pot, slot), JSON.stringify([...rows, row]))
}

function patchSkyAddress(
  pot: string,
  slot: number,
  escrow: Address,
  patch: Partial<SkyAddressRow>,
): SkyAddressRow | undefined {
  const rows = readSkyAddresses(pot, slot)
  const at = rows.findIndex((r) => r.escrow === escrow)
  if (at < 0) return undefined
  rows[at] = { ...rows[at]!, ...patch }
  walletStorage.setItem(skyAddressKey(pot, slot), JSON.stringify(rows))
  return rows[at]
}

function escrowDai(escrow: Address, sky: PotSky): Promise<bigint> {
  return l1PublicClient(getConfig()).readContract({
    address: sky.dai.toString() as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [escrow],
  })
}

const broadcasting = new Map<string, Promise<void>>()

/**
 * Broadcasts the address's run for Main's relayer: once when made, `again` for a later deposit. Nobody
 * taps for it, so it takes the prover only when no tapped transaction holds it.
 */
function publishSkyAddress(
  deps: SplitLinkDeps,
  pot: string,
  slot: number,
  row: SkyAddressRow,
  sky: PotSky,
  again = false,
): Promise<void> {
  if (row.broadcastAt !== undefined && !again) return Promise.resolve()
  const running = broadcasting.get(row.escrow)
  if (running) return running
  const job = (async () => {
    const { run } = skyEscrowRun(row.factory, skyEscrowArgsFromWire(row.escrowArgs), sky.dai)
    await trackBackgroundProve(() =>
      getSipaDepositGateway().broadcastOperations(
        deps.wallet,
        deps.contractService,
        [run],
        nextOperationId("send"),
      ),
    )
    patchSkyAddress(pot, slot, row.escrow, { broadcastAt: Date.now() })
  })().finally(() => broadcasting.delete(row.escrow))
  broadcasting.set(row.escrow, job)
  return job
}

/**
 * Broadcasts again the run of every address of this member's holding more than its tip, at most
 * every half hour each: the relayer runs a broadcast once, and drops one that waits 14 days.
 */
async function rebroadcastFundedSkyAddresses(
  deps: SplitLinkDeps,
  pot: string,
  slot: number,
  sky: PotSky,
): Promise<void> {
  const factory = sky.factory.address.toLowerCase()
  for (const row of readSkyAddresses(pot, slot)) {
    if (row.factory.toLowerCase() !== factory) continue
    const balance = await escrowDai(row.escrow, sky)
    const current =
      balance > 0n && row.fundedAt === undefined
        ? patchSkyAddress(pot, slot, row.escrow, { fundedAt: Date.now() }) ?? row
        : row
    const again = potDepositNeedsRebroadcast({
      balance,
      relayerTip: BigInt(current.escrowArgs.relayerTip),
      ...(current.broadcastAt !== undefined && { broadcastAtMs: current.broadcastAt }),
      nowMs: Date.now(),
    })
    if (again) await publishSkyAddress(deps, pot, slot, current, sky, true)
  }
}

/**
 * A wallet with no counter for the pot looks for the deposit addresses it made on another device:
 * the current factory's escrows that hold DAI or have run. They are kept, so the rebroadcast covers
 * them, and the counter moves past them.
 */
async function restoreSkyAddresses(
  deps: SplitLinkDeps,
  params: PaylinkParams,
  pot: AztecAddress,
  slot: number,
  sky: PotSky,
): Promise<void> {
  const key = pot.toString()
  if (readSkyAddresses(key, slot).length > 0) return
  const [{ commitments }, recoverer, msk] = await Promise.all([
    service(deps).splitArrivalCommitments(params),
    ownSwapRecoverer(sky.main),
    masterSecret(),
  ])
  const client = l1PublicClient(getConfig())
  const built = new Map<string, SkyAddressRow>()
  const { found, next } = await findPotDepositEscrows({
    escrowAt: async (k, relayerTip) => {
      const escrow = await buildPotDepositEscrow({
        masterSecret: msk,
        potAddress: pot,
        memberIndex: slot,
        k,
        arrivalCommitment: commitments[slot]!,
        recoveryAccount: EthAddress.fromString(recoverer.account),
        factory: sky.factory.address,
        relayerTip,
        dai: sky.dai,
      })
      built.set(escrow.escrow, {
        escrow: escrow.escrow,
        k,
        factory: sky.factory.address,
        escrowArgs: skyEscrowArgsToWire(escrow.escrowArgs),
      })
      return escrow.escrow
    },
    used: async (escrow) => {
      const [code, balance] = await Promise.all([
        client.getCode({ address: escrow }),
        escrowDai(escrow, sky),
      ])
      return (!!code && code !== "0x") || balance > 0n
    },
  })
  const now = Date.now()
  for (const { escrow } of found)
    saveSkyAddress(key, slot, { ...built.get(escrow)!, fundedAt: now })
  // Written even at 0, so the scan runs once.
  const counter = Math.max(next, readPotEscrowCounter(key, slot) ?? 0)
  walletStorage.setItem(counterKey(key, slot), String(counter))
}

export interface PotSkyAddress {
  address: Address
  /** The fewest DAI worth sending: the escrow's tip is a tenth of it at most. */
  minimum: bigint
  /** Settles once the address's run is broadcast, which is when it may be shown. */
  published: Promise<void>
}

export const POT_DEPOSITS_PAUSED = "Deposits to this pot are paused."

/**
 * This member's L1 deposit address for a pot that saves: a stake escrow that lands DAI sent to it
 * on the pot under the member's salt, recovering to the member's own L1 account. The newest one is
 * shown again only while nothing has reached it, it is under 12 days old, and its tip covers a fresh
 * quote; otherwise a fresh one is made.
 */
export async function potSkyDepositAddress(
  deps: SplitLinkDeps,
  fragment: string,
): Promise<PotSkyAddress> {
  const { params, meIdx, pot } = await memberOf(deps, fragment)
  const version = await potVersionGate(params)
  if (version) throw new Error(version)
  const sky = await requireSky()
  const frozen = await l1PublicClient(getConfig()).readContract({
    address: tupleField(sky.savings, "portal"),
    abi: PORTAL_FROZEN_ABI,
    functionName: "$frozen",
  })
  if (frozen) throw new Error(POT_DEPOSITS_PAUSED)
  const rung = potEscrowTipRung((await potAddQuote(REFERENCE_DAI)).escrowTip)
  if (rung === undefined) throw new Error("Waiting for cheaper fees.")
  const key = pot.toString()
  if (readPotEscrowCounter(key, meIdx) === undefined) {
    await restoreSkyAddresses(deps, params, pot, meIdx, sky)
  }
  const newest = readSkyAddresses(key, meIdx)
    .filter((r) => r.factory.toLowerCase() === sky.factory.address.toLowerCase())
    .at(-1)
  const reuse =
    newest &&
    potDepositAddressReusable({
      createdAtMs: newest.createdAt ?? 0,
      ...(newest.fundedAt !== undefined && { fundedAtMs: newest.fundedAt }),
      balance: await escrowDai(newest.escrow, sky),
      tipCovers: BigInt(newest.escrowArgs.relayerTip) >= rung,
      nowMs: Date.now(),
    })
  let row: SkyAddressRow
  if (reuse) row = newest
  else {
    const [{ commitments }, recoverer] = await Promise.all([
      service(deps).splitArrivalCommitments(params),
      ownSwapRecoverer(sky.main),
    ])
    const k = nextPotEscrowCounter(key, meIdx)
    const built = await buildPotDepositEscrow({
      masterSecret: await masterSecret(),
      potAddress: pot,
      memberIndex: meIdx,
      k,
      arrivalCommitment: commitments[meIdx]!,
      recoveryAccount: EthAddress.fromString(recoverer.account),
      factory: sky.factory.address,
      relayerTip: rung,
      dai: sky.dai,
    })
    row = {
      escrow: built.escrow,
      k,
      factory: sky.factory.address,
      escrowArgs: skyEscrowArgsToWire(built.escrowArgs),
      createdAt: Date.now(),
    }
    saveSkyAddress(key, meIdx, row)
  }
  return {
    address: row.escrow,
    minimum: BigInt(row.escrowArgs.relayerTip) * 10n,
    published: publishSkyAddress(deps, key, meIdx, row, sky),
  }
}

/**
 * Whether DAI has reached this member's shown deposit address. Recorded the first time, so the
 * next {@link potSkyDepositAddress} makes a fresh one. A read only.
 */
export async function potSkyAddressFunded(
  deps: SplitLinkDeps,
  fragment: string,
  address: string,
): Promise<boolean> {
  const { meIdx, pot } = await memberOf(deps, fragment)
  const row = readSkyAddresses(pot.toString(), meIdx).find(
    (r) => r.escrow.toLowerCase() === address.toLowerCase(),
  )
  if (!row) return false
  if (row.fundedAt !== undefined) return true
  if ((await escrowDai(row.escrow, await requireSky())) === 0n) return false
  patchSkyAddress(pot.toString(), meIdx, row.escrow, { fundedAt: Date.now() })
  return true
}

/** Starts this member's next L1 address for a pot that saves, so its run is usually proven before it is shown. */
export function premintPotSkyAddress(deps: SplitLinkDeps, fragment: string): void {
  void potSkyDepositAddress(deps, fragment)
    .then((address) => address.published)
    .catch(() => undefined)
}
