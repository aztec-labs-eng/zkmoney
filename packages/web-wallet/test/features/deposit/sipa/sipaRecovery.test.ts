/**
 * The web side of the recoverERC20 exit: the balance guard that keeps a recovery from settling a
 * deposit it never moved, and the two submission channels. The signature
 * and store write belong to front-core's `runSipaRecovery` and are covered there — here it is a
 * fake, so what these tests assert is the wiring.
 */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, parseUnits, zeroAddress, type Address, type Hex } from "viem"
import {
  createClock,
  depositAmounts,
  isNativeEth,
  sipaDepositTransition,
  type SipaDeposit,
  type SipaDepositEvent,
} from "@obsidion/front-core"
import { LIMIT_USD } from "../../../support/publicLimit"
import { closeTestSession } from "../../../support/page"
import { DEMO_TX_AMOUNT_CAP as TX_AMOUNT_CAP } from "../../../../src/dev/fakeL1Rpc"
const pace = createPace()

const SIPA = `0x${"11".repeat(20)}` as Address
const TUPLE_TOKEN = `0x${"22".repeat(20)}` as Address
const RECORD_TOKEN = `0x${"33".repeat(20)}` as Address
const WALLET = `0x${"44".repeat(20)}` as Address
const TYPED = `0x${"55".repeat(20)}` as Address
const HASH = `0x${"ab".repeat(32)}` as Hex

const l1Clients = vi.hoisted(() => ({ getL1Clients: vi.fn() }))
const bridge = vi.hoisted(() => ({ submitViaDesktopBridge: vi.fn() }))

vi.mock("../../../../src/session/l1Wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/session/l1Wallet")>()),
  ...l1Clients,
}))
vi.mock("../../../../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => false,
  ...bridge,
}))

const { recoverSipaDeposit } = await import("@obsidion/wallet-features/flows/deposit/sipaRecovery")
const { desktopBridgeChannel, injectedWalletChannel } = await import(
  "../../../../src/session/l1ExitChannels"
)
type L1ExitStage = import("@obsidion/front-core").L1ExitStage
const { unsweepableCopy } = await import("@obsidion/wallet-features/deposit/unsweepableCopy")
afterEach(closeTestSession)

const NOW = 1_700_000_000_000

/** A display amount in DAI base units. */
const dai = (display: string) => parseUnits(display, 18).toString()

const record = (patch: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: SIPA,
    recipientL2Address: "0xaa",
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "0x3",
    l1ChainId: 11155111,
    amountAtomic: dai("0.5"),
    tokenSymbol: "DAI",
    phase: "recoverable",
    startTime: NOW,
    ...patch,
  } as SipaDeposit)

