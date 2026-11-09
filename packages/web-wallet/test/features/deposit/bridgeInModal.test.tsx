/**
 * Bridging in pays a fresh deposit address exactly the amount asked in DAI, the fee on top: the user's
 * wallet signs the provider's approvals and then its bridge call on the origin chain, and the sheet
 * follows the bridge until it fills or comes back.
 */
import { createPace } from "@obsidion/core/cadence"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Mock } from "vitest"
import type { Address, Hex } from "viem"
import type {
  BridgeInProvider,
  BridgeInRecord,
  BridgeInStatus as ProviderStatus,
} from "@obsidion/front-core"
import type { ConfigBridge } from "@obsidion/config-client"
import { BridgeInModal } from "../../../src/features/deposit/BridgeInModal"
import { testQuery } from "../../support/query"
import moveCopy from "../../../src/ui/MoveReview.copy"
import reviewCopy from "../../../src/features/deposit/DepositReview/DepositReview.copy"
import type { DepositTokenOption } from "../../../src/features/sipa/loadDepositFacts"

const ACCOUNT = `0x${"a1".repeat(20)}` as Address
const FRESH = `0x${"f0".repeat(20)}` as Address
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address
const L1_USDC = `0x${"0c".repeat(20)}` as Address
const L1_DAI = `0x${"da".repeat(20)}` as Address
const APPROVE = `0x${"01".repeat(32)}` as Hex
const DEPOSIT = `0x${"02".repeat(32)}` as Hex
const SPOKE_POOL = `0x${"b5".repeat(20)}` as Address

const sent = vi.hoisted(() => ({ txs: [] as { to: string; data: string }[] }))
const wagmiMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useConfig: () => ({}),
}))
vi.mock("wagmi", wagmiMock) // debt-check-ignore: no WagmiProvider in the test tree
const l1WalletMock = vi.hoisted(() => () => ({
  isWalletRejection: () => false,
  getL1Clients: async () => ({
    chain: { id: 8453 },
    walletClient: {
      sendTransaction: async (tx: { to: string; data: string }) => {
        sent.txs.push(tx)
        return sent.txs.length === 1 ? APPROVE : DEPOSIT
      },
    },
  }),
}))
vi.mock("../../../src/session/l1Wallet", l1WalletMock) // debt-check-ignore: the wallet's origin-chain clients
// The origin chain's RPC: approval receipts, and the bridge call's as `chain.receipt` says, where
// undefined is none yet and a throw a failed read. The account sent `chain.sent` transactions
// before; `chain.mined` are the ones since, by block. `chain.time` is the head's timestamp in s.
type Receipt = "success" | "reverted" | undefined
type Mined = { hash: Hex; nonce: number; to: string; input: string; block: bigint }
const chain = vi.hoisted(() => ({
  approval: "success" as "success" | "reverted",
  // Thrown by the approval's receipt wait in place of a receipt.
  waitError: undefined as Error | undefined,
  receipt: (async () => undefined) as (hash: Hex) => Promise<Receipt>,
  waited: [] as string[],
  sent: 7,
  seen: new Map<string, number>(),
  mined: [] as Mined[],
  head: 0n,
  time: 0n,
}))
const viemMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => {
  const viem = await importOriginal<typeof import("viem")>()
  return {
    ...viem,
    createPublicClient: () => ({
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "decimals" ? 6 : 1_000_000_000n,
      waitForTransactionReceipt: async ({ hash }: { hash: string }) => {
        chain.waited.push(hash)
        if (chain.waitError) throw chain.waitError
        return { status: chain.approval }
      },
      getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
        const status = await chain.receipt(hash)
        if (!status) throw new viem.TransactionReceiptNotFoundError({ hash })
        return { status }
      },
      getTransaction: async ({ hash }: { hash: Hex }) => {
        const nonce = chain.seen.get(hash)
        if (nonce === undefined) throw new viem.TransactionNotFoundError({ hash })
        return { nonce }
      },
      getTransactionCount: async ({ blockNumber }: { blockNumber?: bigint }) =>
        chain.sent + chain.mined.filter((t) => t.block <= (blockNumber ?? chain.head)).length,
      getBlockNumber: async () => chain.head,
      getBlock: async ({ blockNumber }: { blockNumber?: bigint }) => ({
        number: blockNumber ?? chain.head,
        timestamp: chain.time,
        transactions: chain.mined
          .filter((t) => t.block === blockNumber)
          .map((t) => ({ ...t, from: `0x${"a1".repeat(20)}` })),
      }),
    }),
  }
})
vi.mock("viem", viemMock) // debt-check-ignore: the origin chain's RPC
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() })) // debt-check-ignore: pins which failures reach the error sheet
// Each test's session: its bridge-in store, followed by its tracker over the test's provider and RPC.
const live = vi.hoisted(() => ({
  provider: undefined as BridgeInProvider | undefined,
  create: undefined as ((record: BridgeInRecord) => Promise<BridgeInRecord>) | undefined,
  session: undefined as unknown,
}))
const sessionMock = vi.hoisted(() => () => ({
  useSession: () => live.session,
  session: () => live.session,
}))
vi.mock("../../../src/session/session", sessionMock) // debt-check-ignore: the bridge's sessionless test tracker, over its own provider and RPC
const core = await import("@obsidion/front-core")

