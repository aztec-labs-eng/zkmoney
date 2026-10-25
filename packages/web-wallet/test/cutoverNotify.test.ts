import { afterEach, describe, expect, it, vi } from "vitest"

const shown = vi.fn()
class FakeNotification {
  static permission = "granted"
  static requestPermission = vi.fn(async () => "granted")
  constructor(title: string, opts: { body: string }) {
    shown(title, opts.body)
  }
}
vi.stubGlobal("Notification", FakeNotification)

const { armNotify, notifyIfArmed, notifySupported } = await import(
  "../src/features/cutover/notify"
)

const userAgent = (ua: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua)

afterEach(() => {
  vi.restoreAllMocks()
  shown.mockClear()
})

describe("notify me when ready", () => {
  it("shows the notice once after the user asks", () => {
    userAgent("Mozilla/5.0 (Macintosh)")
    notifyIfArmed("Upgrade complete", "Done")
    expect(shown).not.toHaveBeenCalled()
    armNotify()
    notifyIfArmed("Upgrade complete", "Done")
    notifyIfArmed("Upgrade complete", "Done")
    expect(shown).toHaveBeenCalledOnce()
  })

  it("is not offered where a page cannot show a notification", () => {
    userAgent("Mozilla/5.0 (Linux; Android 14)")
    expect(notifySupported()).toBe(false)
    armNotify()
    notifyIfArmed("Upgrade complete", "Done")
    expect(shown).not.toHaveBeenCalled()
  })
})
