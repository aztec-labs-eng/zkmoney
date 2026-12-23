/**
 * A withdrawal of ETH from Invest: what its review quotes, what its burn pays and to whom, and
 * what refuses it before anything is sent. The session, its withdrawals and the burn sequence are
 * real, as are the rail and the route the sdk builds. The chain reads, the L1 client and the token
 * service are fakes.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  deriveSwapEscrowRecoverySalt,
  fixed,
  type AddressScreener,
  type SpotAsset,
} from "@obsidion/front-core"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  assertRouteOnExecutor,
  decodeExecutorAcrossOut,
  decodeExecutorUnwrap,
  mappingSlot,
  withTipMargin,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import type {
  InvestWithdrawQuote,
  InvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import {
  investWithdrawQuotes,
  openInvestWithdrawFlow,
  submitInvestWithdrawal,
  type InvestWithdrawSession,
} from "@obsidion/wallet-features/flows/withdraw/investWithdrawFlow"
import { tipsOf } from "@obsidion/wallet-features/fees/refusedTips"
import {
  getAddress,
  parseEther,
  parseGwei,
  parseUnits,
  type Address,
  type Hex,
  type StateOverride,
} from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { fakeReads } from "../../support/fakeReads"
import { closeTestSession, testCore, testPage } from "../../support/page"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import { sendLikeTheWallet, type WalletSendOptions } from "../../support/submitBoundary"

const BURN_BLOCK = 42

const address = (byte: string) => getAddress("0x" + byte.repeat(20))
const PORTAL = address("70")
const WETH = address("c0")
const FEE_JAR = address("6a")
const RECIPIENT = address("dd")
/** The wallet's Oxide account, as the fake account factory predicts it. */
const ACCOUNT = address("ac")
const L2_TOKEN = "0x" + "2a".repeat(32)
const L2_TX = ("0x" + "0a".repeat(32)) as Hex
const USER = AztecAddress.fromStringUnsafe("0x" + "1b".repeat(32))
const MASTER_SECRET = { toString: () => "0x" + "11".repeat(32) }
const FEE = WITHDRAWAL_FEES.weth!
/** The portal's limit per withdrawal, and what the balance holds. */
const CAP = parseEther("1")
const EXECUTOR: MultiStepExecutor = {
  id: "fea-multistep",
  address: address("e7"),
  adapters: { weth: address("ad"), across: address("a3") },
}
/** The deposit address of the wallet's own an Across refund lands on. */
const REFUND = address("5a")
const BASE = 8453
/** Main's deployment: it names the account factory, and no executor runs its burns' routes. */
const MAIN = {
  bridgeKey: "dai",
  portal: address("71"),
  token: address("da"),
  l2Token: "0x" + "2b".repeat(32),
  plainWithdrawalExecutor: address("e8"),
  accountFactory: address("af"),
} as OxideEnvTuple
/** The wrapped ether bridge the investing asset is held on. */
const TUPLE = {
  ...MAIN,
  bridgeKey: "weth",
  portal: PORTAL,
  token: WETH,
  l2Token: L2_TOKEN,
  feeJar: FEE_JAR,
} as OxideEnvTuple
const assetOn = (tuple: Partial<OxideEnvTuple> = {}): SpotAsset => ({
  id: "eth",
  kind: "spot",
  l2Token: L2_TOKEN,
  held: {
    underlying: WETH,
    token: WETH,
    portal: PORTAL,
    l2Token: L2_TOKEN,
    tuple: { ...TUPLE, ...tuple },
  },
  price: { kind: "defillama", coin: "coingecko:ethereum" },
  decimals: 18,
  txAmountCap: CAP,
})

const REQUEST: InvestWithdrawRequest = {
  asset: "eth",
  amount: CAP,
  recipient: RECIPIENT,
  chainId: 1,
  token: "ETH",
}
/** A quote reviewed before the deployment changed under it. */
const REVIEWED: InvestWithdrawQuote = {
  amount: CAP,
  networkFee: 33n,
  relayerFloor: 30n,
  protocolFee: FEE,
  bridgeFee: 0n,
  receives: CAP - 33n - FEE,
  output: { token: "ETH", decimals: 18 },
}
const CLEARS: AddressScreener = { screen: async () => ({ compliant: true }) }
const BLOCKS: AddressScreener = { screen: async () => ({ compliant: false }) }

/**
 * An Ethereum whose ETH/USD feed answers, whose executor's simulated release runs, and whose
 * account factory predicts {@link ACCOUNT}.
 */
