/**
 * Dev-only `/deposit?mock=<view>[&network=<slug|chainId>][&coin=<symbol>]`: opens any view of the
 * deposit flow with fake data, no wallet, address or funds needed. `?mock=list` links every view.
 * Demo mode only (`?demo=fresh` once per tab): it fakes the session, the L1 and the gateway; this
 * module fakes the connected wallet, the saved wallets, the bridge quotes and each view's start.
 *
 * The screen and its sheets read the seed when they mount, so a view starts in its mock state and
 * its controls then run the real handlers against the fakes. Closing the flow ends the seed.
 * `import.meta.env.DEV` is a build-time literal at every call site — production drops this module.
 */
import { memoryStore, useStore, type ReadonlyStore, type Store } from "@obsidion/front-core"
import type { Config } from "wagmi"
import { Link } from "react-router-dom"
import { parseUnits, type Address, type Hex } from "viem"
import type {
  BridgeInProvider,
  BridgeInQuote,
  BridgeInRecord,
  SIPADepositPhase,
  SipaDeposit,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../config/env"
import type { Page } from "../app/sessionDeps"
import { showReportableError } from "../errors/errorModal"
import { isDemoMode } from "./demoFlag"
import type { DepositFlowStep, DepositIntent } from "../features/deposit/DepositFlow/DepositFlow"
import type {
  CarriedAmount,
  SentDeposit,
} from "../features/deposit/DepositFromWalletModal/DepositFromWalletModal"
import { profileBridge, tokenAddress } from "../features/deposit/bridgeChains"
import type { useL1Wallet } from "../session/l1Wallet"
import {
  settlementDecimals,
  type DepositTokenOption,
  type DepositTokens,
} from "../features/sipa/loadDepositFacts"
import type { DepositStage } from "../features/deposit/sipaAddresses"
import type { LimitsTopic } from "../features/limits/aboutLimitsView"
import type { SavedL1Wallet } from "../session/savedL1Wallets"

type L1Wallet = ReturnType<typeof useL1Wallet>

const ACCOUNT = "0x7b3E4f19A2c08D5e61B7a9C3f0E28d4b5A61d9F0" as Hex
export const SIPA = "0x51a0de905170000000000000000000000000d0e5" as Address
const TX = `0x${"7e".repeat(32)}` as Hex
const HANDLE = "brave-otter-42"

const saved = (name: string, address: Address): SavedL1Wallet => ({
  name,
  address,
  entry: { name, address, addressKind: "ethereum-l1" },
})
const SAVED = [
  saved("Ledger", "0x2F91c6E0b8D47a3F5e2C19B0d6A8e7F43b1Da4C3"),
  saved("Rabby", "0x9d4C21aB7E06f3D85c9A1e4B2f7D0c6E38a5b1E7"),
]

/** Origin-chain decimals by symbol, as the demo profile's tokens have them. */
const DECIMALS: Record<string, number> = { USDC: 6, USDT: 6, DAI: 18 }
export const decimalsOf = (symbol: string) => DECIMALS[symbol] ?? 18
/** Every bridge-in lands as DAI. */
const LANDING_DECIMALS = 18
/** The fake bridge takes 0.1%: $0.50 on 500. */
const BRIDGE_FEE_PER_MILLE = 1n

type FundPhase = "form" | "ready" | "switching" | "depositing"
type AddressPhase =
  | "creating"
  | "capped"
  | "ready"
  | "waiting"
  | "read-error"
  | "spotted"
  | "arrived"
  | "over-limit"

/** Where a view starts. Each part is read by the component that owns that state. */
export interface DepositSeed {
  /** The deposit modal is open for `intent`, from a saved wallet when set. */
  entry?: { intent?: DepositIntent; saved?: SavedL1Wallet }
  flow?: DepositFlowStep[]
  address?: AddressPhase
  aboutLimits?: LimitsTopic
  /** A desktop send that may still land holds new deposits. */
  held?: boolean
  amount?: CarriedAmount
  fund?: { phase: FundPhase; stage?: DepositStage; note?: string; feeChanged?: boolean }
  /** The sent deposit's phase on Ethereum. */
  sent?: SIPADepositPhase
  /** Plays the sent deposit from funding to sweeping at 4s to claimed at 10s. */
  sentJourney?: boolean
  /** Minutes from spotted or sent to credited. */
  arrivalMinutes?: number
  bridge?: {
    step: "amount" | "progress" | "status"
    sending?: boolean
    record?: BridgeInRecord
    /** The status view's ETA: the quote's fill and the Ethereum deposit, in minutes. */
    fillMinutes?: number
    depositMinutes?: number
    /** The seeded claim state: the deposit the bridge paid is in the private balance. */
    landed?: boolean
    /** Plays the record from pending to filled to landed on a timer. */
    journey?: boolean
    /** The origin wallet's balance, and its decimals. */
    balance: bigint
    decimals: number
  }
  switching?: boolean
  /** The reportable error a failure raises. */
  error?: { context: string; text: string }
}

export interface DepositMock {
  name: string
  handle: string
  /** The fake wallet starts connected. */
  connected: boolean
  saved: SavedL1Wallet[]
  /** Network and coin from `&network=` and `&coin=`, else the mock's. */
  origin: { chainId: number; symbol?: string }
  /** Unset once the flow closes, and on `list`. */
  seed?: DepositSeed
}

interface MockDef {
  about: string
  group: string
  connected?: boolean
  saved?: boolean
  /** The default origin: `bridge` is the first bridge chain, else the L1. */
  bridge?: boolean
  /** The origin coin unless `&coin=` names one; USDC otherwise. */
  coin?: string
  seed?: Omit<DepositSeed, "bridge"> & {
    bridge?: {
      step: "amount" | "progress" | "status"
      sending?: boolean
      status?: BridgeStatus
      eta?: boolean
      landed?: boolean
      journey?: boolean
    }
  }
}
export type BridgeStatus = BridgeInRecord["status"]

const ARRIVAL_MINUTES = 2
const FROM_500: CarriedAmount = { amount: "500", side: "from" }
const ADDRESS_FLOW: DepositFlowStep[] = ["pick", "privacy"]
const PICK: DepositFlowStep[] = ["pick"]
const METHOD: DepositFlowStep[] = ["pick", "method"]
const fund = (fund: DepositSeed["fund"], extra: MockDef["seed"] = {}): MockDef["seed"] => ({
  entry: { intent: "wallet" },
  flow: PICK,
  amount: FROM_500,
  fund,
  ...extra,
})
const sent = (phase: SIPADepositPhase, journey?: boolean): MockDef["seed"] => ({
  entry: { intent: "wallet" },
  flow: PICK,
  sent: phase,
  sentJourney: journey,
  arrivalMinutes: ARRIVAL_MINUTES,
})
const address = (phase: AddressPhase): MockDef["seed"] => ({
  entry: { intent: "address" },
  flow: ADDRESS_FLOW,
  address: phase,
  ...((phase === "spotted" || phase === "arrived") && { arrivalMinutes: ARRIVAL_MINUTES }),
})
const bridge = (
  step: "amount" | "progress" | "status",
  extra: {
    sending?: boolean
    status?: BridgeStatus
    error?: string
    eta?: boolean
    landed?: boolean
    journey?: boolean
  } = {},
): MockDef["seed"] => ({
  entry: { intent: "wallet" },
  flow: PICK,
  amount: FROM_500,
  bridge: {
    step,
    sending: extra.sending,
    status: extra.status,
    eta: extra.eta,
    landed: extra.landed,
    journey: extra.journey,
  },
  ...(extra.error && { error: { context: "deposit:bridge-in", text: extra.error } }),
})

const MOCKS: Record<string, MockDef> = {
  "landing-empty": { group: "Landing", about: "New address only, no saved wallets" },
  "landing-saved": {
    group: "Landing",
    about: "New address and two saved wallets",
    saved: true,
  },
  "landing-held": {
    group: "Landing",
    about: "Deposits paused: a browser-wallet send may still land",
    seed: { held: true },
  },
  "picker": {
    group: "Flow steps",
    about: "Network and coin picker, the bridge chain preselected",
    seed: { entry: { intent: "bridge" }, flow: PICK },
  },
  "method": {
    group: "Flow steps",
    about: "Address or wallet (try &network=base: address is Ethereum only)",
    seed: { entry: { intent: "bridge" }, flow: METHOD },
  },
  "privacy": {
    group: "Flow steps",
    about: "Privacy notice with minimum, fee and limit",
    seed: { entry: { intent: "address" }, flow: ADDRESS_FLOW },
  },
  "about-limits": {
    group: "Flow steps",
    about: "About limits sheet over the privacy step",
    seed: { entry: { intent: "address" }, flow: ADDRESS_FLOW, aboutLimits: "limit" },
  },
  "about-capacity": {
    group: "Flow steps",
    about: "About network capacity sheet over the privacy step",
    seed: { entry: { intent: "address" }, flow: ADDRESS_FLOW, aboutLimits: "capacity" },
  },
  "address-creating": {
    group: "Deposit address",
    about: "Creating your address",
    seed: address("creating"),
  },
  "address-capped": {
    group: "Deposit address",
    about: "Creating, held by addresses still publishing",
    seed: address("capped"),
  },
  "address": { group: "Deposit address", about: "Address and QR to copy", seed: address("ready") },
  "address-waiting": {
    group: "Deposit address",
    about: "Copied, waiting for the deposit",
    seed: address("waiting"),
  },
  "address-read-error": {
    group: "Deposit address",
    about: "Waiting, the last balance read failed",
    seed: address("read-error"),
  },
  "address-spotted": {
    group: "Deposit address",
    about: "500 USDC spotted",
    seed: address("spotted"),
  },
  "address-arrived": {
    group: "Deposit address",
    about: "Arrived in the private funds",
    seed: address("arrived"),
  },
  "address-over-limit": {
    group: "Deposit address",
    about: "Spotted over the deposit limit",
    seed: address("over-limit"),
  },
  "send-eth": {
    group: "Send from wallet (Ethereum)",
    about: "Amount: 500 USDC from MetaMask",
    connected: true,
    seed: fund({ phase: "form" }),
  },
  "send-eth-over-limit": {
    group: "Send from wallet (Ethereum)",
    about: "Amount over the deposit limit",
    connected: true,
    seed: fund({ phase: "form" }, { amount: { amount: "6000", side: "from" } }),
  },
  "send-eth-fee-changed": {
    group: "Send from wallet (Ethereum)",
    about: "Review: the fee changed before sending",
    connected: true,
    seed: fund({ phase: "ready", feeChanged: true }),
  },
  "send-eth-review": {
    group: "Send from wallet (Ethereum)",
    about: "Review, ready to send",
    connected: true,
    seed: fund({ phase: "ready" }),
  },
  "send-eth-approving": {
    group: "Send from wallet (Ethereum)",
    about: "Approve the transfer in your wallet",
    connected: true,
    seed: fund({ phase: "depositing", stage: "sending" }),
  },
  "send-eth-switching": {
    group: "Send from wallet (Ethereum)",
    about: "Switch to Ethereum in your wallet",
    connected: true,
    seed: fund({ phase: "switching" }),
  },
  "send-eth-failed": {
    group: "Send from wallet (Ethereum)",
    about: "The transfer failed: error over the review",
    connected: true,
    seed: fund(
      { phase: "ready" },
      {
        error: {
          context: "deposit:send",
          text: "The transfer reverted on Ethereum: transfer amount exceeds balance.",
        },
      },
    ),
  },
  "waiting-eth": {
    group: "Send from wallet (Ethereum)",
    about: "Sent, confirming on Ethereum",
    connected: true,
    seed: sent("funding"),
  },
  "arrived-eth": {
    group: "Send from wallet (Ethereum)",
    about: "Confirmed, arriving in the private funds",
    connected: true,
    seed: sent("sweeping"),
  },
  "landed-eth": {
    group: "Send from wallet (Ethereum)",
    about: "In the private funds",
    connected: true,
    seed: sent("claimed"),
  },
  "sent-journey": {
    group: "Send from wallet (Ethereum)",
    about: "Sent, confirms at 4s, arrives at 10s",
    connected: true,
    seed: sent("funding", true),
  },
  "deposit-failed": {
    group: "Send from wallet (Ethereum)",
    about: "Failed deposit: status with an Activity link",
    connected: true,
    seed: sent("failed"),
  },
  "deposit-recoverable": {
    group: "Send from wallet (Ethereum)",
    about: "Recoverable deposit: detail sheet with Recover",
    connected: true,
    seed: sent("recoverable"),
  },
  "bridge-in": {
    group: "Bridge in",
    about: "Amount: 500 USDC on Base",
    connected: true,
    bridge: true,
    seed: bridge("amount"),
  },
  "bridge-review": {
    group: "Bridge in",
    about: "Review before approving",
    connected: true,
    bridge: true,
    seed: bridge("progress"),
  },
  "bridging-approving": {
    group: "Bridge in",
    about: "Approve the bridge in your wallet",
    connected: true,
    bridge: true,
    seed: bridge("progress", { sending: true }),
  },
  "bridging-failed": {
    group: "Bridge in",
    about: "The bridge call failed: error over the review",
    connected: true,
    bridge: true,
    seed: bridge("progress", { error: "The bridge transaction reverted on Base." }),
  },
  "bridging": {
    group: "Bridge in",
    about: "Bridging: the coin flips with its chain",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "pending", eta: true }),
  },
  "bridged": {
    group: "Bridge in",
    about: "Filled on Ethereum, arriving in the private funds",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "filled", eta: true }),
  },
  "bridge-arrived": {
    group: "Bridge in",
    about: "In the private funds",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "filled", landed: true }),
  },
  "bridge-journey": {
    group: "Bridge in",
    about: "Plays bridging → arriving → arrived",
    coin: "DAI",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "pending", eta: true, journey: true }),
  },
  "bridge-refunded": {
    group: "Bridge in",
    about: "Refunded on the origin chain",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "refunded" }),
  },
  "bridge-expired": {
    group: "Bridge in",
    about: "Expired before it filled",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "expired" }),
  },
  "bridge-not-sent": {
    group: "Bridge in",
    about: "The bridge call never went through",
    connected: true,
    bridge: true,
    seed: bridge("status", { status: "failed" }),
  },
  "switch-account": {
    group: "Bridge in",
    about: "Saved Ledger is not the connected account",
    connected: true,
    saved: true,
    bridge: true,
    seed: { entry: { intent: "wallet", saved: SAVED[0] }, flow: PICK, switching: true },
  },
}

