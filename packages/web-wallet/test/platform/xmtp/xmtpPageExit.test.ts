import { afterEach, describe, expect, it, vi } from "vitest"
import { leavePage } from "../../../src/platform/storage/walletStorage"
import { XmtpLifecycle, startForPage } from "../../../src/platform/xmtp/xmtpLifecycle"
import { FakeLocks } from "../../support/fakeLocks"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A visible leader whose client closes only when `closed` is called. */
async function leader() {
  let closed!: () => void
  const close = vi.fn(() => new Promise<void>((resolve) => (closed = resolve)))
  const lifecycle = new XmtpLifecycle({
    locks: new FakeLocks(),
    isVisible: () => true,
    onVisibilityChange: () => () => {},
    deriveDbKey: async () => new Uint8Array(32),
    createClient: async () => ({ close }),
  })
  const stop = startForPage(lifecycle)
  await flush()
  return { stop, close, closed: () => closed() }
}

afterEach(() => vi.unstubAllGlobals())

describe("startForPage", () => {
  it("holds a page exit until the client has closed", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    const tab = await leader()
    const leaving = leavePage("/claim")
    await flush()
    expect(tab.close).toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
    tab.closed()
    await leaving
    expect(assign).toHaveBeenCalledWith("/claim")
    tab.stop()
  })

  it("still holds the exit when its owner stops it first", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { assign })
    const tab = await leader()
    tab.stop()
    const leaving = leavePage("/claim")
    await flush()
    expect(assign).not.toHaveBeenCalled()
    tab.closed()
    await leaving
    expect(assign).toHaveBeenCalledWith("/claim")
  })
})
