import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { RequestStorage, PaymentRequest } from "../../src/core/storages/RequestStorage"
import type { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import { globalEventEmitter } from "../../src/core/services/GlobalEventEmitter"
import { usePaymentRequestRecords } from "../../src/hooks/usePaymentRequestRecords"
import { useTransactionRecords } from "../../src/hooks/useTransactionRecords"

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
})

it("shares request reads across incoming/outgoing consumers and releases the listener after both leave", async () => {
  const list = vi.fn(async () => [] as PaymentRequest[])
  const off = vi.fn()
  let changed!: () => void
  const subscribe = vi.fn((listener: () => void) => {
    changed = listener
    return off
  })
  const store = { list, subscribe } as unknown as RequestStorage
  const Consumer = () => {
    const { records } = usePaymentRequestRecords(store)
    return <output>{records?.length ?? "loading"}</output>
  }
  await act(async () =>
    root.render(
      <>
        <Consumer />
        <Consumer />
      </>,
    ),
  )
  expect(list).toHaveBeenCalledOnce()
  expect(subscribe).toHaveBeenCalledOnce()
  expect(host.textContent).toBe("00")
  await act(async () => changed())
  expect(list).toHaveBeenCalledTimes(2)
  await act(async () => root.render(<Consumer />))
  expect(off).not.toHaveBeenCalled()
  await act(async () => root.render(null))
  expect(off).toHaveBeenCalledOnce()
  await act(async () => root.render(<Consumer />))
  expect(list).toHaveBeenCalledTimes(3)
  expect(subscribe).toHaveBeenCalledTimes(2)
})

it("shares one transaction event listener and reads once per update without a polling timer", async () => {
  vi.useFakeTimers()
  const getTransactions = vi.fn(async () => [])
  const store = { getTransactions } as unknown as TransactionStorage
  const baseline = globalEventEmitter.listenerCount("transactionsUpdated")
  const Consumer = () => {
    useTransactionRecords(store)
    return null
  }
  await act(async () =>
    root.render(
      <>
        <Consumer />
        <Consumer />
      </>,
    ),
  )
  expect(getTransactions).toHaveBeenCalledOnce()
  expect(globalEventEmitter.listenerCount("transactionsUpdated")).toBe(baseline + 1)
  await act(async () => globalEventEmitter.emitTransactionsUpdated())
  expect(getTransactions).toHaveBeenCalledTimes(2)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(getTransactions).toHaveBeenCalledTimes(2)
  await act(async () => root.render(null))
  expect(globalEventEmitter.listenerCount("transactionsUpdated")).toBe(baseline)
  vi.useRealTimers()
})