/** The page config a mock reads. */
export type MockConfig = Pick<WebWalletConfig, "l1ChainId" | "bridge">

/** The page a mock reads its config from and keeps its state on. */
export type MockPage = { config: MockConfig; mocks?: Page["mocks"] }

/** `key`'s state on a demo page, built on first read; undefined on any other page. */
export function mockState<T>(page: MockPage, key: string, build: () => T): T | undefined {
  if (!page.mocks) return undefined
  return (page.mocks[key] ??= build()) as T
}

interface DepositMockState {
  parsed?: { search: string; mock: DepositMock | undefined }
  ended: boolean
  errorShown: boolean
  /** One object per sent deposit and phase, as a store's. */
  sentRecord?: SipaDeposit
  /** When the sent journey's record was first read. */
  journeyFrom?: number
  connected: Store<boolean | undefined>
  bridgeIn?: BridgeInProvider
}

const depositState = (page: MockPage) =>
  mockState<DepositMockState>(page, "deposit", () => ({
    ended: false,
    errorShown: false,
    connected: memoryStore<boolean | undefined>(undefined),
  }))

const NOT_CONNECTED = memoryStore<boolean | undefined>(undefined).readonly
/** A clock that never ticks, read where no journey plays. */
const STILL = memoryStore(0).readonly

