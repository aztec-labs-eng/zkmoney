/** A bridge-in sheet's flow over a fake provider, wallet client and origin chain, for its tests. */
import { vi } from "vitest"
import type { Address, Hex } from "viem"
import { createPace } from "@obsidion/core/cadence"
import {
  admitDeposit,
  bridgeInTracker,
  createBridgeIns,
  createContacts,
  memoryBackend,
  memoryStore,
  NOMINAL_USD_VALUATION,
  openDatabase,
  queries,
  startRuntime,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type BridgeIns,
  type L1WalletView,
  type OriginChain,
  type Runtime,
} from "@obsidion/front-core"
import {
  openBridgeInFlow,
  type BridgeInDeps,
  type BridgeInSend,
} from "@obsidion/wallet-features/flows/deposit/bridgeInFlow"
import {
  bridgeInStart,
  bridgeQuoteKey,
} from "@obsidion/wallet-features/flows/deposit/bridgeInTransition"
import { selectQuote } from "@obsidion/wallet-features/flows/deposit/bridgeInQuoteView"
import { ALLOWANCE_POLL_MS } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { testQuery } from "./query"
import { testPlatform } from "./page"

export const ACCOUNT = `0x${"a1".repeat(20)}` as Address
export const FRESH = `0x${"f0".repeat(20)}` as Address
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address
export const L1_DAI = `0x${"da".repeat(20)}` as Address
export const L1_USDC = `0x${"c1".repeat(20)}` as Address
export const SPOKE_POOL = `0x${"b5".repeat(20)}` as Address
export const APPROVE = `0x${"01".repeat(32)}` as Hex
export const DEPOSIT = `0x${"02".repeat(32)}` as Hex
export const NONCE = 7

/** Across's shape: 0.5 USDC of fee, the rest lands as USDC. */
export const priced = async (request: BridgeInQuoteRequest): Promise<BridgeInQuote> => {
  const input = request.inputAmount ?? request.outputAmount! + 500_000n
  const output = request.outputAmount ?? input - 500_000n
  return {
    inputAmount: input,
    maxInputAmount: input,
    outputAmount: output,
    expectedOutputAmount: output,
    fee: 500_000n,
    fillSeconds: 10,
    expiresAt: 60_000,
    txs: [
      { chainId: 8453, to: BASE_USDC, data: "0xa0" as Hex },
      { chainId: 8453, to: SPOKE_POOL, data: "0xb0" as Hex },
    ],
  }
}

export const request = (amount: { inputAmount: bigint } | { outputAmount: bigint }) =>
  ({
    originChainId: 8453,
    inputToken: BASE_USDC,
    destinationChainId: 1,
    outputToken: L1_USDC,
    outputSymbol: "USDC",
    depositor: ACCOUNT,
    recipient: ACCOUNT,
    ...amount,
  } as BridgeInQuoteRequest)

/** The portal's answer for a quote: at most 25 USDC is credited per deposit. */
export const admit = (quote: BridgeInQuote) =>
  admitDeposit(
    {
      token: { symbol: "USDC", decimals: 6, settlesIn: L1_USDC, swapped: false },
      depositFeeAtomic: 400_000n,
      minimumAtomic: 1_000_000n,
      txAmountCap: 25_000_000n,
    },
    {
      landedAtomic: quote.expectedOutputAmount,
      gross: { atomic: quote.inputAmount, decimals: 6, valuation: NOMINAL_USD_VALUATION },
    },
  )
export const DEPOSIT_FEE = { shown: "0.4", row: L1_DAI }

/** What a test's fakes hold now: the provider, the wallet's sends, and the approval's fate. */
export interface BridgeInFakes {
  provider: (r: BridgeInQuoteRequest) => Promise<BridgeInQuote>
  sent: { to: string; data: string }[]
  approval: "success" | "reverted"
  waited: string[]
  /** What the wallet answers for the bridge call in place of its hash, when set. */
  answer?: Promise<Hex>
  /** What the wallet answers for the first approval in place of its hash, when set. */
  approvalAnswer?: Promise<Hex>
  /** The depositor's allowance the origin chain shows; none when unset. */
  allowance?: bigint
}

