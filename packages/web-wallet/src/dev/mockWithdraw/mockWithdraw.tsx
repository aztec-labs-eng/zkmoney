/**
 * Dev-only `/withdraw?mock=<view>`: opens any view of the withdraw flow with fake data, no
 * address, quote or funds needed. `?mock=list` links every view. Demo mode only (`?demo=fresh`
 * once per tab): it fakes the session and the L1; this module fakes the balance, the saved wallets,
 * the bridge routes, the address reads, the quotes, the speed offer, the withdrawal record and each
 * view's start.
 *
 * The landing and the flow read the seed when they mount, so a view starts in its mock state and
 * its controls then run the real handlers against the fakes. Closing the flow ends the seed.
 * `import.meta.env.DEV` is a build-time literal at every call site — production drops this module.
 */
import { Link } from "react-router-dom"
import { formatUnits, parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type {
  BalanceView,
  EnsLookup,
  WithdrawalPhase,
  WithdrawalRecord,
  WithdrawalSpeedupEstimate,
  WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/front-core"
import type { BridgeOutQuote, BridgeOutToken } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import type { Page } from "../../app/sessionDeps"
import { delay } from "../delay"
import { mockState } from "../mockDeposit"
import {
  ACROSS_INPUT_DECIMALS,
  ACROSS_INPUT_TO_DAI,
  bridgeOutChains,
  bridgeOutDecimals,
} from "../../features/withdraw/bridgeOut"
import type { BridgeOutChain } from "../../features/withdraw/bridgeOut"
import type { AddressFacts, AddressFactsRead } from "../../features/withdraw/addressFacts"
import { ETHERFI_CONTACT_NAME, ETHERFI_PROVIDER } from "../../features/withdraw/etherfi"
import type { EtherfiAddressVerdict } from "../../features/withdraw/etherfiCheck"
import type { FreshQuote } from "../../features/withdraw/freshAddressGateway"
import type { LoadFasterWithdrawal } from "../../features/withdraw/useFasterWithdrawal"
import { ratePrivacy } from "../../features/withdraw/useWalletPrivacy"
import type { WalletPrivacy } from "../../features/withdraw/useWalletPrivacy"
import type {
  WithdrawFlowEntry,
  WithdrawFlowStep,
  WithdrawPlan,
} from "../../features/withdraw/WithdrawFlow/WithdrawFlow"
import type { WithdrawalSpeed } from "../../features/withdraw/WithdrawalSpeedPicker"
import type { SavedL1Wallet } from "../../session/savedL1Wallets"
import type { WithdrawStage } from "../../features/withdraw/withdrawGateway"
import type { WithdrawalQuoteState } from "../../features/withdraw/withdrawQuote"
import type { WithdrawalReceiveAsset } from "../../features/withdraw/withdrawAssets"
import type { ScreeningVerdict, useScreenedAddress } from "../../ui/screening"
import { DEMO_OXIDE_TUPLE } from "../demoFixtures"
import { isDemoMode } from "../demoFlag"
import copy from "./mockWithdraw.copy"

const HANDLE = "brave-otter-42"
const RECIPIENT: Address = "0x7B3e9c41Ad02f8B5c6e1d7a9f04C3b8e2A61D9f0"
const LEDGER: Address = "0x2F91c6E0B8D47A3F5E2C19B0D6A8E7F43B1Da4c3"
const ETHERFI: Address = "0xe7f1a0c4d2b39e85f6a1C0D7B4E29f3a8C5D6e01"
const ESCROW: Address = "0x5Ca1Ab1e0000000000000000000000000000E5c0"
const TX = `0x${"9a".repeat(32)}` as Hex
const ENS_NAME = "rainbow.eth"
const LOCAL_ID = "wdraw_mock"

const dai = (amount: string) => parseUnits(amount, DEFAULT_DECIMALS)
const BALANCE = dai("1240.5")
/** Fast: 8 min for a 0.40 DAI tip; Standard: 30 min. */
const TIP = dai("0.4")
const STANDARD_ETA_SECONDS = 30 * 60
const FAST_ETA_SECONDS = 8 * 60
/** What every route takes besides the tip: $0.10, so Fast prices at $0.50. */
const BASE_FEE = dai("0.1")
/** What a swap loses to the pool: 500 DAI lands as 499.15 USDC. */
const SWAP_COST = dai("0.85")
/** What a gas share's second swap adds to the swap relayer's tip. */
const GAS_SWAP_TIP = dai("0.12")
const USD_PER_ETH = 3_000n

type Speed = "ready" | "loading" | "none" | "failed"
type Kind = "direct" | "swap" | "bridge"

/** What the reads say about one address; the fresh verdict and the rating derive from `facts`. */
export interface AddressReads {
  facts: AddressFactsRead
  etherfi: EtherfiAddressVerdict["kind"]
  screening: NonNullable<ScreeningVerdict>["status"]
}

/** The withdrawal the status step shows. */
export interface MockSent {
  plan: WithdrawPlan
  chain: string
  localId?: string
}

/** Where a view starts. Each part is read by the component that owns that state. */
export interface WithdrawSeed {
  /** The flow is open with this entry. */
  entry?: WithdrawFlowEntry
  history?: WithdrawFlowStep[]
  /** The network and coin picker over the step. */
  picker?: boolean
  query?: string
  name?: string
  chosen?: { recipient: Address; name?: string }
  chainId?: number
  coin?: WithdrawalReceiveAsset
  amount?: string
  maxed?: boolean
  /** The field `amount` was typed in; From when unset. */
  side?: "from" | "to"
  gas?: number
  speed?: WithdrawalSpeed
  /** The review's fee changed since the user entered it. */
  feeChanged?: boolean
  stage?: WithdrawStage
  /** The passkey prompt is up. */
  signing?: boolean
  sent?: MockSent
  record?: WithdrawalRecord
  /** Seeded states played in turn, `at` ms after the view opens. */
  journey?: { at: number; signing?: boolean; record?: WithdrawalRecord }[]
}

export interface WithdrawMock {
  name: string
  handle: string
  /** The private balance, atomic DAI. */
  balance: bigint
  saved: SavedL1Wallet[]
  /** The saved wallets' rings, by lowercase address. */
  rated: Map<string, WalletPrivacy>
  routes: BridgeOutChain[]
  /** The reads of each fake address, by lowercase address. */
  reads: Map<string, AddressReads>
  /** The speed offer's node and loader; stable for the mock's life. */
  speedNode: WithdrawalSpeedupNode
  loadSpeed: LoadFasterWithdrawal
  /** Unset once the flow closes, and on `list`. */
  seed?: WithdrawSeed
}

const facts = (extra: Partial<AddressFacts> = {}): AddressFacts => ({
  code: false,
  nonce: 0,
  balance: 0n,
  ensName: null,
  local: null,
  withdrawals: 0,
  localRead: true,
  ...extra,
})

const FACTS = {
  fresh: facts(),
  used: facts({
    nonce: 4,
    balance: parseUnits("0.02", 18),
    local: { kind: "withdrew-before" },
    withdrawals: 2,
  }),
  exposed: facts({ nonce: 9, balance: parseUnits("0.3", 18), local: { kind: "linked-deposit" } }),
  ens: facts({ ensName: ENS_NAME }),
  etherfi: facts({ code: true, nonce: 1 }),
}

const read = (answer: AddressFacts): AddressFactsRead => ({ kind: "read", facts: answer })

const READS = {
  fresh: { facts: read(FACTS.fresh), etherfi: "rejected", screening: "compliant" },
  used: { facts: read(FACTS.used), etherfi: "rejected", screening: "compliant" },
  exposed: { facts: read(FACTS.exposed), etherfi: "rejected", screening: "compliant" },
  ens: { facts: read(FACTS.ens), etherfi: "rejected", screening: "compliant" },
  screened: { facts: read(FACTS.fresh), etherfi: "rejected", screening: "blocked" },
  screenError: { facts: read(FACTS.fresh), etherfi: "rejected", screening: "error" },
  timeout: { facts: { kind: "timeout" }, etherfi: "rejected", screening: "compliant" },
  checking: { facts: { kind: "checking" }, etherfi: "checking", screening: "screening" },
  etherfi: { facts: read(FACTS.etherfi), etherfi: "confirmed", screening: "compliant" },
} satisfies Record<string, AddressReads>

const saved = (name: string, address: Address): SavedL1Wallet => ({
  name,
  address,
  entry: { name, address, addressKind: "ethereum-l1" },
})
const SAVED = [saved("Rainbow", RECIPIENT), saved("Ledger", LEDGER)]
const SAVED_ETHERFI: SavedL1Wallet = {
  name: ETHERFI_CONTACT_NAME,
  address: ETHERFI,
  entry: {
    name: ETHERFI_CONTACT_NAME,
    address: ETHERFI,
    addressKind: "ethereum-l1",
    l1Wallet: { provider: ETHERFI_PROVIDER, provenance: "saved-recipient" },
  },
}

interface MockDef {
  about: string
  group: string
  saved?: boolean
  /** A saved ether.fi Cash address. */
  savedEtherfi?: boolean
  noBridge?: boolean
  /** The recipient's reads; the fresh ones when unset. */
  reads?: keyof typeof READS
  /** What ether.fi says about its own address; confirmed when unset. */
  etherfi?: EtherfiAddressVerdict["kind"]
  speed?: Speed
  /** The private balance in DAI; 1,240.50 when unset. */
  balance?: string
  seed?: (routes: BridgeOutChain[], l1ChainId: number) => WithdrawSeed
}

const RAINBOW = { recipient: RECIPIENT, name: "Rainbow" }
const AT_AMOUNT: WithdrawFlowStep[] = ["address", "amount"]
const AT_GAS: WithdrawFlowStep[] = ["address", "amount", "gas"]
const AT_STATUS: WithdrawFlowStep[] = ["address", "amount", "gas", "review", "status"]

const baseChain = (routes: BridgeOutChain[]) =>
  routes.find((r) => /base/i.test(r.chain.name)) ?? routes[0]

const address =
  (query: string = RECIPIENT, name = "Rainbow"): MockDef["seed"] =>
  () => ({
    entry: {},
    history: ["address"],
    query,
    name,
  })
const etherfi =
  (query: string = ETHERFI): MockDef["seed"] =>
  () => ({
    entry: { start: "etherfi" },
    history: ["etherfi"],
    query,
  })
const amount =
  (extra: WithdrawSeed = {}): MockDef["seed"] =>
  () => ({
    entry: {},
    history: AT_AMOUNT,
    query: RECIPIENT,
    chosen: RAINBOW,
    ...extra,
  })
const bridged =
  (extra: WithdrawSeed = {}): MockDef["seed"] =>
  (routes) => ({
    entry: {},
    history: AT_AMOUNT,
    query: RECIPIENT,
    chosen: RAINBOW,
    chainId: baseChain(routes)?.chain.chainId,
    coin: "USDC",
    amount: "500",
    ...extra,
  })

const quoteFor = (amountOut: bigint, decimals: number, proverTip: bigint): FreshQuote => ({
  relayerTip: dai("0.05"),
  amountOut,
  decimals,
  floorAtomic: BASE_FEE + proverTip,
  proverTip,
})

/** Oxide's bridge-out quote: the escrow tip, the 1% swap floor, then Across's fee. */
function bridgeQuote(amountAtomic: bigint, proverTip: bigint, decimals: number): BridgeOutQuote {
  const relayerTip = dai("0.05")
  const acrossFee = parseUnits("0.05", ACROSS_INPUT_DECIMALS)
  const atFloor =
    ((amountAtomic - proverTip - BASE_FEE - relayerTip) * 9_900n) / 10_000n / ACROSS_INPUT_TO_DAI
  return {
    acrossFee,
    minReceived: (atFloor - acrossFee) * 10n ** BigInt(decimals - ACROSS_INPUT_DECIMALS),
    tip: {
      relayerTip,
      minPayout: dai("0.04"),
      gasUsed: 180_000n,
      maxFeePerGas: 2_000_000_000n,
      usdPerEth: USD_PER_ETH * 10n ** 8n,
      baseFee: 1_500_000_000n,
      priorityFee: 500_000_000n,
    },
  }
}

/** The withdrawal a status view shows: DAI direct, USDC with $5 of gas, or USDC on Base. */
function sentPlan(kind: Kind, routes: BridgeOutChain[], l1ChainId: number): MockSent {
  const base = { recipient: RECIPIENT, name: "Rainbow", proverTip: TIP, speed: "faster" as const }
  if (kind === "direct")
    return {
      chain: "Ethereum",
      plan: {
        ...base,
        chainId: l1ChainId,
        coin: "DAI",
        amountDisplay: "500",
        gasDisplay: "0",
        burnDisplay: "500",
        receivedDisplay: "499.5",
        route: { kind: "direct", quote: quoteFor(dai("500"), DEFAULT_DECIMALS, TIP) },
        fresh: true,
      },
    }
  if (kind === "swap")
    return {
      chain: "Ethereum",
      plan: {
        ...base,
        chainId: l1ChainId,
        coin: "USDC",
        amountDisplay: "500",
        gasDisplay: "5",
        burnDisplay: "505.12",
        receivedDisplay: "498.65",
        route: { kind: "swap", quote: quoteFor(parseUnits("498.65", 6), 6, TIP) },
        fresh: true,
      },
    }
  const route = baseChain(routes)!
  const decimals = bridgeOutDecimals("USDC", route.chain.chainId)
  const quote = bridgeQuote(dai("500"), TIP, decimals)
  return {
    chain: route.chain.name,
    plan: {
      ...base,
      chainId: route.chain.chainId,
      coin: "USDC",
      amountDisplay: "500",
      gasDisplay: "0",
      burnDisplay: "500",
      receivedDisplay: formatUnits(quote.minReceived, decimals),
      route: {
        kind: "bridge",
        choice: { chain: route.chain, token: "USDC", quote },
      },
      fresh: false,
    },
  }
}

/** The store's record for `sent` at `phase`, as the tracker would have written it. */
function sentRecord({ plan }: MockSent, phase: WithdrawalPhase): WithdrawalRecord {
  const start = Date.now() - 4 * 60_000
  const { route } = plan
  const terminal = phase === "done" || phase === "failed" || phase === "recovered"
  return {
    localId: LOCAL_ID,
    recipient: plan.recipient,
    recipientAlias: plan.name,
    recipientProvenance: "saved-recipient",
    amount: plan.burnDisplay,
    rawAmount: dai(plan.burnDisplay).toString(),
    tokenSymbol: "DAI",
    tokenDecimals: DEFAULT_DECIMALS,
    proverTip: plan.proverTip.toString(),
    phase,
    startTime: start,
    ...(phase !== "submitting" && {
      l2TxHash: TX,
      blockNumber: 4_812,
      minedAt: start + 60_000,
      phaseEnteredAt: Date.now() - 45_000,
    }),
    ...(route.kind !== "direct" && { swapOutput: plan.coin, swapEscrow: ESCROW }),
    ...(route.kind === "bridge" && {
      bridgeOut: {
        chainId: plan.chainId,
        chainName: route.choice.chain.name,
        minReceived: route.choice.quote.minReceived.toString(),
        acrossFee: route.choice.quote.acrossFee.toString(),
        nonce: TX,
        recoveryCommitment: TX,
        relayerTip: route.choice.quote.tip.relayerTip.toString(),
      },
    }),
    ...(terminal && { endTime: start + 3 * 60_000 }),
  }
}

const status =
  (kind: Kind, at: { stage?: WithdrawStage; signing?: boolean; phase?: WithdrawalPhase }) =>
  (routes: BridgeOutChain[], l1ChainId: number): WithdrawSeed => {
    const sent = sentPlan(kind, routes, l1ChainId)
    return {
      entry: {},
      history: kind === "swap" ? AT_STATUS : ["address", "amount", "review", "status"],
      query: RECIPIENT,
      chosen: RAINBOW,
      chainId: sent.plan.chainId,
      coin: sent.plan.coin,
      amount: sent.plan.amountDisplay,
      gas: Number(sent.plan.gasDisplay),
      speed: sent.plan.speed,
      stage: at.stage,
      signing: at.signing,
      ...(at.phase
        ? { sent: { ...sent, localId: LOCAL_ID }, record: sentRecord(sent, at.phase) }
        : { sent }),
    }
  }

/** 12.42 DAI to Rainbow on Ethereum with $5 of gas: confirm, prove, release, done. */
const journey: MockDef["seed"] = (routes, l1ChainId) => {
  const direct = sentPlan("direct", routes, l1ChainId)
  const sent: MockSent = {
    ...direct,
    plan: {
      ...direct.plan,
      amountDisplay: "12.42",
      gasDisplay: "5",
      burnDisplay: "17.92",
      receivedDisplay: "12.42",
      etaMinutes: 18,
    },
  }
  return {
    ...status("direct", { stage: "proving", signing: true })(routes, l1ChainId),
    sent,
    journey: [
      { at: 3_500, signing: false },
      { at: 8_000, signing: false, record: sentRecord(sent, "finalizing_l1") },
      { at: 12_000, signing: false, record: sentRecord(sent, "done") },
    ],
  }
}

const MOCKS: Record<string, MockDef> = {
  "landing": { group: "Landing", about: "Banners and New address, no saved wallets" },
  "landing-saved": {
    group: "Landing",
    about: "Two saved wallets with privacy rings",
    saved: true,
    reads: "used",
  },
  "landing-no-bridge": { group: "Landing", about: "No bridge routes", noBridge: true },
  "address": { group: "Address", about: "Empty field", seed: address("", "") },
  "address-fresh": { group: "Address", about: "Resolved, High privacy", seed: address() },
  "address-used": {
    group: "Address",
    about: "Has transactions, Medium privacy",
    reads: "used",
    seed: address(),
  },
  "address-exposed": {
    group: "Address",
    about: "Linked deposit, Exposed",
    reads: "exposed",
    seed: address(),
  },
  "address-ens": {
    group: "Address",
    about: `${ENS_NAME} resolved`,
    reads: "ens",
    seed: address(ENS_NAME, ""),
  },
  "address-screened": {
    group: "Address",
    about: "Screening refuses the address: its message in red, Continue off",
    reads: "screened",
    seed: address(),
  },
  "address-screen-error": {
    group: "Address",
    about: "Screening didn't answer: Couldn't verify, Retry, Continue off",
    reads: "screenError",
    seed: address(),
  },
  "address-timeout": {
    group: "Address",
    about: "The address read timed out: Couldn't verify, Retry, Continue on",
    reads: "timeout",
    seed: address(),
  },
  "address-checking": {
    group: "Address",
    about: "Reads still running",
    reads: "checking",
    seed: address(),
  },
  "etherfi": { group: "ether.fi", about: "Empty field, the three steps", seed: etherfi("") },
  "etherfi-saved": {
    group: "ether.fi",
    about: "The saved ether.fi Cash address with Change",
    savedEtherfi: true,
    seed: etherfi(""),
  },
  "etherfi-confirmed": { group: "ether.fi", about: "Address confirmed", seed: etherfi() },
  "etherfi-account": {
    group: "ether.fi",
    about: "Cash account with no Ethereum deposit yet: confirm it",
    etherfi: "account",
    seed: etherfi(),
  },
  "etherfi-rejected": {
    group: "ether.fi",
    about: "Not an ether.fi address: Continue off",
    etherfi: "rejected",
    seed: etherfi(),
  },
  "etherfi-unknown": {
    group: "ether.fi",
    about: "The check didn't finish: Continue on",
    etherfi: "unknown",
    seed: etherfi(),
  },
  "amount": { group: "Amount", about: "Ethereum, DAI, empty", seed: amount() },
  "amount-typed": {
    group: "Amount",
    about: "500 DAI typed, the quote in",
    seed: amount({ amount: "500" }),
  },
  "amount-swap": {
    group: "Amount",
    about: "500 DAI to USDC on Ethereum",
    seed: amount({ coin: "USDC", amount: "500" }),
  },
  "amount-bridge": {
    group: "Amount",
    about: "500 DAI to USDC on Base, bridge quote in",
    seed: bridged(),
  },
  "amount-etherfi": {
    group: "Amount",
    about: "ether.fi Cash address: USDC or USDT on Ethereum only",
    seed: () => ({
      entry: {},
      history: AT_AMOUNT,
      query: ETHERFI,
      chosen: { recipient: ETHERFI, name: "ether.fi Cash" },
      coin: "USDC",
      amount: "500",
    }),
  },
  "amount-max": {
    group: "Amount",
    about: "MAX: the whole balance, every fee inside it",
    seed: amount({ maxed: true }),
  },
  "amount-to-typed": {
    group: "Amount",
    about: "100 USDC typed in To: From solves to what yields it",
    seed: amount({ coin: "USDC", amount: "100", side: "to" }),
  },
  "amount-fee-floor": {
    group: "Amount",
    about: "0.30 DAI, under the $0.50 fee: To 0, Continue off, a press names the fee",
    seed: amount({ amount: "0.3" }),
  },
  "amount-fast-checking": {
    group: "Amount",
    about: "The speed offer still loading: both cards disabled, checking",
    speed: "loading",
    seed: amount({ amount: "500" }),
  },
  "amount-fast-none": {
    group: "Amount",
    about: "Zero tip: Fast not available, Standard about 30 min",
    speed: "none",
    seed: amount({ amount: "500" }),
  },
  "amount-eta-none": {
    group: "Amount",
    about: "The speed read fails: Fast not available, Standard with no ETA",
    speed: "failed",
    seed: amount({ amount: "500" }),
  },
  "picker": {
    group: "Amount",
    about: "Network and coin picker over the amount",
    seed: amount({ amount: "500", picker: true }),
  },
  "amount-over-balance": {
    group: "Amount",
    about: "2,000 DAI over a 1,240.50 balance",
    seed: amount({ amount: "2000" }),
  },
  "gas": {
    group: "Gas",
    about: "No ETH on the address, $5 default",
    seed: amount({ history: AT_GAS, coin: "USDC", amount: "500" }),
  },
  "gas-has-eth": {
    group: "Gas",
    about: "The address holds ETH, None preselected",
    reads: "used",
    seed: amount({ history: AT_GAS, coin: "USDC", amount: "500", gas: 0 }),
  },
  "gas-short": {
    group: "Gas",
    about: "A 503 DAI balance covers $1 of gas but not $5: $1 preselected",
    balance: "503",
    seed: amount({ history: AT_GAS, coin: "USDC", amount: "500", gas: 1 }),
  },
  "review": {
    group: "Review",
    about: "Ethereum, USDC, $5 gas, Fast",
    seed: amount({
      history: [...AT_GAS, "review"],
      coin: "USDC",
      amount: "500",
    }),
  },
  "review-dai": {
    group: "Review",
    about: "DAI direct, Standard",
    seed: amount({
      history: ["address", "amount", "review"],
      amount: "500",
      speed: "standard",
    }),
  },
  "review-bridge": {
    group: "Review",
    about: "USDC on Base, no gas",
    seed: bridged({ history: ["address", "amount", "review"] }),
  },
  "review-fee-changed": {
    group: "Review",
    about: "Review: the fee changed before confirming",
    seed: amount({
      history: ["address", "amount", "review"],
      amount: "500",
      speed: "standard",
      feeChanged: true,
    }),
  },
  "status-building": {
    group: "Status",
    about: "Building the proof: the keep-open banner",
    seed: status("swap", { stage: "building" }),
  },
  "status-passkey": {
    group: "Status",
    about: "The passkey prompt is up: the Confirm with your passkey chip",
    seed: status("swap", { stage: "proving", signing: true }),
  },
  "status-proving": {
    group: "Status",
    about: "Proving: the keep-open banner",
    seed: status("swap", { stage: "proving" }),
  },
  "status-submitting": {
    group: "Status",
    about: "Sending the proof: the keep-open banner",
    seed: status("swap", { stage: "submitting" }),
  },
  "status-l2-mined": {
    group: "Status",
    about: "Mined on L2: releasing to Ethereum",
    seed: status("swap", { phase: "l2_mined" }),
  },
  "status-awaiting-proven": {
    group: "Status",
    about: "Waiting for the proof: releasing to Ethereum",
    seed: status("swap", { phase: "awaiting_proven" }),
  },
  "status-finalizing": {
    group: "Status",
    about: "Releasing to Ethereum",
    seed: status("swap", { phase: "finalizing_l1" }),
  },
  "status-swapping": {
    group: "Status",
    about: "Swapping to USDC: releasing to Ethereum",
    seed: status("swap", { phase: "swapping" }),
  },
  "withdraw-journey": {
    group: "Status",
    about: "Plays withdrawing (passkey, then proof) → releasing → done",
    seed: journey,
  },
  "status-bridging": {
    group: "Status",
    about: "Bridging: releasing to Base",
    seed: status("bridge", { phase: "bridging" }),
  },
  "done": {
    group: "Done",
    about: "USDC on Ethereum with $5 of gas",
    seed: status("swap", { phase: "done" }),
  },
  "done-bridge": {
    group: "Done",
    about: "USDC on Base",
    seed: status("bridge", { phase: "done" }),
  },
  "done-dai": {
    group: "Done",
    about: "DAI on Ethereum",
    seed: status("direct", { phase: "done" }),
  },
  "failed": {
    group: "Done",
    about: "The withdrawal didn't complete",
    seed: status("direct", { phase: "failed" }),
  },
  "recoverable": {
    group: "Done",
    about: "The swap didn't complete",
    seed: status("swap", { phase: "recoverable" }),
  },
}

/** Every profile route Across serves. */
function mockRoutes(config: WebWalletConfig): BridgeOutChain[] {
  return bridgeOutChains(config, DEMO_OXIDE_TUPLE)
}

/** Answers like the speed estimator after a short wait: Fast, none, never, or a failure. */
function speedLoader(speed: Speed): LoadFasterWithdrawal {
  return async () => {
    if (speed === "loading") return new Promise(() => {})
    await delay(600)
    if (speed === "failed")
      throw new WalletError("withdrawal.failed", "mock: speed estimate unavailable")
    const estimate = {
      epoch: 1,
      checkpointIndex: 3,
      standardEtaSeconds: STANDARD_ETA_SECONDS,
      tippedEtaSeconds: FAST_ETA_SECONDS,
      speedupSeconds: STANDARD_ETA_SECONDS - FAST_ETA_SECONDS,
      worstSpeedupSeconds: STANDARD_ETA_SECONDS - FAST_ETA_SECONDS,
      confidence: "measured",
      pastTipCutoff: false,
    } as unknown as WithdrawalSpeedupEstimate
    return {
      estimate,
      quote: {
        proverTip: speed === "none" ? 0n : TIP,
        gasPriceWei: 2_000_000_000n,
        usdPerEth: USD_PER_ETH * 10n ** 8n,
        subsidy: 0n,
      },
    }
  }
}

const SPEED_NODE = {} as WithdrawalSpeedupNode

/** The page a withdraw mock reads its config from and keeps its state on. */
type WithdrawMockPage = { config: WebWalletConfig; mocks?: Page["mocks"] }

interface WithdrawMockState {
  parsed?: { search: string; mock: WithdrawMock | undefined }
  ended: boolean
}

const withdrawState = (page: WithdrawMockPage) =>
  mockState<WithdrawMockState>(page, "withdraw", () => ({ ended: false }))

/** The mock `/withdraw` was opened with; undefined anywhere else, and outside demo mode. */
export function mockWithdraw(page: WithdrawMockPage): WithdrawMock | undefined {
  if (!import.meta.env.DEV || typeof window === "undefined" || !isDemoMode()) return undefined
  if (window.location.pathname.replace(/\/$/, "") !== "/withdraw") return undefined
  const state = withdrawState(page)
  if (!state) return undefined
  const search = window.location.search
  if (state.parsed?.search !== search) {
    state.ended = false
    state.parsed = { search, mock: parse(search, page.config) }
  }
  const { parsed } = state
  if (state.ended && parsed.mock?.seed) parsed.mock = { ...parsed.mock, seed: undefined }
  return parsed.mock
}

function parse(search: string, config: WebWalletConfig): WithdrawMock | undefined {
  const name = new URLSearchParams(search).get("mock")
  const def = name ? MOCKS[name] : undefined
  if (!name || (!def && name !== "list")) return undefined
  const routes = def?.noBridge ? [] : mockRoutes(config)
  const reads = new Map<string, AddressReads>([
    [RECIPIENT.toLowerCase(), READS[def?.reads ?? "fresh"]],
    [LEDGER.toLowerCase(), READS.fresh],
    [ETHERFI.toLowerCase(), { ...READS.etherfi, etherfi: def?.etherfi ?? "confirmed" }],
  ])
  return {
    name,
    handle: HANDLE,
    balance: def?.balance ? dai(def.balance) : BALANCE,
    saved: [...(def?.saved ? SAVED : []), ...(def?.savedEtherfi ? [SAVED_ETHERFI] : [])],
    rated: new Map(
      def?.saved
        ? [
            [RECIPIENT.toLowerCase(), ratePrivacy(FACTS.used, false)],
            [LEDGER.toLowerCase(), ratePrivacy(FACTS.fresh, false)],
          ]
        : [],
    ),
    routes,
    reads,
    speedNode: SPEED_NODE,
    loadSpeed: speedLoader(def?.speed ?? "ready"),
    seed: def?.seed?.(routes, config.l1ChainId),
  }
}

/** Closing the flow ends the seed: the next open starts the real way, still on the fakes. */
export function endWithdrawMock(page: WithdrawMockPage): void {
  const state = withdrawState(page)
  if (state) state.ended = true
}

/** The mock's balance, read live. */
export const mockBalances = (view: BalanceView, atomic: bigint): BalanceView => ({
  ...view,
  main: { atomic },
  live: true,
  known: true,
})

/** The mock's ENS name resolves to the recipient; anything else is the real lookup. */
export function mockEns(text: string): EnsLookup | undefined {
  return text.toLowerCase() === ENS_NAME
    ? { name: ENS_NAME, state: "found", address: RECIPIENT }
    : undefined
}

/** The screening the reads give `address`, over the real screener. */
export function mockScreened(
  real: ReturnType<typeof useScreenedAddress>,
  address: Address,
  status: AddressReads["screening"],
): ReturnType<typeof useScreenedAddress> {
  return {
    ...real,
    verdict: { address: address.toLowerCase(), status },
    cleared: status === "compliant",
  }
}

/**
 * A route's quote at once: $0.10 plus the tip, $0.12 more with a gas share, and a swap that loses
 * 0.85 DAI at $3,000 an ETH.
 */
export function mockSwapQuote({
  receiveAsset,
  amountAtomic,
  proverTip = 0n,
  daiForGas = 0n,
}: {
  receiveAsset: WithdrawalReceiveAsset
  amountAtomic?: bigint
  proverTip?: bigint
  daiForGas?: bigint
}): WithdrawalQuoteState {
  const direct = receiveAsset === "DAI" && daiForGas === 0n
  const gasTip = daiForGas > 0n ? GAS_SWAP_TIP : 0n
  const floorAtomic = BASE_FEE + proverTip + gasTip
  const fee = direct
    ? {
        withdrawalFee: BASE_FEE - WITHDRAW_RELAYER_TIP,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        swapRelayerTip: 0n,
        proverTip,
        floorAtomic,
      }
    : {
        withdrawalFee: 0n,
        withdrawalRelayerTip: dai("0.05"),
        swapRelayerTip: dai("0.05") + gasTip,
        proverTip,
        floorAtomic,
      }
  if (amountAtomic === undefined || amountAtomic <= 0n) return { status: "ready", fee }
  if (direct)
    return {
      status: "ready",
      fee,
      estimate: { amountOut: amountAtomic, decimals: DEFAULT_DECIMALS },
    }
  const funds = amountAtomic - floorAtomic - daiForGas - SWAP_COST
  if (funds <= 0n) return { status: "ready", fee }
  const gasOut = daiForGas > 0n ? daiForGas / USD_PER_ETH : undefined
  const estimate =
    receiveAsset === "ETH"
      ? { amountOut: funds / USD_PER_ETH, decimals: 18, gasOut }
      : receiveAsset === "DAI"
      ? { amountOut: funds, decimals: DEFAULT_DECIMALS, gasOut }
      : { amountOut: funds / 10n ** 12n, decimals: 6, gasOut }
  return { status: "ready", fee, estimate }
}

/** A bridge-out quote after a short wait: $0.10 plus the tip off the amount. */
export async function mockQuoteBridgeOut(
  _page: unknown,
  args: {
    chainId: number
    token: BridgeOutToken
    amount: bigint
    proverTip?: bigint
  },
): Promise<BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }> {
  const proverTip = args.proverTip ?? 0n
  await delay(500)
  return {
    ...bridgeQuote(args.amount, proverTip, bridgeOutDecimals(args.token, args.chainId)),
    withdrawalFee: BASE_FEE - WITHDRAW_RELAYER_TIP,
    proverTip,
  }
}

/** `/withdraw?mock=list`: a link to every mock. */
export function WithdrawMockList() {
  const groups = Object.entries(MOCKS).reduce<Record<string, [string, MockDef][]>>(
    (acc, entry) => ({ ...acc, [entry[1].group]: [...(acc[entry[1].group] ?? []), entry] }),
    {},
  )
  return (
    <div className="ww-move-landing" style={{ gap: 16 }}>
      <h1>{copy.title}</h1>
      {Object.entries(groups).map(([group, entries]) => (
        <section key={group}>
          <h2 style={{ fontSize: 16, margin: "8px 0" }}>{group}</h2>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            {entries.map(([name, def]) => (
              <li key={name}>
                <Link to={`/withdraw?mock=${name}`} style={{ color: "var(--accent-gold)" }}>
                  {name}
                </Link>{" "}
                <span style={{ color: "var(--text-secondary)" }}>· {def.about}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