/** `ethereum`, `l1` or the L1's id; a bridge chain's name or id. */
export function chainFor(network: string | null, bridged: boolean, config: MockConfig): number {
  const l1 = config.l1ChainId
  const chains = profileBridge(config)?.chains ?? []
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "")
  if (network) {
    if (["ethereum", "l1", "mainnet", String(l1)].includes(slug(network))) return l1
    const match = chains.find(
      (c) => String(c.chainId) === network || slug(c.name).startsWith(slug(network)),
    )
    if (match) return match.chainId
  }
  return bridged ? chains[0]?.chainId ?? l1 : l1
}

/** A sent bridge-in at `status`; 500 in, 499.5 DAI out unless `amounts` says otherwise. */
export function mockBridgeRecord(
  chainId: number,
  symbol: string,
  status: BridgeStatus,
  amounts = { input: "500", output: "499.5", fee: "0.5" },
): BridgeInRecord {
  const unit = (amount: string, decimals: number) => parseUnits(amount, decimals).toString()
  const decimals = decimalsOf(symbol)
  const start = Date.now() - 90_000
  return {
    originTxHash: TX,
    originChainId: chainId,
    depositor: ACCOUNT,
    recipient: SIPA,
    symbol,
    inputAmount: unit(amounts.input, decimals),
    outputAmount: unit(amounts.output, LANDING_DECIMALS),
    fee: unit(amounts.fee, decimals),
    status,
    startTime: start,
    ...(status !== "pending" && { endTime: start + 60_000 }),
  }
}

