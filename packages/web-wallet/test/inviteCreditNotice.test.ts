import { beforeEach, describe, expect, it, vi } from "vitest"
import { AppNotificationStore, type IStorageAdapter } from "@obsidion/front-core"
import {
  INVITE_POLL_MS,
  inviteCreditNotice,
} from "../src/features/notifications/inviteCreditNotice"

describe("inviteCreditNotice", () => {
  const items = new Map<string, string>()
  const storage = {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => void items.set(key, value),
  } as IStorageAdapter
  let notificationStore: AppNotificationStore
  const status = vi.fn<() => Promise<{ pending: number; credited: number }>>()
  const notice = () => inviteCreditNotice({ account: "0xAbC", status, notificationStore, storage })

  beforeEach(() => {
    vi.useFakeTimers()
    items.clear()
    notificationStore = new AppNotificationStore(storage)
    status.mockReset()
  })

  it("polls while a referral is pending and posts one notice on the first credit", async () => {
    status.mockResolvedValue({ pending: 1, credited: 0 })
    notice().show()
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS)
    expect(status).toHaveBeenCalledTimes(2)
    expect(notificationStore.list()).toEqual([])

    status.mockResolvedValue({ pending: 1, credited: 1 })
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS * 3)
    expect(status).toHaveBeenCalledTimes(3)
    const [posted] = notificationStore.list()
    expect(posted).toMatchObject({
      description: "Your own tag is free",
      target: { type: "invite.credited" },
    })

    await notificationStore.remove(posted!.id)
    notice().show()
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS)
    expect(status).toHaveBeenCalledTimes(3)
    expect(notificationStore.list()).toEqual([])
  })

  it("pauses while the tab is hidden and stops once no referral is pending", async () => {
    status.mockResolvedValue({ pending: 1, credited: 0 })
    const poller = notice()
    poller.show()
    poller.hide()
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS * 3)
    expect(status).toHaveBeenCalledTimes(1)

    status.mockResolvedValue({ pending: 0, credited: 0 })
    poller.show()
    await vi.advanceTimersByTimeAsync(INVITE_POLL_MS * 3)
    expect(status).toHaveBeenCalledTimes(2)
  })
})
