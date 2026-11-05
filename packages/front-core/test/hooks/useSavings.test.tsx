import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { SavingsProvider } from "../../src/contexts/useSavingsContext"
import { useSavings } from "../../src/hooks/useSavings"
import type { SavingsPrice, SavingsSource } from "../../src/core/services/savings/types"
import {
  createBalanceStore,
  createBalances,
  type BalanceStore,
  type Balances,
} from "../../src/engine/balances"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { memoryStore } from "../../src/engine/store"
import { createSavingsMoves } from "../../src/engine/savingsMoves"

const ONE = 10n ** 18n
const BALANCE = { scope: "sandbox:0xcomplete", tokenAddress: "0xsav" }

function fakeSource() {
  let reads = 0
  const moves = createSavingsMoves({ db: openDatabase(memoryBackend()) })
  const source = {
    moves,
    balance: BALANCE,
    readPrice: vi.fn(async (): Promise<SavingsPrice> => {
      reads += 1
      return { sharePrice: BigInt(reads) * ONE, apy: 0.05, readAt: reads }
    }),
    quote: vi.fn(),
    move: vi.fn(async (direction, amount) => ({ direction, amount: String(amount) })),
    settle: vi.fn(),
  } as unknown as SavingsSource
  return { source }
}

let storage: BalanceStore
let balances: Balances

const holdShares = (shares: bigint, anchor = 1) =>
  act(() => storage.write(BALANCE.scope, BALANCE.tokenAddress, shares, anchor))

const wrap =
  (source: SavingsSource | null) =>
  ({ children }: { children: ReactNode }) =>
    (
      <SavingsProvider source={source} balances={balances.records}>
        {children}
      </SavingsProvider>
    )

beforeEach(() => {
  storage = createBalanceStore({ db: openDatabase(memoryBackend()) })
  balances = createBalances(
    storage.view,
    {
      network: null,
      account: memoryStore({ value: undefined, loaded: true }),
      tokens: memoryStore({ records: [], loaded: true, failed: false }),
      activeToken: memoryStore(null),
    },
    memoryStore({ syncing: false, progress: null }).readonly,
  )
})

describe("useSavings", () => {
  it("reports no Savings without a source", () => {
    const { result } = renderHook(() => useSavings(), { wrapper: wrap(null) })
    expect(result.current.available).toBe(false)
    expect(result.current.position).toBeNull()
  })

  it("values the shares the sync stored at the price read", async () => {
    const { source } = fakeSource()
    const { result } = renderHook(() => useSavings(), { wrapper: wrap(source) })
    await waitFor(() => expect(source.readPrice).toHaveBeenCalledTimes(1))
    // The price alone is not a position: the shares come from the wallet's sync.
    expect(result.current.hydrated).toBe(false)
    await holdShares(3n * ONE)
    await waitFor(() => expect(result.current.hydrated).toBe(true))
    expect(result.current.available).toBe(true)
    expect(result.current.position).toMatchObject({ shares: 3n * ONE, value: 3n * ONE, apy: 0.05 })
    expect(result.current.position?.sharesReadAt).toBe(storage.view.get().records[0]!.updatedAt)
  })

  it("moves with the stored shares, with no read of its own", async () => {
    const { source } = fakeSource()
    await holdShares(ONE)
    const { result } = renderHook(() => useSavings(), { wrapper: wrap(source) })
    await waitFor(() => expect(result.current.position?.value).toBe(ONE))
    await holdShares(5n * ONE, 2)
    await waitFor(() => expect(result.current.position?.value).toBe(5n * ONE))
    expect(source.readPrice).toHaveBeenCalledTimes(1)
  })

  it("re-reads the price after a move is sent", async () => {
    const { source } = fakeSource()
    await holdShares(ONE)
    const { result } = renderHook(() => useSavings(), { wrapper: wrap(source) })
    await waitFor(() => expect(result.current.hydrated).toBe(true))
    await act(async () => {
      await result.current.move("in", 5n, () => {})
    })
    expect(source.move).toHaveBeenCalledWith("in", 5n, expect.any(Function))
    await waitFor(() => expect(source.readPrice).toHaveBeenCalledTimes(2))
  })

  it("drops a slow read from the source it replaced, and starts the new source unread", async () => {
    await holdShares(ONE)
    const price = (sharePrice: bigint): SavingsPrice => ({ sharePrice, readAt: 0 })
    let answerOld!: (p: SavingsPrice) => void
    const { source: old } = fakeSource()
    vi.mocked(old.readPrice).mockImplementation(
      () => new Promise((resolve) => (answerOld = resolve)),
    )
    const { source: next } = fakeSource()
    let answerNext!: (p: SavingsPrice) => void
    vi.mocked(next.readPrice).mockImplementation(
      () => new Promise((resolve) => (answerNext = resolve)),
    )
    let current: SavingsSource = old
    const { result, rerender } = renderHook(() => useSavings(), {
      wrapper: ({ children }) => (
        <SavingsProvider source={current} balances={balances.records}>
          {children}
        </SavingsProvider>
      ),
    })
    current = next
    rerender()
    expect(result.current.hydrated).toBe(false)
    await act(async () => answerNext(price(7n * ONE)))
    await act(async () => answerOld(price(99n * ONE)))
    expect(result.current.position?.value).toBe(7n * ONE)
  })

  it("keeps the latest of two overlapping reads", async () => {
    await holdShares(ONE)
    const { source } = fakeSource()
    const answers: ((sharePrice: bigint) => void)[] = []
    vi.mocked(source.readPrice).mockImplementation(
      () =>
        new Promise((resolve) => answers.push((sharePrice) => resolve({ sharePrice, readAt: 0 }))),
    )
    const { result } = renderHook(() => useSavings(), { wrapper: wrap(source) })
    await waitFor(() => expect(answers).toHaveLength(1))
    act(() => void result.current.refresh())
    await act(async () => answers[1](2n * ONE))
    await act(async () => answers[0](ONE))
    expect(result.current.position?.value).toBe(2n * ONE)
  })
})