/** The mock `/deposit` was opened with; undefined anywhere else, and outside demo mode, whose fake
 *  L1, gateway and bridge keep every control off the network. */
export function mockDeposit(page: MockPage): DepositMock | undefined {
  if (!import.meta.env.DEV || typeof window === "undefined" || !isDemoMode()) return undefined
  if (window.location.pathname.replace(/\/$/, "") !== "/deposit") return undefined
  const state = depositState(page)
  if (!state) return undefined
  const search = window.location.search
  if (state.parsed?.search !== search) {
    // Another mock starts fresh, as on a page load.
    state.ended = state.errorShown = false
    state.sentRecord = state.journeyFrom = undefined
    state.connected = memoryStore<boolean | undefined>(undefined)
    state.parsed = { search, mock: parse(search, page.config) }
  }
  const { parsed } = state
  if (state.ended && parsed.mock?.seed) parsed.mock = { ...parsed.mock, seed: undefined }
  return parsed.mock
}

function parse(search: string, config: MockConfig): DepositMock | undefined {
  const q = new URLSearchParams(search)
  const name = q.get("mock")
  if (name === "list")
    return {
      name,
      handle: HANDLE,
      connected: false,
      saved: [],
      origin: { chainId: config.l1ChainId },
    }
  const def = name ? MOCKS[name] : undefined
  if (!name || !def) return undefined
  const chainId = chainFor(q.get("network"), !!def.bridge, config)
  const symbol = q.get("coin")?.toUpperCase() ?? def.coin ?? "USDC"
  const { bridge: step, ...rest } = def.seed ?? {}
  const seed: DepositSeed | undefined = def.seed && {
    ...rest,
    ...(step && {
      bridge: {
        step: step.step,
        sending: step.sending,
        record: step.status && mockBridgeRecord(chainId, symbol, step.status),
        ...(step.eta && { fillMinutes: 7, depositMinutes: 2 }),
        landed: step.landed,
        journey: step.journey,
        balance: parseUnits("1240", decimalsOf(symbol)),
        decimals: decimalsOf(symbol),
      },
    }),
  }
  return {
    name,
    handle: HANDLE,
    connected: !!def.connected,
    saved: def.saved ? SAVED : [],
    origin: { chainId, symbol },
    seed,
  }
}