function fakeL1() {
  const now = 1_800_000_000n
  const balanceSlot = 3n
  const readContract = async (read: {
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    switch (read.functionName) {
      case "latestRoundData":
        return [0n, 2_000n * 10n ** 8n, 0n, now, 0n]
      case "decimals":
        return 8
      case "getCurrentBlockTimestamp":
        return now
      case "predictAccountAddress":
        return ACCOUNT
      case "balanceOf": {
        const slot = mappingSlot(read.args![0] as Address, balanceSlot)
        const held = read.stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === slot)
        return held ? BigInt(held.value) : 0n
      }
      default:
        throw new Error("unexpected read " + read.functionName)
    }
  }
  return {
    getChainId: async () => 1,
    readContract,
    multicall: ({ contracts }: { contracts: Parameters<typeof readContract>[0][] }) =>
      Promise.all(contracts.map(readContract)),
    simulateBlocks: async () => [{ calls: [{ status: "success", gasUsed: 150_000n }] }],
    getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: now }),
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
  }
}

/** What a test's page or session has in place of the defaults. */
interface Over {
  /** The investing assets the deployment holds. */
  assets?: SpotAsset[]
  /** The executor of the wrapped ether bridge's deployment; null where it has none. */
  executor?: MultiStepExecutor | null
  /** What the asset's balance holds. */
  balance?: bigint
  screener?: AddressScreener
  /** The wallet is locked: no passkey secret. */
  locked?: boolean
}

/** The profile's Across chains: Base lands ETH. */
const ACROSS = {
  apiUrl: "https://across.test/api",
  chains: [{ chainId: BASE, name: "Base", etaMinutes: 2, out: [{ symbol: "ETH" }] }],
}

/** The page's chain reads a withdrawal and a rescan take, over the fake Ethereum. */
function chainOf({ assets = [assetOn()], executor = EXECUTOR }: Over = {}) {
  const l1 = fakeL1()
  return Object.assign(
    fakeReads({
      spotAssets: () => assets,
      spotHoldings: () => assets,
      oxideTuple: () => MAIN,
      txAmountCap: () => CAP,
      tokenMetadata: () => ({ symbol: "WETH", decimals: 18 }),
      tokenImmutablesOf: () => ({ portal: PORTAL }),
      portalDomain: () => ({ l1Portal: PORTAL }),
      teeSignerOfToken: async () => ({}),
      withdrawalRails: () => null,
      l1Client: () => l1,
    }),
    {
      multiStepExecutor: async (tuple: OxideEnvTuple) =>
        tuple.portal === PORTAL ? executor ?? undefined : undefined,
    },
  )
}

/** A burn the node took, as the token service was asked for it. */
interface Burn {
  /** The L1 address the burn pays. */
  pays: string
  amount: bigint
  withdrawal: WithdrawalOptions
}

/** A signed-in session on a page whose deployment holds the investing asset. */
function open(over: Over = {}) {
  const sent: Burn[] = []
  const token = {
    setTeeSigner: () => {},
    getBalance: async () => over.balance ?? CAP,
    fetchTokenInformation: async () => ({ symbol: "oxWETH", decimals: 18 }),
    getTokenContract: async () => ({}),
    exitToL1PrivateSponsored: async (
      l1Recipient: EthAddress,
      amount: string,
      _sponsor: unknown,
      options: WalletSendOptions & { useRawAmount?: boolean; withdrawal: WithdrawalOptions },
    ) => {
      await sendLikeTheWallet(options, L2_TX, () => {
        sent.push({
          pays: getAddress(l1Recipient.toString()),
          amount: options.useRawAmount ? BigInt(amount) : parseUnits(amount, 18),
          withdrawal: options.withdrawal,
        })
      })
      return { txHash: L2_TX, blockNumber: BURN_BLOCK }
    },
  }
  const page = testPage({ getSecretKey: async () => (over.locked ? undefined : MASTER_SECRET) })
  Object.assign(page.chain, chainOf(over))
  Object.assign(page, {
    tokenServices: (_account: unknown, l2Token: string) => {
      if (l2Token !== L2_TOKEN) throw new Error("no token service for " + l2Token)
      return fixed("investToken", token)
    },
    sponsors: { ...page.sponsors, context: async () => ({ fpcAddress: {}, policy: {} }) },
  })
  Object.assign(page, {
    config: {
      ...page.config,
      l1ChainId: 1,
      features: { ...page.config.features, across: ACROSS },
    },
  })
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
  const node = { getTxReceipt: async () => ({ blockNumber: BURN_BLOCK }) }
  const wallet = { networkId: "0xnet", node, pxe: {} }
  const account = { getAddress: () => USER }
  const values = { wallet, account, contractService: {}, token: {} }
  const session = openTestSession(values) as unknown as InvestWithdrawSession &
    Parameters<typeof openInvestWithdrawFlow>[0]
  const refunds: string[] = []
  Object.assign(session, {
    sipaAddresses: {
      depositAddress: async (tag: string) => {
        refunds.push(tag)
        return { address: REFUND, name: tag, source: "pool" }
      },
    },
  })
  const screener = over.screener ?? CLEARS
  return {
    session,
    sent,
    screener,
    /** The deposit addresses the withdrawal asked for. */
    refunds,
    /** What the review of {@link REQUEST}, or of `amount` of it, quotes now. */
    quote: (amount = REQUEST.amount) => session.investWithdrawQuote({ ...REQUEST, amount }).read(),
    withdraw: (reviewed: InvestWithdrawQuote) =>
      submitInvestWithdrawal(
        { session, screener, quotes: session.investWithdrawQuote },
        { ...REQUEST, amount: reviewed.amount },
        reviewed,
        "ETH",
      ),
    /** The node took no burn, and no withdrawal is on record. */
    async expectNothingSent() {
      expect(sent).toEqual([])
      expect(await session.withdrawals.all()).toEqual([])
    },
  }
}

