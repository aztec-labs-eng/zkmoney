import { describe, expect, it, vi } from "vitest"
import { createLiveRefresher } from "../../../../src/features/paylink/liveRefresh"

function harness(opts: { visible?: boolean } = {}) {
  let visible = opts.visible ?? true
  let visibilityListener: (() => void) | undefined
  const pushListeners: Array<() => void> = []
  const resolvers: Array<() => void> = []
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve)
      }),
  )
  vi.useFakeTimers()
  const live = createLiveRefresher({
    refresh,
    intervalMs: 1000,
    isVisible: () => visible,
    onVisibilityChange: (l) => {
      visibilityListener = l
      return () => {
        visibilityListener = undefined
      }
    },
    subscribe: [
      (l) => {
        pushListeners.push(l)
        return () => {}
      },
    ],
  })
  return {
    live,
    refresh,
    setVisible(v: boolean) {
      visible = v
      visibilityListener?.()
    },
    push() {
      for (const l of pushListeners) l()
    },
    async settleOne() {
      resolvers.shift()?.()
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

describe("createLiveRefresher", () => {
  it("polls on the interval only while visible and refreshes immediately on return", async () => {
    const h = harness()
    h.live.start()
    expect(h.refresh).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1000)
    expect(h.refresh).toHaveBeenCalledTimes(1)
    await h.settleOne()
    h.setVisible(false)
    vi.advanceTimersByTime(5000)
    expect(h.refresh).toHaveBeenCalledTimes(1)
    h.setVisible(true)
    expect(h.refresh).toHaveBeenCalledTimes(2)
    await h.settleOne()
    vi.advanceTimersByTime(1000)
    expect(h.refresh).toHaveBeenCalledTimes(3)
    h.live.stop()
    vi.useRealTimers()
  })

  it("never overlaps refreshes: triggers during a refresh collapse into one follow-up", async () => {
    const h = harness()
    h.live.start()
    h.live.trigger()
    expect(h.refresh).toHaveBeenCalledTimes(1)
    h.push()
    h.push()
    vi.advanceTimersByTime(3000)
    expect(h.refresh).toHaveBeenCalledTimes(1)
    await h.settleOne()
    expect(h.refresh).toHaveBeenCalledTimes(2)
    await h.settleOne()
    expect(h.refresh).toHaveBeenCalledTimes(2)
    h.live.stop()
    vi.useRealTimers()
  })

  it("does nothing after stop, including a store push", async () => {
    const h = harness()
    h.live.start()
    h.live.stop()
    h.push()
    vi.advanceTimersByTime(3000)
    h.live.trigger()
    expect(h.refresh).toHaveBeenCalledTimes(0)
    vi.useRealTimers()
  })

  it("does not start the timer while hidden", () => {
    const h = harness({ visible: false })
    h.live.start()
    vi.advanceTimersByTime(3000)
    expect(h.refresh).toHaveBeenCalledTimes(0)
    h.live.stop()
    vi.useRealTimers()
  })
})