function openTestSession() {
  const db = core.openDatabase(core.memoryBackend())
  const store = core.createBridgeIns({ db })
  const bridgeIns = {
    ...store,
    create: (record: BridgeInRecord) => (live.create ?? store.create)(record),
  }
  const tracker = core.bridgeInTracker({
    store: bridgeIns,
    provider: () => live.provider,
    origin: originChainReader(() => bridge.chains),
    now: () => Date.now(),
  })
  const paymentBridgeIns = createPaymentBridgeIns()
  const payments = paymentBridgeInTracker({
    store: paymentBridgeIns,
    origin: originChainReader(() => bridge.chains),
  })
  const runtime = core.startRuntime([tracker, payments], {
    db,
    milestones: { after: async () => true, reached: () => false },
    visible: core.memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
  })
  const stopPayments = paymentBridgeIns.list.subscribe(() => void runtime.wake(payments))
  const contacts = core.createContacts({ db, now: () => Date.now() })
  const sipaDeposits = core.createSipaDeposits({ db, account: true, now: () => Date.now() })
  // The sheet reads the dev mock's seed off the page's config, with demo mode off.
  const page = { config: {}, query: testQuery() }
  return {
    bridgeIns,
    paymentBridgeIns,
    contacts,
    page,
    sipaDeposits,
    tasks: { bridgeInTracker: tracker },
    wake: runtime.wake,
    runtime: {
      stop() {
        stopPayments()
        runtime.stop()
      },
    },
  }
}

const session = () => live.session as ReturnType<typeof openTestSession>
const { originChainReader } = await import("../../../src/features/deposit/bridgeChains")
const { createPaymentBridgeIns, paymentBridgeInTracker } = await import(
  "../../../src/features/deposit/paymentBridgeIns"
)
const { showReportableError } = await import("../../../src/errors/errorModal")

const bridge: ConfigBridge = {
  provider: "across",
  apiUrl: "https://across.example/api",
  chains: [
    {
      chainId: 8453,
      name: "Base",
      etaMinutes: 7,
      rpcUrl: "https://base.example",
      in: [{ symbol: "USDC", address: BASE_USDC }],
      out: [],
    },
  ],
}
const coins: DepositTokenOption[] = [
  { address: L1_DAI, symbol: "DAI", decimals: 18, icon: "", settlesIn: L1_DAI, swapped: false },
  { address: L1_USDC, symbol: "USDC", decimals: 6, icon: "", settlesIn: L1_DAI, swapped: true },
]