describe("recoverSipaDeposit", () => {
  const channel = {
    target: WALLET,
    sendTransaction: vi.fn(async () => HASH),
    waitForReceipt: vi.fn(async () => true),
  }
  const run = vi.fn(async () => HASH)
  const store = { apply: vi.fn() }
  const stealthKey = { scalar: 7n, publicKey: { x: 1n, y: 2n } }

  const deployment = {
    readDeployed: vi.fn(async () => true),
    candidates: [],
    predict: vi.fn(async () => SIPA),
  }
  const DAI = { address: TUPLE_TOKEN, symbol: "DAI", decimals: 18 }
  const USDC = { address: TYPED, symbol: "USDC", decimals: 6 }
  /** Answers each token's balance read from `held`, and zero for any other token. */
  const balances = (held: Record<Address, bigint> = {}) =>
    vi.fn(async (_sipa: Address, token: Address) => held[token] ?? 0n)
  const deps = (readBalance = balances(), tokens = [DAI], eth = 0n) => ({
    channel,
    chainId: 11155111,
    tokens: tokens as [typeof DAI, ...(typeof DAI)[]],
    readBalance,
    readEthBalance: vi.fn(async () => eth),
    readReceipt: vi.fn(),
    deployment,
    store,
    refunds: { confirmed: async () => {} },
    stealthKey: async () => stealthKey as never,
    run: run as never,
  })

  beforeEach(() => {
    run.mockClear()
  })

  it("refuses a deposit whose note has not been discovered", async () => {
    const readBalance = balances({ [TUPLE_TOKEN]: 5n })
    await expect(
      recoverSipaDeposit(record({ messageSecret: "" }), deps(readBalance)),
    ).rejects.toMatchObject({ code: "recovery.detailsPending" })
    expect(readBalance).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it("aborts on an empty SIPA rather than settling a deposit it never moved", async () => {
    await expect(
      recoverSipaDeposit(record({ tokenAddress: RECORD_TOKEN }), deps()),
    ).rejects.toMatchObject({ code: "deposit.alreadySwept" })
    expect(run).not.toHaveBeenCalled()
  })

  it("flags the current-token fallback as inconclusive on a zero balance", async () => {
    // Without its own tokenAddress the read hit the CURRENT deployment's token — wrong contract
    // for a historic-generation SIPA, so zero must not read as "swept".
    await expect(recoverSipaDeposit(record(), deps())).rejects.toMatchObject({
      code: "deposit.untrackedEmpty",
    })
    expect(run).not.toHaveBeenCalled()
  })

  it("runs the recovery against the channel's target and the record's token", async () => {
    const readBalance = balances({ [RECORD_TOKEN]: 5n })
    const rec = record({ tokenAddress: RECORD_TOKEN })
    await expect(recoverSipaDeposit(rec, deps(readBalance))).resolves.toBe(HASH)
    // A token the list lacks is read too.
    expect(readBalance).toHaveBeenCalledWith(SIPA, RECORD_TOKEN)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        record: rec,
        target: WALLET,
        tokens: [RECORD_TOKEN],
        chainId: 11155111,
        stealthKey,
        store,
        deployment,
        sendTransaction: channel.sendTransaction,
        waitForReceipt: channel.waitForReceipt,
      }),
    )
  })

  const ETH_RECORD = { tokenAddress: zeroAddress, tokenSymbol: "ETH", tokenDecimals: 18 }
  const ACCOUNT = { origin: { protocol: "account" } as never }

  it("recovers ETH with recoverETH's zero-address token", async () => {
    const rec = record({ ...ETH_RECORD, ...ACCOUNT })
    await expect(recoverSipaDeposit(rec, deps(balances(), [DAI], 10n ** 16n))).resolves.toBe(HASH)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ record: rec, tokens: [zeroAddress] }),
    )
  })

  it("refuses an ETH deposit whose address holds no ETH", async () => {
    const rec = record({ ...ETH_RECORD, ...ACCOUNT })
    await expect(recoverSipaDeposit(rec, deps())).rejects.toMatchObject({ code: "recovery.noEth" })
    expect(run).not.toHaveBeenCalled()
  })

  it("recovers the tokens of an ETH record without the account protocol, and never its ETH", async () => {
    const d = deps(balances({ [TUPLE_TOKEN]: 5n }), [DAI], 1n)
    await expect(recoverSipaDeposit(record(ETH_RECORD), d)).resolves.toBe(HASH)
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ tokens: [TUPLE_TOKEN] }))
    expect(d.readEthBalance).not.toHaveBeenCalled()
    await expect(recoverSipaDeposit(record(ETH_RECORD), deps())).rejects.toMatchObject({
      code: "recovery.ethUnsupported",
    })
  })

  // On mainnet the WETH row lists ETH by the route's marker, so the accepted tokens name it too.
  const ETH_MARKER = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as Address
  const ROUTE_ETH = { address: ETH_MARKER, symbol: "ETH", decimals: 18 }

  it("recovers an ETH deposit named by the route's marker with one recoverETH, never recoverERC20", async () => {
    const rec = record({ ...ETH_RECORD, tokenAddress: ETH_MARKER, ...ACCOUNT })
    const d = deps(balances(), [DAI, ROUTE_ETH], 10n ** 16n)
    await expect(recoverSipaDeposit(rec, d)).resolves.toBe(HASH)
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ tokens: [zeroAddress] }))
  })

  it("refuses the ETH of a legacy deposit address, though the accepted tokens list it", async () => {
    const d = deps(balances(), [DAI, ROUTE_ETH], 10n ** 16n)
    await expect(
      recoverSipaDeposit(record({ ...ETH_RECORD, tokenAddress: ETH_MARKER }), d),
    ).rejects.toMatchObject({ code: "recovery.ethUnsupported" })
    expect(run).not.toHaveBeenCalled()
  })

  it("moves the accepted token that holds the funds, not the one the record names", async () => {
    const rec = record({ tokenAddress: TUPLE_TOKEN })
    const readBalance = balances({ [TYPED]: 5_000_000n })
    await expect(recoverSipaDeposit(rec, deps(readBalance, [DAI, USDC]))).resolves.toBe(HASH)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: [TYPED],
        record: expect.objectContaining({
          tokenAddress: TYPED,
          tokenSymbol: "USDC",
          tokenDecimals: 6,
        }),
      }),
    )
  })

  it("recovers every token with a balance in one run, the record's token first", async () => {
    const rec = record({ tokenAddress: TYPED, ...ACCOUNT })
    const readBalance = balances({ [TUPLE_TOKEN]: 5n, [TYPED]: 7n })
    await expect(recoverSipaDeposit(rec, deps(readBalance, [DAI, USDC], 1n))).resolves.toBe(HASH)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ record: rec, tokens: [TYPED, TUPLE_TOKEN, zeroAddress] }),
    )
  })

  describe("a token named in Settings", () => {
    const stranded = { address: RECORD_TOKEN, symbol: "WETH", decimals: 18 }
    const readBalance = () => balances({ [TUPLE_TOKEN]: 5n, [RECORD_TOKEN]: 7n })
    /** One stored record, changed through the transition as the real store does. */
    const liveStore = (phase: SipaDeposit["phase"]) => {
      const live = record({ phase, tokenAddress: TUPLE_TOKEN })
      return {
        live,
        apply: vi.fn(async (_sipa: Address, event: SipaDepositEvent) => {
          const next = sipaDepositTransition(live, event, NOW)
          return next ? Object.assign(live, next) : undefined
        }),
      }
    }
    /** A run that writes `recovered` once its transaction confirms, as runSipaRecovery does. */
    const runWrites = (onSigned?: () => void) =>
      vi.fn(async (d: { store: { apply: (sipa: Address, e: SipaDepositEvent) => unknown } }) => {
        onSigned?.()
        await d.store.apply(SIPA, { type: "recoverySent", txHash: HASH, confirmed: true })
        return HASH
      })

    it("is recovered with the deposit tokens", async () => {
      const store = liveStore("recoverable")
      const run = runWrites()
      const d = { ...deps(readBalance()), store, stranded, run: run as never }
      await expect(recoverSipaDeposit(store.live, d)).resolves.toBe(HASH)
      expect(run.mock.lastCall?.[0]).toMatchObject({ tokens: [TUPLE_TOKEN, RECORD_TOKEN] })
      expect(store.live.phase).toBe("recovered")
    })

    it("leaves a settled record as it was, even one settled while the recovery was signed", async () => {
      const settled = liveStore("claimed")
      const d = { ...deps(readBalance()), stranded }
      await recoverSipaDeposit(settled.live, { ...d, store: settled, run: runWrites() as never })
      expect(settled.live.phase).toBe("claimed")

      const settling = liveStore("recoverable")
      const signedThenClaimed = runWrites(() => (settling.live.phase = "claimed"))
      await recoverSipaDeposit(settling.live, {
        ...d,
        store: settling,
        run: signedThenClaimed as never,
      })
      expect(settling.live.phase).toBe("claimed")
      expect(settling.live.recoveryTxHash).toBeUndefined()
    })

    it("recovers ETH named in Settings from an account's address, and refuses it from a legacy one", async () => {
      const eth = { address: zeroAddress, symbol: "ETH", decimals: 18 }
      const account = { ...record({ tokenAddress: TUPLE_TOKEN }), ...ACCOUNT }
      const d = { ...deps(balances(), [DAI, ROUTE_ETH], 10n ** 16n), stranded: eth }
      await expect(recoverSipaDeposit(account, d)).resolves.toBe(HASH)
      expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ tokens: [zeroAddress] }))
      await expect(
        recoverSipaDeposit(record({ tokenAddress: TUPLE_TOKEN }), d),
      ).rejects.toMatchObject({ code: "recovery.ethUnsupported" })
    })

    it("refuses when the address no longer holds it", async () => {
      const store = liveStore("claimed")
      const d = { ...deps(balances({ [TUPLE_TOKEN]: 5n })), store, stranded }
      await expect(recoverSipaDeposit(store.live, d)).rejects.toMatchObject({
        code: "recovery.strandedEmpty",
        data: { symbol: "WETH" },
      })
    })
  })
})

