import type { AppNotificationStore, IStorageAdapter, InviteStatus } from "@obsidion/front-core"

export const INVITE_POLL_MS = 5 * 60_000

/**
 * Tells an inviter, once per account, that a friend's first deposit made their own tag free. Polls
 * while the tab is shown and a referral is pending; the server keeps no friend name to show.
 */
export function inviteCreditNotice(deps: {
  account: string
  status: () => Promise<InviteStatus>
  notificationStore: Pick<AppNotificationStore, "createIfAbsent">
  storage: Pick<IStorageAdapter, "getItem" | "setItem">
}): { show: () => void; hide: () => void } {
  const id = `invite:credited:${deps.account.toLowerCase()}`
  let timer: ReturnType<typeof setInterval> | undefined
  const hide = () => {
    clearInterval(timer)
    timer = undefined
  }

  const poll = async () => {
    if (await deps.storage.getItem(id)) return hide()
    const { pending, credited } = await deps.status()
    if (credited > 0) {
      await deps.notificationStore.createIfAbsent({
        id,
        sourceId: id,
        producer: "invite",
        domain: "invite",
        timestampMs: Date.now(),
        title: "A friend you invited made their first deposit",
        description: "Your own tag is free",
        systemIcon: "person.crop.circle.badge.plus",
        severity: "success",
        target: { type: "invite.credited" },
      })
      await deps.storage.setItem(id, "1")
    }
    if (credited > 0 || pending === 0) hide()
  }
  const tick = () =>
    void poll().catch((err) => console.warn("[inviteCreditNotice] poll failed", err))

  return {
    show() {
      timer ??= setInterval(tick, INVITE_POLL_MS)
      tick()
    },
    hide,
  }
}
