import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ReceiveCode } from "../src/features/receive/receiveCode"

const state = vi.hoisted(() => ({
  wallet: {},
  contractService: {},
  tokenService: {},
  contacts: [],
  open: vi.fn(),
  current: vi.fn(),
  next: vi.fn(),
  generate: vi.fn(),
  find: vi.fn(),
  receives: vi.fn(),
  balance: vi.fn(),
  tokenMeta: vi.fn(),
  wake: vi.fn(),
  changed: undefined as (() => void) | undefined,
}))
vi.mock("@aztec/aztec.js/fields", () => ({ Fr: {} }))
vi.mock("@obsidion/front-core", () => ({
  RequestStorage: {
    get: () => ({
      findById: state.find,
      subscribe: (changed: () => void) => {
        state.changed = changed
        return () => {
          state.changed = undefined
        }
      },
    }),
  },
  SIPADepositStore: { get: () => ({ load: async () => {}, get: () => undefined }) },
  TransactionStorage: { get: () => ({ findReceivesByRequestId: state.receives }) },
  isUnfundedSipaDeposit: () => true,
  payerAddedToContacts: () => false,
  payerForPaidLink: () => undefined,
  useAssetContext: () => ({ tokenService: state.tokenService }),
  useAztecContext: () => ({ rollupAddress: "rollup", obsidionWallet: state.wallet }),
  useContactsDirectory: () => state.contacts,
  useContractServiceContext: () => ({ contractService: state.contractService }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/deposit/l1DepositTokenBalance", () => ({
  readL1TokenBalance: state.balance,
}))
vi.mock("../src/features/deposit/loadDepositFacts", () => ({
  sipaFundingTokens: () => [{ address: "token", decimals: 18 }],
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ tokenMeta: state.tokenMeta, wakeDeposit: state.wake }),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "river", address: "account" }),
}))
vi.mock("../src/features/requests/requestLinkCreation", () => ({
  createAndStoreRequestLink: vi.fn(),
  requestLinkOrigin: () => "https://wallet.test",
}))
vi.mock("../src/features/receive/receiveCode", () => ({
  CODE_ADDRESS_MAX_AGE_MS: 1000,
  codeIsStale: () => false,
  receiveCodeKey: () => "receive-code",
  openCode: state.open,
  currentCode: state.current,
  nextCode: state.next,
  generateRequestCode: state.generate,
}))
const { useReceiveCode } = await import("../src/features/receive/useReceiveCode")
const code: ReceiveCode = {
  requestId: "request",
  url: "https://wallet.test/request",
  amount: 0,
  address: `0x${"11".repeat(20)}`,
  expiresAt: Number.MAX_SAFE_INTEGER,
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
let container: HTMLDivElement
let root: Root | undefined
function Probe({ enabled = true }: { enabled?: boolean }) {
  const receive = useReceiveCode(enabled)
  return <output>{receive.code?.requestId}</output>
}
const render = (enabled = true) => act(async () => root!.render(<Probe enabled={enabled} />))
const change = () => act(async () => state.changed?.())
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const unmount = async () => {
  await act(async () => root?.unmount())
  root = undefined
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  state.open.mockResolvedValue(code)
  state.current.mockResolvedValue(code)
  state.next.mockResolvedValue({ ...code, requestId: "next" })
  state.find.mockResolvedValue({ status: "pending" })
  state.receives.mockResolvedValue([])
  state.balance.mockResolvedValue(0n)
  state.tokenMeta.mockResolvedValue({})
  state.wake.mockResolvedValue(undefined)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await unmount()
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
})
describe("receive code lifecycle", () => {
  it.each(["unmounted", "disabled"])(
    "stops replacement retries after Receive is %s",
    async (mode) => {
      const replacement = deferred<ReceiveCode>()
      state.next.mockReturnValueOnce(replacement.promise)
      await render()
      state.find.mockResolvedValue({ status: "fulfilled", amount: 12 })
      await change()
      expect(state.next).toHaveBeenCalledTimes(1)
      if (mode === "unmounted") await unmount()
      else await render(false)
      await act(async () => replacement.reject(new Error("offline")))
      await tick(60_000)
      expect(state.next).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it("keeps one Ethereum balance read in flight across slow polls", async () => {
    const balance = deferred<bigint>()
    state.balance.mockReturnValueOnce(balance.promise)
    await render()
    await tick(60_000)
    expect(state.balance).toHaveBeenCalledTimes(1)
    expect(state.tokenMeta).toHaveBeenCalledTimes(1)
    await unmount()
    await act(async () => balance.resolve(1n))
    expect(state.next).not.toHaveBeenCalled()
  })

  it("coalesces refreshes while an addressless code is being upgraded", async () => {
    const refreshing = deferred<ReceiveCode>()
    state.open.mockResolvedValue({ ...code, address: undefined })
    state.current.mockReturnValueOnce(refreshing.promise)
    await render()
    await tick(60_000)
    expect(state.current).toHaveBeenCalledTimes(1)
    await act(async () => refreshing.resolve(code))
    expect(state.current).toHaveBeenCalledTimes(1)
  })

  it("does not replace a code when its fulfillment read finishes after unmount", async () => {
    const receives = deferred<unknown[]>()
    await render()
    state.find.mockResolvedValue({ status: "fulfilled", amount: 12, fulfillmentTxHash: "tx" })
    state.receives.mockReturnValueOnce(receives.promise)
    await change()
    expect(state.receives).toHaveBeenCalledTimes(1)
    await unmount()
    await act(async () => receives.resolve([{ txHash: "tx", token: { amount: 12, price: 1 } }]))
    expect(state.next).not.toHaveBeenCalled()
  })

  it("rechecks a fulfillment change that arrives during a store read", async () => {
    const lookup = deferred<{ status: string }>()
    state.find.mockReturnValueOnce(lookup.promise)
    await render()
    state.find.mockResolvedValue({ status: "fulfilled", amount: 12 })
    await change()
    await act(async () => lookup.resolve({ status: "pending" }))
    expect(state.next).toHaveBeenCalledTimes(1)
  })
})