/** Closing the flow ends the seed: the next open starts the real way, still on the fakes. */
export function endDepositMock(page: MockPage): void {
  const state = depositState(page)
  if (state) state.ended = true
}

/** The seeded failure's error modal, once per page load. */
export function showMockError(page: MockPage, mock: DepositMock | undefined): void {
  const error = mock?.seed?.error
  const state = depositState(page)
  if (!error || !state || state.errorShown) return
  state.errorShown = true
  showReportableError(new Error(error.text), error.context)
}

/** The balance the address sheet spots. */
export function mockFunded(mock: DepositMock | undefined, token: DepositTokenOption) {
  const phase = mock?.seed?.address
  if (phase !== "spotted" && phase !== "arrived" && phase !== "over-limit") return undefined
  return parseUnits(phase === "over-limit" ? "25000" : "500", token.decimals)
}

/** The broadcast the sent-deposit mocks start from. */
export function mockSent(token: DepositTokenOption): SentDeposit {
  return {
    address: SIPA,
    txHash: TX,
    amount: "500",
    tokenSymbol: token.symbol,
    tokenAddress: token.address,
    tokenDecimals: token.decimals,
    walletName: "MetaMask",
    walletAddress: ACCOUNT,
  }
}

/** The wall time a sent journey reads; it ticks only while one plays. */
export function useMockSentClock(
  page: { seconds: ReadonlyStore<number> },
  mock: DepositMock | undefined,
): number {
  return useStore(mock?.seed?.sentJourney ? page.seconds : STILL)
}