describe("injectedWalletChannel", () => {
  const config = { l1ChainId: 11155111, l1RpcUrl: "http://l1" } as never

  it("pays the connected account and reports a reverted tx", async () => {
    const chain = { id: 11155111 }
    const sendTransaction = vi.fn(async () => HASH)
    const waitForTransactionReceipt = vi.fn(async () => ({ status: "reverted" }))
    const estimateGas = vi.fn(async () => 1_000_001n)
    const getBlock = vi.fn(async () => ({ gasLimit: 60_000_000n }))
    l1Clients.getL1Clients.mockResolvedValue({
      walletClient: { sendTransaction },
      account: WALLET,
      chain,
    })
    const stages: L1ExitStage[] = []
    const channel = await injectedWalletChannel(config, {
      pace,
      wagmi: {} as never,
      onStage: (s) => stages.push(s),
      readClient: { waitForTransactionReceipt, estimateGas, getBlock } as never,
    })

    expect(channel.target).toBe(WALLET)
    await expect(channel.sendTransaction(SIPA, "0xdeadbeef")).resolves.toBe(HASH)
    expect(sendTransaction).toHaveBeenCalledWith({
      to: SIPA,
      data: "0xdeadbeef",
      account: WALLET,
      chain,
      gas: 1_200_002n,
    })
    expect(estimateGas).toHaveBeenCalledWith({
      to: SIPA,
      data: "0xdeadbeef",
      account: WALLET,
      gas: 16_777_216n,
    })
    // The receipt is the only signal the funds actually moved.
    await expect(channel.waitForReceipt(HASH)).resolves.toBe(false)
    expect(stages).toEqual(["signing", "confirming"])
  })

  it.each([
    [11155111, 60_000_000n, 15_000_000n, 16_777_216n],
    [1, 60_000_000n, 16_777_216n, 16_777_216n],
    [11155111, 10_000_000n, 9_000_000n, 10_000_000n],
    [31337, 30_000_000n, 20_000_000n, 24_000_000n],
  ])(
    "bounds the margin by chain %s's transaction and block limits",
    async (chainId, blockLimit, estimate, expected) => {
      const sendTransaction = vi.fn(async () => HASH)
      l1Clients.getL1Clients.mockResolvedValue({
        walletClient: { sendTransaction },
        account: WALLET,
        chain: { id: chainId },
      })
      const channel = await injectedWalletChannel({ l1ChainId: chainId } as never, {
        pace,
        wagmi: {} as never,
        readClient: {
          getBlock: vi.fn(async () => ({ gasLimit: blockLimit })),
          estimateGas: vi.fn(async () => estimate),
        } as never,
      })
      await channel.sendTransaction(SIPA, "0xdeadbeef")
      expect(sendTransaction).toHaveBeenCalledWith(expect.objectContaining({ gas: expected }))
    },
  )

  it.each(["revert", "oversized"])(
    "does not ask the wallet to sign after a %s estimate",
    async (failure) => {
      const sendTransaction = vi.fn(async () => HASH)
      const onStage = vi.fn()
      const revert = new Error("execution reverted: registration fee exceeds deposit")
      l1Clients.getL1Clients.mockResolvedValue({
        walletClient: { sendTransaction },
        account: WALLET,
        chain: { id: 11155111 },
      })
      const channel = await injectedWalletChannel(config, {
        pace,
        wagmi: {} as never,
        onStage,
        readClient: {
          getBlock: vi.fn(async () => ({ gasLimit: 60_000_000n })),
          estimateGas: vi.fn(async () => {
            if (failure === "revert") throw revert
            return 21_000_000n
          }),
        } as never,
      })
      const submission = channel.sendTransaction(SIPA, "0xdeadbeef")
      if (failure === "revert") await expect(submission).rejects.toBe(revert)
      else await expect(submission).rejects.toMatchObject({ code: "tx.overGasLimit" })
      expect(sendTransaction).not.toHaveBeenCalled()
      expect(onStage).not.toHaveBeenCalled()
    },
  )
})