export function bridgeInWorld(
  fakes: () => BridgeInFakes,
  {
    markSent,
    allowances,
  }: {
    markSent?: BridgeIns["markSent"]
    /** Another page's allowance reads, to share their cache. */
    allowances?: BridgeInDeps["allowance"]
  } = {},
) {
  const db = openDatabase(memoryBackend())
  const store = createBridgeIns({ db })
  let listening = 0
  const list: BridgeIns["list"] = {
    get: () => store.list.get(),
    subscribe(listener) {
      listening++
      const off = store.list.subscribe(listener)
      return () => {
        listening--
        off()
      }
    },
  }
  const bridgeIns = { ...store, list, markSent: vi.fn(markSent ?? store.markSent) }
  const contacts = createContacts({ db, now: () => 1 })
  const view = memoryStore<L1WalletView>({
    account: ACCOUNT,
    accounts: [ACCOUNT],
    chainId: 8453,
    walletName: "Rabby",
    connecting: false,
    pickerOpen: false,
  })
  const quote = testQuery()<[BridgeInQuoteRequest], BridgeInQuote>("bridgeInQuote", {
    load: (r) => fakes().provider(r),
    stale: 0,
  })
  const report = vi.fn()
  const onSent = vi.fn()
  const track = vi.fn()
  const clients = vi.fn(async () => ({
    account: ACCOUNT,
    chain: { id: 8453 } as never,
    walletClient: {
      sendTransaction: async (tx: { to: string; data: string }) => {
        const { sent, answer, approvalAnswer } = fakes()
        sent.push(tx)
        if (sent.length === 1 && approvalAnswer) return approvalAnswer
        if (sent.length > 1 && answer) return answer
        return sent.length === 1 ? APPROVE : DEPOSIT
      },
    } as never,
  }))
  /** The origin chain's allowance reads; each poll of a watched one waits for `pace.wake()`. */
  const readContract = vi.fn(
    async (_: { address: Address; functionName: string; args: unknown[] }) =>
      fakes().allowance ?? 0n,
  )
  const pace = createPace({ signalled: true })
  const allowance =
    allowances ??
    queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() })<
      [number, Address, Address, Address],
      bigint
    >("originAllowance", {
      load: (_, token, owner, spender) =>
        readContract({ address: token, functionName: "allowance", args: [owner, spender] }),
      poll: ALLOWANCE_POLL_MS,
    })
  const flow = openBridgeInFlow(
    {
      l1Wallet: { view: view.readonly, clients },
      platform: testPlatform(),
      quote,
      depositFee: async () => "0.4",
      reader: () => ({
        waitForTransactionReceipt: (async ({ hash }: { hash: Hex }) => {
          fakes().waited.push(hash)
          return { status: fakes().approval }
        }) as never,
        getTransactionCount: (async () => NONCE) as never,
      }),
      allowance,
      bridgeIns,
      contacts,
      track,
      now: () => 1_000,
      initial: bridgeInStart(undefined, { chain: 8453, token: "USDC" }),
      report,
    },
    () => ({ onSent }),
  )
  const sheet = new AbortController()
  flow.start(sheet.signal)
  const saved = async () => (await store.all())[0]
  return {
    ...{ flow, store, bridgeIns, contacts, view, report, onSent, track, saved, clients, sheet },
    readContract,
    pace,
    allowance,
    /** How many reads of the saved bridge-ins are still subscribed. */
    listening: () => listening,
  }
}

export type BridgeInWorld = ReturnType<typeof bridgeInWorld>

/** The session's bridge-in tracker over `store` and `origin`; the call wakes one pass. */
export function bridgeInTracking(runtimes: Runtime[], store: BridgeIns, origin: OriginChain) {
  const tracked = bridgeInTracker({ store, provider: () => undefined, origin, now: () => 2_000 })
  const runtime = startRuntime([tracked], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => false },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  return () => runtime.wake(tracked)
}

/** Reviews `r` as the lookup reads it, then sends the review. */
export async function reviewAndSend(
  { flow }: BridgeInWorld,
  r: BridgeInQuoteRequest,
  more: Partial<BridgeInSend> = {},
) {
  await flow.quote(r).read()
  await flow.review({ request: r, fresh: false, fixed: !!more.fixed })
  const shown = selectQuote(flow.state.get(), bridgeQuoteKey(r))!.answer!
  await flow.send({
    cleared: true,
    key: bridgeQuoteKey(r),
    reviewed: shown,
    request: r,
    fixed: false,
    recipient: async () => FRESH,
    units: {
      symbol: "USDC",
      inputDecimals: 6,
      outputSymbol: "USDC",
      outputDecimals: 6,
      outputToken: L1_USDC,
    },
    feeUsd: () => "0.5",
    walletName: "Rabby",
    admit,
    depositFee: DEPOSIT_FEE,
    ...more,
  })
}