/** The seeded phase, or the journey's at `now`. */
function sentPhase(state: DepositMockState, seed: DepositSeed, now: number) {
  if (!seed.sentJourney) return seed.sent
  state.journeyFrom ??= now
  const elapsed = now - state.journeyFrom
  return elapsed >= 10_000 ? "claimed" : elapsed >= 4_000 ? "sweeping" : "funding"
}

/**
 * The store's record for a mocked sent deposit, at the seeded phase or the journey's at `now`, or
 * for an address whose deposit arrived; one object per phase, as a store's.
 */
export function mockSentRecord(
  page: MockPage,
  mock: DepositMock | undefined,
  sent: SentDeposit,
  tokens: DepositTokens,
  l1ChainId: number,
  now: number,
): SipaDeposit | undefined {
  const state = depositState(page)
  const seed = mock?.seed
  const phase =
    state &&
    seed &&
    (seed.address === "arrived" ? "claimed" : seed.sent && sentPhase(state, seed, now))
  if (!phase || !state) return undefined
  const { sentRecord } = state
  if (
    sentRecord &&
    sentRecord.phase === phase &&
    sentRecord.sipaAddress === sent.address &&
    sentRecord.tokenAddress === sent.tokenAddress
  )
    return sentRecord
  // A record's amounts are in the token it settles in.
  const decimals = settlementDecimals(tokens, sent.tokenAddress) ?? sent.tokenDecimals
  const start = Date.now() - 4 * 60_000
  const fee = parseUnits("0.85", decimals)
  const gross = parseUnits(sent.amount, decimals)
  state.sentRecord = {
    sipaAddress: sent.address,
    phase,
    amount: sent.amount,
    fee: fee.toString(),
    ...(phase !== "funding" && { netAmount: (gross - fee).toString() }),
    tokenSymbol: sent.tokenSymbol,
    fundingTokenSymbol: sent.tokenSymbol,
    tokenAddress: sent.tokenAddress,
    tokenDecimals: sent.tokenDecimals,
    l1ChainId,
    startTime: start,
    fundingTxHash: sent.txHash,
    fundingFromAddress: ACCOUNT,
    walletName: sent.walletName,
    walletAddress: sent.walletAddress,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: `0x${"0b".repeat(32)}`,
    recipientHash: `0x${"0c".repeat(32)}`,
    recoveryAddress: ACCOUNT,
    ...(["claimed", "failed", "recovered"].includes(phase) && { endTime: start + 3 * 60_000 }),
    ...(phase === "claimed" && { claimedInboxIndexes: ["0"] }),
    ...(phase === "failed" && { error: "The sweep reverted on Ethereum." }),
  }
  return state.sentRecord
}