describe("desktopBridgeChannel", () => {
  it("hands the prepared tx to the helper page and waits on our own client", async () => {
    bridge.submitViaDesktopBridge.mockResolvedValue(HASH)
    const waitForTransactionReceipt = vi.fn(async () => ({ status: "success" }))
    const onHelperOpened = vi.fn()
    const stages: L1ExitStage[] = []
    const channel = desktopBridgeChannel({
      pace,
      clock: { now: () => Date.now(), seconds: createClock(1_000, () => Date.now()) },
      destination: TYPED,
      chainId: 11155111,
      publicClient: { waitForTransactionReceipt } as never,
      display: {
        title: "Recover your zk.money deposit",
        lines: [
          ["Amount", "0.5 DAI"],
          ["Deposit address", SIPA],
          ["Recovered to", TYPED],
        ],
      },
      onHelperOpened,
      onStage: (s) => stages.push(s),
    })

    // The typed address receives the funds; the helper's wallet only pays the gas.
    expect(channel.target).toBe(TYPED)
    await expect(channel.sendTransaction(SIPA, "0xdeadbeef")).resolves.toBe(HASH)
    const params = bridge.submitViaDesktopBridge.mock.calls[0][0]
    expect(params.tx).toEqual({ to: SIPA, data: "0xdeadbeef", chainId: 11155111 })
    expect(params.onHelperOpened).toBe(onHelperOpened)
    expect(params.display.title).toBe("Recover your zk.money deposit")
    expect(Object.fromEntries(params.display.lines)).toMatchObject({
      "Amount": "0.5 DAI",
      "Deposit address": SIPA,
      "Recovered to": TYPED,
    })

    await expect(channel.waitForReceipt(HASH)).resolves.toBe(true)
    expect(waitForTransactionReceipt).toHaveBeenCalledWith({ hash: HASH, pollingInterval: 4_000 })
    expect(stages).toEqual(["awaiting-browser", "confirming"])
  })
})

