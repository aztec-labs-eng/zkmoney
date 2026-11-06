/**
 * Bridging in pays a fresh deposit address exactly the amount asked in DAI, the fee on top: the user's
 * wallet signs the provider's approvals and then its bridge call on the origin chain, and the sheet
 * follows the bridge until it fills or comes back.
 */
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
import { BridgeInStatus } from "../../../src/features/deposit/BridgeInStatus/BridgeInStatus"
import statusCopy from "../../../src/features/deposit/BridgeInStatus/BridgeInStatus.copy"
import copy from "../../../src/features/deposit/sendFromWallet.copy"
import { fmt } from "../../../src/lib/fmt"
import moveCopy from "../../../src/ui/MoveReview.copy"
import amountCopy from "../../../src/ui/flow/AmountStep/AmountStep.copy"
import flowCopy from "../../../src/ui/flow/flow.copy"
import type { DepositTokenOption } from "../../../src/features/sipa/loadDepositFacts"

const ACCOUNT = `0x${"a1".repeat(20)}` as Address
const FRESH = `0x${"f0".repeat(20)}` as Address
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address
const L1_USDC = `0x${"0c".repeat(20)}` as Address
const L1_DAI = `0x${"da".repeat(20)}` as Address
const APPROVE = `0x${"01".repeat(32)}` as Hex
const DEPOSIT = `0x${"02".repeat(32)}` as Hex
const SPED_UP = `0x${"5e".repeat(32)}` as Hex
const SPOKE_POOL = `0x${"b5".repeat(20)}` as Address
const feeLine = (figure: string) => `${flowCopy.fee} ${figure}`
const bridged = (amount: string) => fmt(statusCopy.arrived.bridgedTitle, { amount })

const sent = vi.hoisted(() => ({ txs: [] as { to: string; data: string }[] }))
const wagmiMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useConfig: () => ({}),
}))
vi.mock("wagmi", wagmiMock) // slice-check-ignore: no WagmiProvider in the test tree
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
vi.mock("../../../src/session/l1Wallet", l1WalletMock) // slice-check-ignore: the wallet's origin-chain clients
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
vi.mock("viem", viemMock) // slice-check-ignore: the origin chain's RPC
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() })) // slice-check-ignore: pins which failures reach the error sheet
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
vi.mock("../../../src/session/session", sessionMock) // slice-check-ignore: the bridge's sessionless test tracker, over its own provider and RPC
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
  })
  const runtime = core.startRuntime([tracker], {
    db,
    milestones: { after: async () => true, reached: () => false },
    visible: core.memoryStore(true).readonly,
  })
  const contacts = core.createContacts({ db })
  return { bridgeIns, contacts, tasks: { bridgeInTracker: tracker }, wake: runtime.wake, runtime }
}

