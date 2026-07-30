import { describe, expect, it, vi } from "vitest"
import {
  XmtpLifecycle,
  messagingCapability,
  type XmtpClientHandle,
  type XmtpLockManager,
  type XmtpUiState,
} from "../src/platform/xmtp/xmtpLifecycle"

/** In-process Web Locks fake: one exclusive lock, FIFO queue, pending requests abortable. */
class FakeLocks implements XmtpLockManager {
  private holding = false
  private queue: Array<{ run: () => void; signal?: AbortSignal }> = []

  request(
    _name: string,
    options: { signal?: AbortSignal },
    cb: (lock: unknown) => Promise<void>,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const entry = {
        signal: options.signal,
        run: () => {
          this.holding = true
          void Promise.resolve()
            .then(() => cb({}))
            .then(resolve, reject)
            .finally(() => {
              this.holding = false
              this.pump()
            })
        },
      }
      if (entry.signal?.aborted) return reject(new DOMException("aborted", "AbortError"))
      entry.signal?.addEventListener("abort", () => {
        const i = this.queue.indexOf(entry)
        if (i >= 0) {
          this.queue.splice(i, 1)
          reject(new DOMException("aborted", "AbortError"))
        }
      })
      this.queue.push(entry)
      this.pump()
    })
  }

  private pump(): void {
    if (this.holding) return
    const next = this.queue.shift()
    if (next) next.run()
  }
}

const DB_KEY = new Uint8Array(32).fill(7)

interface TabOptions {
  createClient?: (key: Uint8Array) => Promise<XmtpClientHandle>
  deriveDbKey?: () => Promise<Uint8Array>
}

/** A simulated tab: its own visibility + lifecycle over the shared lock. */
function makeTab(locks: FakeLocks, opts: TabOptions = {}) {
  let visible = true
  const visibilityListeners = new Set<() => void>()
  const states: XmtpUiState[] = []
  const close = vi.fn()
  const createClient = vi.fn(opts.createClient ?? (async () => ({ close })))
  const lifecycle = new XmtpLifecycle({
    locks,
    isVisible: () => visible,
    onVisibilityChange: (cb) => {
      visibilityListeners.add(cb)
      return () => visibilityListeners.delete(cb)
    },
    deriveDbKey: opts.deriveDbKey ?? (async () => DB_KEY),
    createClient,
    onState: (s) => states.push(s),
  })
  return {
    lifecycle,
    states,
    createClient,
    close,
    setVisible(next: boolean) {
      visible = next
      for (const cb of [...visibilityListeners]) cb()
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("XmtpLifecycle", () => {
  it("a single visible tab acquires the lock and constructs the client once", async () => {
    const locks = new FakeLocks()
    const tab = makeTab(locks)
    tab.lifecycle.start()
    await flush()
    expect(tab.createClient).toHaveBeenCalledTimes(1)
    expect(tab.states.at(-1)).toBe("leader")
  })

  it("a second visible tab stays 'another-tab' and never constructs a client", async () => {
    const locks = new FakeLocks()
    const a = makeTab(locks)
    const b = makeTab(locks)
    a.lifecycle.start()
    await flush()
    b.lifecycle.start()
    await flush()
    expect(a.states.at(-1)).toBe("leader")
    expect(b.states.at(-1)).toBe("another-tab")
    expect(b.createClient).not.toHaveBeenCalled()
  })

  it("leader going hidden closes the client, releases the lock, and the waiting tab promotes", async () => {
    const locks = new FakeLocks()
    const a = makeTab(locks)
    const b = makeTab(locks)
    a.lifecycle.start()
    await flush()
    b.lifecycle.start()
    await flush()

    a.setVisible(false)
    await flush()
    expect(a.close).toHaveBeenCalledTimes(1)
    expect(b.states.at(-1)).toBe("leader")
    expect(b.createClient).toHaveBeenCalledTimes(1)
  })

  it("a hidden waiter withdraws its pending request; becoming visible re-requests", async () => {
    const locks = new FakeLocks()
    const a = makeTab(locks)
    const b = makeTab(locks)
    a.lifecycle.start()
    await flush()
    b.lifecycle.start()
    await flush()

    // B hides while pending, then A hides: nobody may promote a hidden tab.
    b.setVisible(false)
    await flush()
    a.setVisible(false)
    await flush()
    expect(b.createClient).not.toHaveBeenCalled()

    // B visible again → acquires the now-free lock.
    b.setVisible(true)
    await flush()
    expect(b.states.at(-1)).toBe("leader")
  })

  it("stop() closes the client, releases the lock, and lands on 'off'", async () => {
    const locks = new FakeLocks()
    const a = makeTab(locks)
    const b = makeTab(locks)
    a.lifecycle.start()
    await flush()
    b.lifecycle.start()
    await flush()

    a.lifecycle.stop()
    await flush()
    expect(a.close).toHaveBeenCalledTimes(1)
    expect(a.states.at(-1)).toBe("off")
    expect(b.states.at(-1)).toBe("leader")
  })

  it("construction failure lands on 'unsupported' and frees the lock for other tabs", async () => {
    const locks = new FakeLocks()
    const a = makeTab(locks, {
      createClient: async () => {
        throw new Error("no OPFS")
      },
    })
    const b = makeTab(locks)
    a.lifecycle.start()
    await flush()
    expect(a.states.at(-1)).toBe("unsupported")

    b.lifecycle.start()
    await flush()
    expect(b.states.at(-1)).toBe("leader")
  })

  it("never constructs a client without a 32-byte derived db key", async () => {
    const locks = new FakeLocks()
    const tab = makeTab(locks, { deriveDbKey: async () => new Uint8Array(16) })
    tab.lifecycle.start()
    await flush()
    expect(tab.createClient).not.toHaveBeenCalled()
    expect(tab.states.at(-1)).toBe("unsupported")

    const good = makeTab(locks)
    good.lifecycle.start()
    await flush()
    expect(good.createClient).toHaveBeenCalledWith(DB_KEY)
  })
})

describe("messagingCapability", () => {
  it("reports unsupported when the runtime lacks Worker/OPFS/locks (jsdom)", () => {
    // jsdom has no navigator.locks and no OPFS — the probe must fail closed here.
    expect(messagingCapability()).toBe("unsupported")
  })
})