describe("unsweepableCopy", () => {
  const ONE_DAI = "1000000000000000000"
  const FEE = BigInt(ONE_DAI)
  const copy = (patch: Partial<SipaDeposit>) => {
    const r = record(patch)
    return unsweepableCopy(r, {
      amounts: depositAmounts(r),
      nativeEth: isNativeEth(r.tokenAddress),
      txAmountCap: TX_AMOUNT_CAP,
    })
  }

  it("names the fee when the deposit is at or below the floor", () => {
    for (const amount of ["0.4", "1"]) {
      const text = copy({ amountAtomic: dai(amount), fee: ONE_DAI })
      expect(text).toContain("at or below the network's deposit fee (1 DAI)")
      expect(text).toContain("holds more than 1 DAI in total")
      // Two ways out, read as a choice.
      expect(text).toMatch(/Alternatively, you can recover the money/)
    }
  })

  it("names the ceiling case only where the amount the pool would forward exceeds it", () => {
    const over = copy({ amountAtomic: String(2n * TX_AMOUNT_CAP), fee: ONE_DAI })
    expect(over).toContain("larger than the network can process in one deposit")
    expect(over).toContain("Waiting won't change this.")
    expect(over).not.toContain("deposit fee (")
    expect(over).not.toContain("same deposit address")
    expect(over).toMatch(/You can recover the money/)
    // The pool keeps the fee, so a gross of exactly ceiling + fee forwards exactly the ceiling.
    expect(copy({ amountAtomic: String(TX_AMOUNT_CAP + FEE), fee: ONE_DAI })).not.toBe(over)
    expect(copy({ amountAtomic: String(TX_AMOUNT_CAP + FEE + 1n), fee: ONE_DAI })).toBe(over)
    // With no fee on the record the gross is all there is to measure against.
    expect(copy({ amountAtomic: String(TX_AMOUNT_CAP) })).not.toBe(over)
    expect(copy({ amountAtomic: String(TX_AMOUNT_CAP + 1n) })).toBe(over)
    // An unread cap names no cause at that end.
    const r = record({ amountAtomic: String(2n * TX_AMOUNT_CAP), fee: ONE_DAI })
    const amounts = depositAmounts(r)
    expect(unsweepableCopy(r, { amounts, nativeEth: isNativeEth(r.tokenAddress) })).not.toContain(
      "larger than the network",
    )
  })

  it("never shows the internal ceiling or a wait, and points to the published limit", () => {
    for (const tokenSymbol of ["DAI", "USDC", "TEST"]) {
      const text = copy({ amountAtomic: String(2n * TX_AMOUNT_CAP), fee: ONE_DAI, tokenSymbol })
      expect(text.replace(/[,.]/g, "")).not.toContain(formatUnits(TX_AMOUNT_CAP, 18))
      expect(text).not.toMatch(/\b(minute|hour|refill|later)\b/i)
      expect(text).toContain(`Each deposit is limited to ${LIMIT_USD} sent, including fees.`)
      expect(text).toContain(`The limit counts 1 ${tokenSymbol} as $1.`)
    }
  })

  it("names the fee in the token sent", () => {
    const floor = copy({ amountAtomic: dai("0.4"), fee: ONE_DAI, tokenSymbol: "USDC" })
    expect(floor).toContain("deposit fee (1 USDC)")
    expect(floor).toContain("holds more than 1 USDC in total")
    const small = copy({ amountAtomic: dai("0.2"), fee: "250000000000000000", tokenSymbol: "USDC" })
    expect(small).toContain("deposit fee (0.25 USDC)")
  })

  it.each([
    ["between the fee and the cap", { amountAtomic: dai("95"), fee: ONE_DAI }],
    ["for a record with no persisted fee", { amountAtomic: dai("0.4"), fee: undefined }],
  ])("claims no cause it cannot prove %s", (_, patch) => {
    const text = copy(patch)
    expect(text).toContain("can't be moved into your private balance")
    expect(text).not.toContain("deposit fee (")
    expect(text).not.toContain("larger than the network")
    expect(text).toMatch(/recover the money/)
  })

  it("promises no recovery to a deposit discovered without its note secret", () => {
    const text = copy({ amountAtomic: dai("0.4"), fee: ONE_DAI, messageSecret: "" })
    expect(text).toContain("at or below the network's deposit fee")
    expect(text).toContain("hasn't discovered yet")
  })
})