const session = () => live.session as ReturnType<typeof openTestSession>
const { originChainReader } = await import("../../../src/features/deposit/bridgeChains")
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
  const onRetry = vi.fn()
  const recipient = vi.fn(async () => FRESH)
  const onClose = vi.fn()

  const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const press = (id: string) => act(async () => byTestId(id)!.click())
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)))
  const render = (
    fixedAmount?: string,
    more: {
      needed?: (token: DepositTokenOption, amount: bigint) => bigint | undefined
      toLabel?: string
      depositMinutes?: number
    } = {},
  ) =>
    act(async () =>
      root.render(
        <BridgeInModal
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
          arriving={(_, amount) => ({ amount: String(Number(amount) / 1e18 - 0.5), symbol: "DAI" })}
          recipient={recipient}
          onSent={onSent}
          onEthereum={onEthereum}
          onRetry={onRetry}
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

  /** A review fact's value, by its label. */
  const fact = (label: string) =>
    [...document.querySelectorAll(".ww-sheet__fact")]
      .find((row) => row.querySelector("span")?.textContent === label)
      ?.querySelector("b")?.textContent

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
    expect((byTestId("bridge-in-receive") as HTMLInputElement).value).toBe("499.5")
    expect(byTestId("bridge-in-to")!.textContent).toContain(feeLine("$0.50"))

    expect(byTestId("bridge-in-to")!.textContent).toContain("DAI")
    await press("bridge-in-review")
    expect(document.body.textContent).toContain("500.50 USDC") // slice-check-ignore: a figure, not copy
    expect(document.body.textContent).toContain("USDC → DAI") // slice-check-ignore: coin names, not copy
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
    expect(onSent).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain(statusCopy.waiting.bridging)
    expect(provider.status).toHaveBeenCalledWith(8453, DEPOSIT)

    status = { status: "filled", fillTxHash: `0x${"03".repeat(32)}` as Hex }
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(document.body.textContent).toContain(bridged("500 DAI"))
    expect(document.body.textContent).toContain(copy.arrived.status)
  })

  it("sends the whole balance on MAX, the fee coming out of it", async () => {
    await render()
    await act(async () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === "MAX")!.click(),
    )
    await settle()
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputAmount: 1_000_000_000n }),
    )
    expect(document.body.textContent).not.toContain(copy.short)
    expect(byTestId("bridge-in-review")).not.toHaveProperty("disabled", true)
  })

  it("lands a request's fixed amount exactly, the fee on top", async () => {
    await render("20")
    await settle()
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ outputAmount: 20n * 10n ** 18n }),
    )
  })

  it("says the bridge did not complete when it comes back, and starts the deposit over on Try again", async () => {
    status = { status: "refunded" }
    await render()
    await enter("20")
    await press("bridge-in-review")
    await press("bridge-in-send")
    await settle()

    expect(document.body.textContent).toContain(copy.failed.title)
    expect(document.body.textContent).toContain(
      fmt(statusCopy.failed.refunded, { amount: "20 USDC", network: "Base" }),
    )
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent === copy.failed.retry)!
        .click(),
    )
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it("hands the L1 back to the direct deposit", async () => {
    await render()
    await press("transfer-asset")
    await press("picker-1")
    expect(onEthereum).toHaveBeenCalledOnce()
  })

  it("reviews without the wallet: only Bridge in takes an address and sends", async () => {
    await render(undefined, { depositMinutes: 4 })
    await enter("500.5")
    await press("bridge-in-review")
    expect(document.body.textContent).toContain(copy.bridgeTitle)
    expect(fact("Send")).toBe("500.50 USDC") // slice-check-ignore: a figure, not copy
    expect(fact("Receive")).toBe("≈ 499.5 DAI") // slice-check-ignore: a figure, not copy
    expect(fact("Fee")).toBe("$0.50")
    expect(fact("Total")).toBe("$500.50")
    // The quote's fill, then the deposit on Ethereum; never the profile's estimate.
    expect(document.body.textContent).toContain(fmt(moveCopy.arrives, { minutes: 5 }))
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
    expect(fact("Total")).toBe("$20")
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

  it("asks the bridge to land what the To side needs, and records what the review totals", async () => {
    // What must land for the typed amount to reach the balance: the deposit fee on top.
    const needed = (_: DepositTokenOption, amount: bigint) => amount + 5n * 10n ** 17n
    await render(undefined, { needed })
    await enter("100", "bridge-in-receive")
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ outputAmount: 1005n * 10n ** 17n, recipient: ACCOUNT }),
    )
    // The From side follows from the quote: 100.5 lands, the 0.5 bridge fee on top.
    expect((byTestId("bridge-in-amount") as HTMLInputElement).value).toBe("101")
    await press("bridge-in-review")
    expect(fact("Total")).toBe("$101")
    await press("bridge-in-send")
    await settle()
    // The send charges exactly the reviewed From.
    const [request] = provider.quote.mock.lastCall!
    expect(request).toMatchObject({ inputAmount: 101_000_000n, recipient: FRESH })
    expect(request.outputAmount).toBeUndefined()
    expect(await session().bridgeIns.get(DEPOSIT)).toMatchObject({
      inputAmount: "101000000",
      outputAmount: String(1005n * 10n ** 17n),
    })
  })

  it("quotes exactly what was typed in To again on Review, and reviews that quote", async () => {
    const needed = (_: DepositTokenOption, amount: bigint) => amount + 5n * 10n ** 17n
    await render(undefined, { needed })
    await enter("100", "bridge-in-receive")
    expect(provider.quote).toHaveBeenCalledTimes(1)
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(async (request) => ({
      ...(await quote(request)),
      inputAmount: 101_200_000n,
      maxInputAmount: 101_200_000n,
      fee: 700_000n,
    }))
    await press("bridge-in-review")
    expect(provider.quote).toHaveBeenCalledTimes(2)
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ outputAmount: 1005n * 10n ** 17n, recipient: ACCOUNT }),
    )
    expect(fact("Send")).toBe("101.20 USDC") // slice-check-ignore: a figure, not copy
    expect(fact("Total")).toBe("$101.20")
  })

  it("stays on the amount step when Review's quote costs more than the balance", async () => {
    await render(undefined, { needed: (_, amount) => amount })
    await enter("100", "bridge-in-receive")
    const quote = provider.quote.getMockImplementation()!
    provider.quote.mockImplementationOnce(async (request) => ({
      ...(await quote(request)),
      inputAmount: 1_000_100_000n,
      maxInputAmount: 1_000_100_000n,
    }))
    await press("bridge-in-review")
    expect(byTestId("bridge-in-send")).toBeNull()
    expect(document.body.textContent).toContain(copy.short)
  })

  it("stays on the amount step when Review's quote fails", async () => {
    await render(undefined, { needed: (_, amount) => amount })
    await enter("100", "bridge-in-receive")
    provider.quote.mockRejectedValueOnce(new Error("quote down"))
    await press("bridge-in-review")
    expect(byTestId("bridge-in-send")).toBeNull()
    expect(document.body.textContent).toContain("Couldn't get a quote")
  })

  it("names Across's fee for an amount under it, holds Review and says why when pressed", async () => {
    await render()
    provider.quote.mockRejectedValue(
      new Error(
        "Across quote returned 400: Failed to fetch swap quote: Bridge amount 3000000 is too low to cover bridge fees 3313944",
      ),
    )
    await enter("3")
    expect(byTestId("bridge-in-to")!.textContent).toContain(feeLine("$3.31"))
    expect(document.body.textContent).not.toContain("Couldn't get a quote")
    expect(byTestId("bridge-in-review")).toHaveProperty("disabled", true)
    // A disabled button takes no click; its wrapper does.
    await act(async () => (byTestId("bridge-in-review")!.parentElement as HTMLElement).click())
    expect(document.body.textContent).toContain(fmt(amountCopy.belowFee, { fee: "$3.31" }))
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
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)
    })

    it("shows no error and stays pending while the origin chain cannot be read", async () => {
      chain.receipt = async () => {
        throw new Error("rpc down")
      }
      provider.status = vi.fn(async () => undefined)
      await render()
      await bridgeIn()
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
      expect(provider.status).toHaveBeenCalled()
      expect(showReportableError).not.toHaveBeenCalled()
      expect((await session().bridgeIns.get(DEPOSIT))?.status).toBe("pending")
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)
    })

    it("says the bridge didn't go through once its origin call reverts", async () => {
      chain.receipt = async () => "reverted"
      provider.status = vi.fn(async () => undefined)
      await render()
      await bridgeIn()
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect((await session().bridgeIns.get(DEPOSIT))?.status).toBe("failed")
      expect(document.body.textContent).toContain(statusCopy.failed.notSentTitle)
    })

    it("follows a sped-up resend to its hash, the open sheet still showing it", async () => {
      chain.seen.set(DEPOSIT, 7)
      chain.receipt = async (hash) => (hash === SPED_UP ? "success" : undefined)
      provider.status = vi.fn(async (_, hash: Hex) =>
        hash === SPED_UP
          ? { status: "filled" as const, fillTxHash: `0x${"03".repeat(32)}` as Hex }
          : undefined,
      )
      await render()
      await bridgeIn()
      await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
      expect((await session().bridgeIns.get(DEPOSIT))?.nonce).toBe(7)

      chain.mined = [{ hash: SPED_UP, nonce: 7, to: SPOKE_POOL, input: "0xb0", block: 4n }]
      chain.head = 9n
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(await session().bridgeIns.get(DEPOSIT)).toBeUndefined()
      expect(await session().bridgeIns.get(SPED_UP)).toMatchObject({
        status: "filled",
        replacedHashes: [DEPOSIT],
      })
      expect(document.body.textContent).toContain(bridged("19.50 DAI"))
    })

    it("says the bridge didn't go through once another call takes its nonce", async () => {
      chain.seen.set(DEPOSIT, 7)
      provider.status = vi.fn(async () => undefined)
      await render()
      await bridgeIn()
      chain.mined = [{ hash: SPED_UP, nonce: 7, to: ACCOUNT, input: "0x", block: 1n }]
      chain.head = 1n
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect((await session().bridgeIns.get(DEPOSIT))?.status).toBe("failed")
      expect(document.body.textContent).toContain(statusCopy.failed.notSentTitle)
    })

    it("keeps the hash and its status, and never sends again, when saving fails", async () => {
      const broken = new Error("disk full")
      live.create = async () => Promise.reject(broken)
      await render()
      await bridgeIn()
      expect(showReportableError).toHaveBeenCalledWith(broken, "deposit:bridge-in")
      expect(onSent).toHaveBeenCalledWith(DEPOSIT)
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)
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
    expect(byTestId("bridge-in-repriced")!.textContent).toBe(copy.progress.repriced)
    // The review shows the fresh figures; Bridge in again sends them.
    expect(document.body.textContent).toContain("≈ 18 DAI") // slice-check-ignore: a figure, not copy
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

  it("asks to try again later, reporting nothing, when the origin chain's RPC refuses a read", async () => {
    const { HttpRequestError } = await import("viem")
    chain.waitError = new HttpRequestError({ url: "https://mainnet.base.org", status: 429 })
    await render()
    await enter("20")
    await press("bridge-in-review")
    await press("bridge-in-send")
    await settle()
    expect(sent.txs.map((tx) => tx.data)).toEqual(["0xa0"])
    expect(showReportableError).not.toHaveBeenCalled()
    expect(byTestId("bridge-in-unreachable")!.textContent).toBe(
      "Couldn't reach Base. Try again in a few minutes.",
    )
    expect(byTestId("bridge-in-send")).not.toBeNull()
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

  it("quotes nothing typed in To until the deposit fee is known", async () => {
    await render(undefined, { needed: () => undefined })
    await enter("100", "bridge-in-receive")
    expect(provider.quote).not.toHaveBeenCalled()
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
      expect(byTestId("bridge-in-from")!.textContent).toContain(
        fmt(copy.youSend, { amount: "20.60 USDC" }),
      )
      await press("bridge-in-review")
      expect(fact("Send")).toBe("20.60 USDC") // slice-check-ignore: a figure, not copy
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
      expect(fact("Send")).toBe("20.90 USDC") // slice-check-ignore: a figure, not copy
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

    it("saves nothing on this device and follows the payment while the sheet is open", async () => {
      provider.status = vi.fn(async () => undefined)
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      await press("bridge-in-send")
      await settle()
      expect(onSent).toHaveBeenCalledWith(DEPOSIT)
      expect(await session().bridgeIns.all()).toEqual([])
      expect(await session().contacts.all()).toEqual([])
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)

      provider.status = vi.fn(async () => ({
        status: "filled" as const,
        fillTxHash: `0x${"03".repeat(32)}` as Hex,
      }))
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(document.body.textContent).toContain(bridged("20 DAI"))
      expect(await session().bridgeIns.all()).toEqual([])
    })

    it("follows a payment's sped-up resend to its hash", async () => {
      chain.seen.set(DEPOSIT, 7)
      chain.receipt = async (hash) => (hash === SPED_UP ? "success" : undefined)
      provider.status = vi.fn(async (_, hash: Hex) =>
        hash === SPED_UP
          ? { status: "filled" as const, fillTxHash: `0x${"03".repeat(32)}` as Hex }
          : undefined,
      )
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      await press("bridge-in-send")
      await settle()
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)

      chain.mined = [{ hash: SPED_UP, nonce: 7, to: SPOKE_POOL, input: "0xb0", block: 2n }]
      chain.head = 3n
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(provider.status).toHaveBeenCalledWith(8453, SPED_UP)
      expect(document.body.textContent).toContain(bridged("20 DAI"))
      expect(await session().bridgeIns.all()).toEqual([])
    })

    it("says a payment whose origin call reverted didn't go through, and keeps pending on a read error", async () => {
      provider.status = vi.fn(async () => undefined)
      chain.receipt = async () => {
        throw new Error("rpc down")
      }
      await render("20", { toLabel: "bob" })
      await settle()
      await press("bridge-in-review")
      await press("bridge-in-send")
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(document.body.textContent).toContain(statusCopy.waiting.bridging)
      chain.receipt = async () => "reverted"
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      expect(document.body.textContent).toContain(statusCopy.failed.notSentTitle)
    })
  })

  describe("a sent bridge-in's status", () => {
    const HASH = `0x${"0d".repeat(32)}` as Hex
    const record = (over: Partial<BridgeInRecord>): BridgeInRecord => ({
      originTxHash: HASH,
      originChainId: 8453,
      depositor: ACCOUNT,
      recipient: FRESH,
      symbol: "USDC",
      inputAmount: "20500000",
      outputAmount: String(20n * 10n ** 18n),
      fee: "500000",
      inputDecimals: 6,
      outputSymbol: "DAI",
      outputDecimals: 18,
      status: "pending",
      startTime: 1,
      ...over,
    })
    const reopen = async (over: Partial<BridgeInRecord>, payee?: string) => {
      await act(async () =>
        root.render(
          <BridgeInStatus
            record={record(over)}
            payee={payee}
            units={{ inDecimals: 6, outDecimals: 18, outSymbol: "DAI" }}
            walletName="Rabby"
            chainName="Base"
            l1ChainName="Ethereum"
            arriving="19.5 DAI"
            onTryAgain={onRetry}
            onClose={onClose}
          />,
        ),
      )
    }

    it("says it is bridging while pending, with what left the origin chain", async () => {
      await reopen({ status: "pending" })
      const text = document.body.textContent
      expect(text).toContain(fmt(copy.waiting.title, { coin: "USDC" }))
      expect(text).toContain(
        "Approved in your wallet. From Base → Ethereum → your private balance.",
      )
      expect(text).toContain(statusCopy.waiting.bridging)
      expect(text).toContain(
        fmt(statusCopy.waiting.bridgeLeft, {
          amount: "20.50 USDC",
          place: "Base",
          network: "Ethereum",
        }),
      )
      expect(text).not.toContain(copy.failed.retry)
    })

    it("says what was bridged once filled, and what arrives", async () => {
      await reopen({ status: "filled" })
      const text = document.body.textContent
      expect(text).toContain(bridged("20 DAI"))
      expect(text).toContain(
        "Your funds reached Ethereum and are on their way to your private balance.",
      )
      expect(text).toContain(copy.arrived.status)
      expect(text).toContain(
        [
          fmt(copy.arrived.sent, { amount: "20 DAI" }),
          fmt(copy.arrived.arriving, { amount: fmt(copy.arrived.approx, { amount: "19.5 DAI" }) }),
        ].join(" · "),
      )
      await act(async () =>
        [...document.querySelectorAll("button")].find((b) => b.textContent === "Close")!.click(),
      )
      expect(onClose).toHaveBeenCalled()
    })

    it("says a bridge whose origin call never went through stayed in the wallet", async () => {
      await reopen({ status: "failed" })
      const text = document.body.textContent
      expect(text).toContain(statusCopy.failed.notSentTitle)
      expect(text).toContain(
        "What happenedThe transaction didn't go through · your 20.50 USDC stayed in your wallet",
      )
      await act(async () =>
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent === copy.failed.retry)!
          .click(),
      )
      expect(onRetry).toHaveBeenCalledOnce()
    })

    it("names the payee, not the private balance, when paying a request", async () => {
      await reopen({ status: "pending" }, "alice")
      let text = document.body.textContent
      expect(text).toContain(fmt(statusCopy.paying.title, { payee: "alice" }))
      expect(text).toContain(
        fmt(statusCopy.paying.body, {
          route: fmt(statusCopy.waiting.route, { from: "Base", to: "Ethereum" }),
          payee: "alice",
        }),
      )
      await reopen({ status: "filled" }, "alice")
      text = document.body.textContent
      expect(text).toContain(
        fmt(statusCopy.paying.arrivedBody, { network: "Ethereum", payee: "alice" }),
      )
      expect(text).toContain(fmt(statusCopy.paying.status, { payee: "alice" }))
      expect(text).toContain(fmt(statusCopy.paying.note, { payee: "alice" }))
      await reopen({ status: "expired" }, "alice")
      text = document.body.textContent
      expect(text).toContain(fmt(statusCopy.paying.retryNote, { network: "Ethereum" }))
      for (const status of ["pending", "filled", "expired"] as const) {
        await reopen({ status }, "alice")
        expect(document.body.textContent).not.toMatch(/private balance|deposit/i)
      }
    })

    it.each([
      ["refunded", "Your 20.50 USDC is back in your wallet on Base."],
      [
        "expired",
        "The bridge didn't deliver your 20.50 USDC in time. It's being returned to your wallet on Base.",
      ],
    ] as const)(
      "says a %s bridge didn't complete, and Try again starts over",
      async (end, body) => {
        await reopen({ status: end })
        const text = document.body.textContent
        expect(text).toContain(copy.failed.title)
        expect(text).toContain(body)
        expect(text).toContain(`${copy.failed.happened}${statusCopy.failed.timedOut}`)
        expect(text).toContain(fmt(statusCopy.failed.retryNote, { network: "Ethereum" }))
        expect(onRetry).not.toHaveBeenCalled()
        await act(async () =>
          [...document.querySelectorAll("button")]
            .find((b) => b.textContent === copy.failed.retry)!
            .click(),
        )
        expect(onRetry).toHaveBeenCalledOnce()
      },
    )
  })
})
