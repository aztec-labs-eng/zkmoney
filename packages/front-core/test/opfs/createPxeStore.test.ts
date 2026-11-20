import { afterEach, describe, expect, it, vi } from "vitest"

const { open } = vi.hoisted(() => ({ open: vi.fn(async (..._args: unknown[]) => ({})) }))
vi.mock("@aztec-labs/kv-store/sqlite-opfs", async () => ({
  ...(await vi.importActual<object>("@aztec-labs/kv-store/sqlite-opfs")),
  AztecSQLiteOPFSStore: { open },
}))

vi.resetModules()
const { createPxeStore, opfsAvailable } = await import("../../src/opfs/createPxeStore")

const ROLLUP = "0x" + "a".repeat(40)
const DIGEST = "0123456789abcdef0123456789abcdef"

function stubStorage(getDirectory: () => Promise<unknown>) {
  Object.defineProperty(navigator, "storage", { value: { getDirectory }, configurable: true })
  Object.defineProperty(navigator, "locks", { value: { request: vi.fn() }, configurable: true })
}

const privateMode = () =>
  stubStorage(() => Promise.reject(new DOMException("unknown transient reason", "UnknownError")))

afterEach(() => open.mockClear())

describe("opfsAvailable", () => {
  it("is true where the origin has a storage directory and Web Locks", async () => {
    stubStorage(async () => ({}))
    expect(await opfsAvailable()).toBe(true)
  })

  it("is false when getDirectory rejects, as in Safari's private mode", async () => {
    privateMode()
    expect(await opfsAvailable()).toBe(false)
  })
})

describe("createPxeStore", () => {
  it("opens a custom node's store under digest-suffixed names, with its key", async () => {
    stubStorage(async () => ({}))
    const key = new Uint8Array(32).fill(7)
    await createPxeStore(ROLLUP, DIGEST, key)
    expect(open.mock.calls[0]!.slice(1)).toEqual([
      `pxe_data_${ROLLUP}_${DIGEST}`,
      false,
      `.aztec-kv-pxe-${ROLLUP}_${DIGEST}`,
      key,
    ])
  })

  it("opens an in-memory store when getDirectory rejects, as in Safari's private mode", async () => {
    privateMode()
    await createPxeStore(ROLLUP, undefined)
    expect(open.mock.calls[0]!.slice(1)).toEqual([undefined, true])
  })
})