/** The one burn sent, with the route its payload runs on the executor. */
function routeOf(sent: Burn[]) {
  expect(sent).toHaveLength(1)
  const burn = sent[0]!
  const { tuple, multiStep } = burn.withdrawal
  const { operation, executor } = multiStep!
  const payload = decodeMultiStepPayload(operation.userPayload)
  return { burn, tuple: tuple!, operation, executor, payload }
}

afterEach(() => {
  closeTestSession()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe("investWithdrawQuotes", () => {
  const quotes = () =>
    investWithdrawQuotes(testQuery(), {
      chain: chainOf(),
      config: { l1ChainId: 1, features: {} },
    })

  it("quotes the relayer's floor, a network fee with a margin over it, the protocol fee, and what both leave", async () => {
    const quote = await quotes()(REQUEST).read()

    expect(quote.relayerFloor).toBeGreaterThan(0n)
    expect(quote).toEqual({
      amount: REQUEST.amount,
      networkFee: withTipMargin(quote.relayerFloor),
      relayerFloor: quote.relayerFloor,
      protocolFee: FEE,
      bridgeFee: 0n,
      receives: REQUEST.amount - withTipMargin(quote.relayerFloor) - FEE,
      output: { token: "ETH", decimals: 18 },
    })
  })

  it("refuses an amount its fees leave nothing of, naming the fees", async () => {
    const quote = quotes()
    const { networkFee, protocolFee } = await quote(REQUEST).read()
    const fees = networkFee + protocolFee

    const refused: unknown = await quote({ ...REQUEST, amount: fees })
      .read()
      .catch((error: unknown) => error)

    expect(refused).toMatchObject({ code: "move.tipsExceedAmount" })
    expect(tipsOf(refused)).toBe(fees)
    expect((await quote({ ...REQUEST, amount: fees + 1n }).read()).receives).toBe(1n)
  })
})

describe("the rail an unwrap runs on", () => {
  const held = (tuple: Partial<OxideEnvTuple>): Over => ({ assets: [assetOn(tuple)] })

  it.each<[string, Over, string]>([
    ["an asset whose bridge is not wrapped ether's", held({ bridgeKey: "dai" }), "config.invalid"],
    ["a deployment with no fee jar", held({ feeJar: undefined }), "config.invalid"],
    ["a deployment with no executor", { executor: null }, "config.invalid"],
    ["an asset the deployment does not hold", { assets: [] }, "invariant"],
  ])("neither quotes nor burns %s", async (_name, over, code) => {
    const { quote, withdraw, expectNothingSent } = open(over)

    await expect(quote()).rejects.toMatchObject({ code })
    await expect(withdraw(REVIEWED)).rejects.toMatchObject({ code })
    await expectNothingSent()
  })
})

describe("submitInvestWithdrawal", () => {
  it("burns the amount to the executor: the reviewed fees to the relayer and the fee jar, the rest unwrapped to the recipient", async () => {
    const { session, sent, quote, withdraw } = open()
    const fresh = await quote()
    // Reviewed at a network fee a little over what a quote asks now.
    const reviewed = { ...fresh, networkFee: fresh.networkFee + 5n }

    const record = await withdraw(reviewed)

    const { burn, tuple, operation, executor, payload } = routeOf(sent)
    expect(burn).toMatchObject({ pays: EXECUTOR.address, amount: REQUEST.amount })
    expect(operation.amount).toBe(REQUEST.amount)
    expect(payload.relayerTip).toBe(reviewed.networkFee)
    expect(payload.transfers).toEqual([{ amount: FEE, recipient: FEE_JAR }])
    expect(decodeExecutorUnwrap(payload, FEE_JAR)).toEqual({ recipient: RECIPIENT, fee: FEE })
    // The sdk's bound on a multi-step burn, on the deployment the burn names.
    expect(tuple.l2Token).toBe(L2_TOKEN)
    const route = { executor: getAddress(operation.executor.toString()), payload }
    expect(() => assertRouteOnExecutor(route, executor, tuple.feeJar as Address)).not.toThrow()

    expect(await session.withdrawals.get(record.localId)).toMatchObject({
      phase: "l2_mined",
      l2TxHash: L2_TX,
      recipient: RECIPIENT,
      rawAmount: REQUEST.amount.toString(),
      relayerTip: reviewed.networkFee.toString(),
      withdrawalFee: FEE.toString(),
      deployment: { portal: PORTAL, l2Token: L2_TOKEN, executor: EXECUTOR.address },
      executorUnwrap: {
        executor: EXECUTOR.address,
        nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      },
    })
  })

  it("opens the burn's recovery to the wallet's Oxide account, under a salt its record's nonce rebuilds", async () => {
    const { sent, quote, withdraw } = open()

    const record = await withdraw(await quote())

    const salt = deriveSwapEscrowRecoverySalt(MASTER_SECRET, record.executorUnwrap!.nonce)
    expect(routeOf(sent).payload.recoveryCommitment).toBe(
      deriveRecoveryCommitment(salt, EthAddress.fromString(ACCOUNT)).toString(),
    )
  })

  // Each reviewed quote sits at the relayer's floor now, less `underFloor`, with its protocol fee
  // `feeOff` what the deployment takes now.
  it.each([
    { name: "a relayer that now takes more than the reviewed fee", underFloor: 1n, feeOff: 0n },
    { name: "a protocol fee that rose since the review", underFloor: 0n, feeOff: -1n },
    { name: "a protocol fee that fell since the review", underFloor: 0n, feeOff: 1n },
  ])("sends $name back to the review, before anything is sent", async ({ underFloor, feeOff }) => {
    const { quote, withdraw, expectNothingSent } = open()
    const fresh = await quote()
    const reviewed = {
      ...fresh,
      networkFee: fresh.relayerFloor - underFloor,
      protocolFee: fresh.protocolFee + feeOff,
    }

    await expect(withdraw(reviewed)).rejects.toMatchObject({ code: "move.quoteChanged" })
    await expectNothingSent()
  })

  it("burns at the reviewed network fee while the relayer's floor is within it, though a quote now asks more", async () => {
    const { sent, quote, withdraw } = open()
    const fresh = await quote()

    const record = await withdraw({ ...fresh, networkFee: fresh.relayerFloor })

    expect(routeOf(sent).payload.relayerTip).toBe(fresh.relayerFloor)
    expect(record.relayerTip).toBe(fresh.relayerFloor.toString())
  })

  it.each<[string, Over, bigint, string]>([
    ["a recipient the screener blocks", { screener: BLOCKS }, CAP, "withdraw.addressBlocked"],
    ["an amount over the portal's limit", { balance: CAP + 1n }, CAP + 1n, "move.overNetworkLimit"],
    ["an amount the balance does not hold", { balance: CAP - 1n }, CAP, "move.overspent"],
    [
      "a locked wallet, which could not recover it",
      { locked: true },
      CAP,
      "account.unlockWithPasskey",
    ],
  ])("refuses %s before anything is sent", async (_name, over, amount, code) => {
    const { quote, withdraw, expectNothingSent } = open(over)

    await expect(withdraw(await quote(amount))).rejects.toMatchObject({ code })
    await expectNothingSent()
  })
})

describe("openInvestWithdrawFlow", () => {
  /** The sheet's flow at its review, and what it told the sheet. */
  function sheet() {
    const opened = open()
    const requote = vi.fn()
    const failed = vi.fn()
    const flow = openInvestWithdrawFlow(opened.session, () => ({
      screener: opened.screener,
      symbol: "ETH",
      requote,
      cancelled: () => false,
      failed,
    }))
    return { ...opened, flow, requote, failed }
  }

  it("prices the withdrawal again and returns to the review, saying so, when the reviewed quote no longer covers the fees", async () => {
    const { flow, quote, requote, failed, expectNothingSent } = sheet()
    const fresh = await quote()
    flow.review()

    expect(await flow.confirm(REQUEST, { ...fresh, networkFee: fresh.relayerFloor - 1n })).toBe(
      false,
    )

    expect(requote).toHaveBeenCalledTimes(1)
    expect(failed).not.toHaveBeenCalled()
    expect(flow.state.get()).toEqual({ phase: "review", requoted: true })
    await expectNothingSent()
  })

  it("reports the confirm, then the mined burn with its duration, under the asset's id", async () => {
    const fireEvent = vi.spyOn(testCore().analytics, "fireEvent")
    const { flow, quote } = sheet()
    const fresh = await quote()
    flow.review()

    expect(await flow.confirm(REQUEST, fresh)).toBe(true)

    expect(fireEvent.mock.calls.filter(([event]) => event.startsWith("withdraw_"))).toEqual([
      ["withdraw_confirmed", { asset: "eth" }],
      ["withdraw_submitted", { asset: "eth", duration_ms: expect.any(Number) }],
    ])
  })
})

describe("an ether withdrawal to another network", () => {
  const TO_BASE: InvestWithdrawRequest = { ...REQUEST, chainId: BASE }
  /**
   * Across's limits and fee for WETH to Base: a percentage fee of 0.0005 ETH and a gas fee of
   * 0.00001.
   */
  const ACROSS_FEE = 500_000_000_000_000n + 2n * 10_000_000_000_000n
  const LIMITS = { minDeposit: "1", maxDeposit: parseEther("100").toString() }
  const acrossAnswers = () =>
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("/limits?")
        ? Response.json(LIMITS)
        : Response.json({
            totalRelayFee: { total: "510000000000000" },
            relayerGasFee: { total: "10000000000000" },
            limits: LIMITS,
            inputToken: { decimals: 18 },
            outputToken: { decimals: 18 },
            estimatedFillTimeSec: 2,
          }),
    )
  afterEach(() => vi.unstubAllGlobals())

  /** A withdrawal of {@link TO_BASE}, screened by a screener that notes the chain it screens on. */
  const toBase = (screens: (number | undefined)[] = []) => {
    acrossAnswers()
    const screener: AddressScreener = {
      screen: async (_address, chainId) => {
        screens.push(chainId)
        return { compliant: true }
      },
    }
    const opened = open({ screener })
    const quote = () => opened.session.investWithdrawQuote(TO_BASE).read()
    const withdraw = (reviewed: InvestWithdrawQuote) =>
      submitInvestWithdrawal(
        { session: opened.session, screener, quotes: opened.session.investWithdrawQuote },
        TO_BASE,
        reviewed,
        "ETH",
      )
    return { ...opened, quote, withdraw }
  }

  it("quotes Across's fee beside the network and protocol fees, and what all three leave", async () => {
    const quote = await toBase().quote()

    expect(quote.bridgeFee).toBe(ACROSS_FEE)
    expect(quote.receives).toBe(CAP - quote.networkFee - FEE - ACROSS_FEE)
  })

  it("burns a deposit to Across for the recipient on Base, refunded to a deposit address of the wallet's own, after screening on Base", async () => {
    const screens: (number | undefined)[] = []
    const { session, sent, refunds, quote, withdraw } = toBase(screens)
    const reviewed = await quote()

    const record = await withdraw(reviewed)

    const { payload } = routeOf(sent)
    expect(decodeExecutorAcrossOut(payload, FEE_JAR)).toEqual({
      source: "WETH",
      token: "ETH",
      chainId: BASE,
      recipient: RECIPIENT,
      acrossFee: ACROSS_FEE,
      refundTo: REFUND,
      fee: FEE,
    })
    expect(refunds).toHaveLength(1)
    expect(screens).toContain(BASE)
    expect(screens).not.toContain(undefined)
    expect(await session.withdrawals.get(record.localId)).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: reviewed.networkFee.toString(),
      executorUnwrap: { executor: EXECUTOR.address },
      bridgeOut: {
        provider: "across",
        chainId: BASE,
        chainName: "Base",
        minReceived: reviewed.receives.toString(),
        acrossFee: ACROSS_FEE.toString(),
        executor: EXECUTOR.address,
        refundTo: REFUND,
      },
    })
  })

  it("sends a bridge that now keeps more back to the review, before anything is sent", async () => {
    const { quote, withdraw, expectNothingSent } = toBase()
    const fresh = await quote()

    const reviewed = { ...fresh, across: { ...fresh.across!, fee: fresh.across!.fee - 1n } }
    await expect(withdraw(reviewed)).rejects.toMatchObject({
      code: "move.quoteChanged",
    })
    await expectNothingSent()
  })
})