describe("BridgeInModal", () => {
  let container: HTMLDivElement
  let root: Root
  let status: ProviderStatus
  let provider: BridgeInProvider & { quote: Mock<BridgeInProvider["quote"]> }
  const onSent = vi.fn()
  const onEthereum = vi.fn()
  const recipient = vi.fn(async () => FRESH)
  const onClose = vi.fn()

  const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const press = (id: string) => act(async () => byTestId(id)!.click())
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)))
  const render = (fixedAmount?: string, more: { depositFee?: string; toLabel?: string } = {}) =>
    act(async () =>
      root.render(
        <BridgeInModal
          depositFee="0.5"
          {...more}
          fixedAmount={fixedAmount}
          bridge={bridge}
          provider={provider}
          account={ACCOUNT}
          walletName="Rabby"
          handle="alice"
          l1ChainId={1}
          l1ChainName="Ethereum"
          coins={coins}
          recipient={recipient}
          onSent={onSent}
          onEthereum={onEthereum}
          onRetry={() => {}}
          onClose={onClose}
        />,
      ),
    )
  const enter = async (amount: string, field = "bridge-in-amount") => {
    const input = byTestId(field) as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, amount)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
  }

  /** A review fact's value, by its label, which an info button may follow. */
  const fact = (label: string) =>
    [...document.querySelectorAll(".ww-sheet__fact")]
      .find((row) => row.querySelector("span")?.firstChild?.textContent === label)
      ?.querySelector(":scope > b")?.textContent

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.clearAllMocks()
    sent.txs = []
    chain.approval = "success"
    chain.waitError = undefined
    chain.receipt = async () => undefined
    chain.waited = []
    chain.seen = new Map()
    chain.mined = []
    chain.head = 0n
    chain.time = 0n
    live.create = undefined
    localStorage.clear()
    status = { status: "pending" }
    provider = {
      quote: vi.fn(async (request) => ({
        inputAmount: request.inputAmount ?? request.outputAmount / 10n ** 12n + 500_000n,
        maxInputAmount: request.inputAmount ?? request.outputAmount / 10n ** 12n + 500_000n,
        outputAmount: request.outputAmount ?? (request.inputAmount - 500_000n) * 10n ** 12n,
        fee: 500_000n,
        fillSeconds: 10,
        expiresAt: Date.now() + 60_000,
        txs: [
          { chainId: 8453, to: BASE_USDC, data: "0xa0" as Hex },
          { chainId: 8453, to: SPOKE_POOL, data: "0xb0" as Hex },
        ],
      })),
      status: vi.fn(async () => status),
    }
    live.provider = provider
    live.session = openTestSession()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    session().runtime.stop()
    container.remove()
    vi.useRealTimers()
  })

  it("bridges what was typed to a fresh deposit address, approvals first, and follows it to the fill", async () => {
    await render()
    await enter("500.5")
    expect((byTestId("bridge-in-receive") as HTMLInputElement).value).toBe("499.50")
    await press("bridge-in-review")
    await press("bridge-in-send")
    await settle()

    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inputToken: BASE_USDC,
        outputToken: L1_DAI,
        inputAmount: 500_500_000n,
        recipient: FRESH,
        depositor: ACCOUNT,
      }),
    )
    expect(sent.txs.map((tx) => tx.data)).toEqual(["0xa0", "0xb0"])
    expect(onSent).toHaveBeenCalledWith(DEPOSIT)

    status = { status: "filled", fillTxHash: `0x${"03".repeat(32)}` as Hex }
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect((await session().bridgeIns.get(DEPOSIT))?.status).toBe("filled")
  })

  it("reviews without the wallet: only Bridge in takes an address and sends", async () => {
    await render()
    await enter("500.5")
    await press("bridge-in-review")
    expect(fact(moveCopy.send)).toBe("500.50 USDC") // debt-check-ignore: a figure, not copy
    expect(recipient).not.toHaveBeenCalled()
    expect(sent.txs).toEqual([])
    expect(onSent).not.toHaveBeenCalled()
    // Every quote so far is priced to the wallet itself, not to a deposit address.
    for (const [request] of provider.quote.mock.calls)
      expect(request).toMatchObject({ recipient: ACCOUNT })

    await press("bridge-in-send")
    await settle()
    expect(recipient).toHaveBeenCalledOnce()
    expect(sent.txs).toHaveLength(2)
  })

  it("sends exactly what the review totals when the From side is typed", async () => {
    await render()
    await enter("20")
    await press("bridge-in-review")
    expect(fact(moveCopy.total)).toBe("$20")
    await press("bridge-in-send")
    await settle()
    const [request] = provider.quote.mock.lastCall!
    expect(request).toMatchObject({ inputAmount: 20_000_000n, recipient: FRESH })
    expect(request.outputAmount).toBeUndefined()
    const saved = await session().bridgeIns.get(DEPOSIT)
    expect(saved).toMatchObject({ inputAmount: "20000000", recipient: FRESH, symbol: "USDC" })
    // The origin wallet joins the saved wallets.
    await vi.waitFor(async () =>
      expect(await session().contacts.all()).toMatchObject([
        { address: ACCOUNT, l1Wallet: { provenance: "deposit-attested" } },
      ]),
    )
  })

  it("charges the bridge fee plus the deposit fee as the fee, Send less Receive", async () => {
    await render(undefined, { depositFee: "0.4" })
    await enter("20")
    expect(byTestId("bridge-in-fee")?.textContent).toContain("$0.90")
    expect((byTestId("bridge-in-receive") as HTMLInputElement).value).toBe("19.10")
    await press("bridge-in-review")
    expect(fact(reviewCopy.fee)).toBe("$0.90")
    expect(fact(moveCopy.send)).toBe("20 USDC") // debt-check-ignore: a figure, not copy
    expect(fact(moveCopy.receive)).toBe("≈ 19.10 DAI") // debt-check-ignore: a figure, not copy
  })

  it("charges a dollar coin's whole loss to what lands, whatever fee the provider names", async () => {
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementation(async (request) => ({
      ...(await quote(request)),
      fee: 23_407n,
    }))
    await render(undefined, { depositFee: "0.4" })
    await enter("20")
    await press("bridge-in-review")
    expect(fact(reviewCopy.fee)).toBe("$0.90")
    expect(fact(moveCopy.receive)).toBe("≈ 19.10 DAI") // debt-check-ignore: a figure, not copy
  })

  it("charges for a typed To landing with the deposit fee on top", async () => {
    await render(undefined, { depositFee: "0.4" })
    await enter("100", "bridge-in-receive")
    expect((byTestId("bridge-in-amount") as HTMLInputElement).value).toBe("100.9")
  })

  it("stays on the amount step when Review's quote costs more than the balance", async () => {
    await render()
    await enter("100", "bridge-in-receive")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(async (request) => ({
      ...(await quote(request)),
      inputAmount: 1_000_100_000n,
      maxInputAmount: 1_000_100_000n,
    }))
    await press("bridge-in-review")
    expect(byTestId("bridge-in-send")).toBeNull()
    expect(byTestId("bridge-in-review")).toHaveProperty("disabled", true)
  })

  it("stays on the amount step when Review's quote fails", async () => {
    await render()
    await enter("100", "bridge-in-receive")
    provider.quote.mockRejectedValueOnce(new Error("quote down"))
    await press("bridge-in-review")
    expect(byTestId("bridge-in-send")).toBeNull()
    expect(byTestId("bridge-in-review")).toHaveProperty("disabled", true)
  })

  /** Types `amount` in From, reviews it, and presses Bridge in. */
  const bridgeIn = async (amount = "20") => {
    await enter(amount)
    await press("bridge-in-review")
    await press("bridge-in-send")
    await settle()
  }

  describe("once the wallet returns the bridge call's hash", () => {
    it("saves the record and shows its status without waiting for the bridge call's receipt", async () => {
      await render()
      await bridgeIn()
      // Only the approval's receipt is waited on.
      expect(chain.waited).toEqual([APPROVE])
      expect(await session().bridgeIns.get(DEPOSIT)).toMatchObject({
        status: "pending",
        recipient: FRESH,
        call: { to: SPOKE_POOL, data: "0xb0" },
        nonceHint: 7,
        quoteExpiresAt: expect.any(Number),
      })
      expect(onSent).toHaveBeenCalledWith(DEPOSIT)
      expect(byTestId("bridge-in-send")).toBeNull()
    })

    it("keeps the hash and its status, and never sends again, when saving fails", async () => {
      const broken = new Error("disk full")
      live.create = async () => Promise.reject(broken)
      await render()
      await bridgeIn()
      expect(showReportableError).toHaveBeenCalledWith(broken, "deposit:bridge-in")
      expect(onSent).toHaveBeenCalledWith(DEPOSIT)
      expect(byTestId("bridge-in-send")).toBeNull()
      expect(sent.txs).toHaveLength(2)
    })
  })

  it("stops at a reverted approval, before the bridge call", async () => {
    chain.approval = "reverted"
    await render()
    await bridgeIn()
    expect(sent.txs).toHaveLength(1)
    expect(showReportableError).toHaveBeenCalledOnce()
    expect(onSent).not.toHaveBeenCalled()
    expect(await session().bridgeIns.all()).toEqual([])
  })

  it("goes back to the review, sending nothing, when the bridge price drops", async () => {
    await render()
    await enter("20")
    await press("bridge-in-review")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(async (request) => {
      const fresh = await quote(request)
      return { ...fresh, outputAmount: fresh.outputAmount - 10n ** 18n }
    })
    await press("bridge-in-send")
    await settle()
    expect(sent.txs).toEqual([])
    expect(onSent).not.toHaveBeenCalled()
    expect(byTestId("bridge-in-repriced")).not.toBeNull()
    // The review shows the fresh figures; Bridge in again sends them.
    expect(fact(moveCopy.receive)).toBe("≈ 18 DAI") // debt-check-ignore: a figure, not copy
    await press("bridge-in-send")
    await settle()
    expect(sent.txs).toHaveLength(2)
  })

  it("sends a fresh quote that lands at most 1% less than the review", async () => {
    await render()
    await enter("20")
    await press("bridge-in-review")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(async (request) => {
      const fresh = await quote(request)
      return { ...fresh, outputAmount: (fresh.outputAmount * 995n) / 1000n }
    })
    await press("bridge-in-send")
    await settle()
    expect(byTestId("bridge-in-repriced")).toBeNull()
    expect(sent.txs).toHaveLength(2)
  })

  it("quotes again once the approval lands, and signs that quote's bridge call", async () => {
    await render()
    await enter("20")
    await press("bridge-in-review")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(quote).mockImplementationOnce(async (request) => {
      const fresh = await quote(request)
      return { ...fresh, expiresAt: 123, txs: [{ ...fresh.txs[1], data: "0xb1" as Hex }] }
    })
    await press("bridge-in-send")
    await settle()
    expect(sent.txs.map((tx) => tx.data)).toEqual(["0xa0", "0xb1"])
    expect(await session().bridgeIns.get(DEPOSIT)).toMatchObject({
      call: { to: SPOKE_POOL, data: "0xb1" },
      quoteExpiresAt: 123,
    })
  })

  it("goes back to the review, the approval kept, when the quote after it is worse", async () => {
    await render()
    await enter("20")
    await press("bridge-in-review")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(quote).mockImplementationOnce(async (request) => {
      const fresh = await quote(request)
      return { ...fresh, outputAmount: fresh.outputAmount - 10n ** 18n }
    })
    await press("bridge-in-send")
    await settle()
    expect(sent.txs.map((tx) => tx.data)).toEqual(["0xa0"])
    expect(onSent).not.toHaveBeenCalled()
    expect(byTestId("bridge-in-repriced")).not.toBeNull()
  })

  describe("paying a request", () => {
    it("shows the most the bridge may pull as From, and goes back to the review when it rises", async () => {
      const quote = provider.quote.getMockImplementation()!
      provider.quote.mockImplementation(async (request) => ({
        ...(await quote(request)),
        maxInputAmount: 20_600_000n,
      }))
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      expect(fact(moveCopy.send)).toBe("20.60 USDC") // debt-check-ignore: a figure, not copy
      provider.quote.mockImplementationOnce(async (request) => ({
        ...(await quote(request)),
        maxInputAmount: 20_900_000n,
      }))
      await press("bridge-in-send")
      await settle()
      expect(provider.quote).toHaveBeenLastCalledWith(
        expect.objectContaining({ outputAmount: 20n * 10n ** 18n, recipient: FRESH }),
      )
      expect(sent.txs).toEqual([])
      expect(byTestId("bridge-in-repriced")).not.toBeNull()
      expect(fact(moveCopy.send)).toBe("20.90 USDC") // debt-check-ignore: a figure, not copy
    })

    it("sends a fresh quote that pulls at most 1% more than the review", async () => {
      const quote = provider.quote.getMockImplementation()!
      provider.quote.mockImplementation(async (request) => ({
        ...(await quote(request)),
        maxInputAmount: 20_600_000n,
      }))
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      provider.quote.mockImplementationOnce(async (request) => ({
        ...(await quote(request)),
        maxInputAmount: 20_800_000n,
      }))
      await press("bridge-in-send")
      await settle()
      expect(byTestId("bridge-in-repriced")).toBeNull()
      expect(sent.txs).toHaveLength(2)
    })

    it("saves nothing on this device and follows the payment in session memory", async () => {
      provider.status = vi.fn(async () => undefined)
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      await press("bridge-in-send")
      await settle()
      expect(onSent).toHaveBeenCalledWith(DEPOSIT)
      expect(await session().bridgeIns.all()).toEqual([])
      expect(await session().contacts.all()).toEqual([])
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(provider.status).toHaveBeenCalledWith(8453, DEPOSIT)
      expect(await session().bridgeIns.all()).toEqual([])
      const followed = session().paymentBridgeIns.list.get()
      expect(followed.map((p) => p.record.originTxHash)).toEqual([DEPOSIT])
    })
  })
})