/**
 * A fake connected wallet for the mock, MetaMask · 0x7b3E…d9F0, over the page's wagmi config;
 * undefined without a mock.
 */
export function useMockL1(
  page: MockPage,
  mock: { connected: boolean } | undefined,
  expectedChainId: number,
  wagmi: Config,
) {
  const connected = depositState(page)?.connected
  const on = useStore(connected ?? NOT_CONNECTED) ?? !!mock?.connected
  if (!mock || !connected) return undefined
  const setConnected = (next: boolean) => connected.set(next)
  const connect = async () => setConnected(true)
  const wallet: L1Wallet = {
    account: on ? ACCOUNT : null,
    accounts: on ? [ACCOUNT] : [],
    chainId: on ? expectedChainId : null,
    walletName: on ? "MetaMask" : null,
    connecting: false,
    wrongChain: false,
    connect,
    pickerOpen: false,
    connectAnother: connect,
    disconnect: () => setConnected(false),
    switchNetwork: async () => true,
    selectAccount: () => {},
    switchAccount: async () => {},
    wagmi,
  }
  return wallet
}

/** Quotes at 0.1% with each token's decimals; never sees a bridge call, so nothing fills. */
export function mockBridgeIn(page: MockPage): BridgeInProvider {
  const state = depositState(page)
  if (state?.bridgeIn) return state.bridgeIn
  const decimals = new Map<string, number>()
  for (const chain of profileBridge(page.config)?.chains ?? [])
    for (const token of chain.in) {
      const address = tokenAddress(token)
      if (address) decimals.set(address.toLowerCase(), decimalsOf(token.symbol))
    }
  const scale = (amount: bigint, from: number, to: number) =>
    to >= from ? amount * 10n ** BigInt(to - from) : amount / 10n ** BigInt(from - to)
  const bridgeIn: BridgeInProvider = {
    quote: async (request): Promise<BridgeInQuote> => {
      const inDecimals = decimals.get(request.inputToken.toLowerCase()) ?? 18
      const outDecimals = decimals.get(request.outputToken.toLowerCase()) ?? LANDING_DECIMALS
      const outAsIn = request.outputAmount
        ? scale(request.outputAmount, outDecimals, inDecimals)
        : undefined
      const inputAmount = request.inputAmount ?? (outAsIn! * (1000n + BRIDGE_FEE_PER_MILLE)) / 1000n
      const fee = outAsIn !== undefined ? inputAmount - outAsIn : inputAmount / 1000n
      return {
        inputAmount,
        maxInputAmount: inputAmount,
        outputAmount: request.outputAmount ?? scale(inputAmount - fee, inDecimals, outDecimals),
        fee,
        fillSeconds: 420,
        expiresAt: Date.now() + 5 * 60_000,
        txs: [],
      }
    },
    status: async () => undefined,
  }
  if (state) state.bridgeIn = bridgeIn
  return bridgeIn
}

/** `/deposit?mock=list`: a link to every mock. */
export function DepositMockList() {
  const groups = Object.entries(MOCKS).reduce<Record<string, [string, MockDef][]>>(
    (acc, entry) => ({ ...acc, [entry[1].group]: [...(acc[entry[1].group] ?? []), entry] }),
    {},
  )
  return (
    <div className="ww-move-landing" style={{ gap: 16 }}>
      <h1>Deposit mocks{/* // debt-check-ignore: dev mock list, never shipped */}</h1>
      <p style={{ color: "var(--text-secondary)" }}>
        Add <code>&amp;network=base|arbitrum|optimism|ethereum</code> or
        {/* // debt-check-ignore: dev mock list, never shipped */} <code>&amp;coin=USDT</code> to
        any link.
      </p>
      {Object.entries(groups).map(([group, entries]) => (
        <section key={group}>
          <h2 style={{ fontSize: 16, margin: "8px 0" }}>{group}</h2>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            {entries.map(([name, def]) => (
              <li key={name}>
                <Link to={`/deposit?mock=${name}`} style={{ color: "var(--accent-gold)" }}>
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
