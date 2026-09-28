/**
 * The operations resolver under a refused session: a receipt request still outstanding when the
 * session is refused writes nothing when it lands, and disposal resolves only once that pass ended.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec/stdlib/tx"

const h = vi.hoisted(() => ({ status: "ready" as "booting" | "ready" | "error" }))
vi.mock("../src/ui/PxeBoot", () => ({ usePxeBoot: () => ({ bootStatus: h.status }) }))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<object>()),
  useAztecContext: () => ({ obsidionWallet: undefined }),
}))

import { getActiveStorageId } from "../src/platform/storage/activeStorage"
import { getOperationStore } from "../src/features/operations/operations"
import {
  OperationsMount,
  disposeOperationsResolver,
} from "../src/features/operations/OperationsMount"

const HASH = `0x${"00".repeat(31)}ab`

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

it("a receipt landing after the refusal writes nothing, and disposal waits for it", async () => {
  const store = getOperationStore()
  vi.spyOn(store, "failInterrupted").mockResolvedValue()
  await store.begin({
    operationId: "op-sent",
    flow: "send",
    summary: "$5",
    scope: getActiveStorageId(),
  })
  await store.markSent("op-sent", HASH)
  store.release("op-sent")
  expect(store.unowned().map((r) => r.operationId)).toEqual(["op-sent"])

  let answer!: (receipt: unknown) => void
  const outstanding = new Promise((resolve) => (answer = resolve))
  const getTxReceipt = vi.fn(() => outstanding)
  const node = { getTxReceipt } as never
  const container = document.createElement("div")
  const root = createRoot(container)
  await act(async () => root.render(<OperationsMount node={node} />))
  await vi.waitFor(() => expect(getTxReceipt).toHaveBeenCalledTimes(1))

  let disposed = false
  const disposing = disposeOperationsResolver().then(() => {
    disposed = true
  })
  await new Promise((r) => setTimeout(r, 0))
  expect(disposed).toBe(false)

  answer({ status: TxStatus.DROPPED })
  await disposing
  expect(disposed).toBe(true)
  expect(store.get("op-sent")?.state).toBe("sent")
  expect(store.get("op-sent")?.cause).toBeUndefined()
  await act(async () => root.unmount())
})
