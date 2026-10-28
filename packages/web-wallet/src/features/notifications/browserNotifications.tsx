/**
 * This device's browser notification setting. Permission is asked only from the bell's card or the
 * Settings toggle, never on load.
 */

import { GradientToggle, Icon, SettingsRow } from "@obsidion/web-ds"
import { useSyncExternalStore } from "react"
import type { NotificationEntry } from "@obsidion/front-core"
import { createExternalState } from "../../lib/externalState"
import { walletStorage } from "../../platform/storage/walletStorage"
import { currentDevicePosture } from "../../platform/auth/devicePosture"

/** "on" or "off" on this device. Unset reads as on once the browser grants permission. */
export const BROWSER_NOTIFICATIONS_KEY = "@obsidion/web-wallet/browser-notifications"
/** Set once the bell's prompt card was answered. */
export const BROWSER_NOTIFICATIONS_ASKED_KEY = "@obsidion/web-wallet/browser-notifications-asked"
/** Served from public/. Its own scope, so it never replaces the campaign's root-scoped push worker. */
const WORKER_SCRIPT = "/notifications-sw.js"
const WORKER_SCOPE = "/notifications-sw/"
/** What the worker posts to a wallet tab when its notification is clicked. */
export const OPEN_MESSAGE = "wallet-notification-open"

const hasApi = () => typeof window !== "undefined" && "Notification" in window

/**
 * Whether this browser can show one: phones only through a service worker, and iOS only inside a
 * home-screen app.
 */
function deliverable(): boolean {
  if (!hasApi()) return false
  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  const standalone =
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)")?.matches === true
  if (ios && !standalone) return false
  return "serviceWorker" in navigator || currentDevicePosture() === "laptop"
}

const readPermission = (): NotificationPermission => (hasApi() ? Notification.permission : "denied")

/** Re-reads the permission after a request or a return to the tab. */
const permission = createExternalState<NotificationPermission>(readPermission())
export const refreshPermission = () => permission.set(readPermission())

export function browserNotificationsOn(): boolean {
  return (
    deliverable() &&
    readPermission() === "granted" &&
    walletStorage.getItem(BROWSER_NOTIFICATIONS_KEY) !== "off"
  )
}

/** The wallet's worker once active; undefined where workers are missing or refused. */
export async function notificationWorker(): Promise<ServiceWorkerRegistration | undefined> {
  if (!("serviceWorker" in navigator)) return undefined
  try {
    // Registering again returns the existing registration without a fetch.
    const reg = await navigator.serviceWorker.register(WORKER_SCRIPT, { scope: WORKER_SCOPE })
    const pending = reg.installing ?? reg.waiting
    if (!reg.active && pending) {
      await new Promise<void>((resolve) =>
        pending.addEventListener("statechange", () => {
          if (pending.state === "activated" || pending.state === "redundant") resolve()
        }),
      )
    }
    return reg.active ? reg : undefined
  } catch (e) {
    console.warn("[browserNotifications] worker unavailable:", e)
    return undefined
  }
}

/**
 * Through the worker where there is one (Android Chrome has no page-made notifications), else made
 * by the page. `onOpen` runs on a page-made notification's click; the worker's click posts
 * {@link OPEN_MESSAGE} instead.
 */
export async function showBrowserNotification(
  entry: Pick<NotificationEntry, "id">,
  text: { title: string; description: string },
  url: string,
  onOpen: () => void,
): Promise<void> {
  const options = { body: text.description, tag: entry.id }
  const reg = await notificationWorker()
  try {
    if (reg)
      return await reg.showNotification(text.title, { ...options, data: { entry: entry.id, url } })
  } catch (e) {
    console.warn("[browserNotifications] worker could not show:", e)
  }
  try {
    const n = new Notification(text.title, options)
    n.onclick = () => {
      window.focus()
      n.close()
      onOpen()
    }
  } catch (e) {
    console.warn("[browserNotifications] not shown:", e)
  }
}

/** Asks the browser if it has not been asked, then records the choice for this device. */
export async function enableBrowserNotifications(): Promise<boolean> {
  if (!deliverable()) return false
  let now = readPermission()
  if (now === "default") now = await Notification.requestPermission()
  refreshPermission()
  if (now !== "granted") return false
  walletStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "on")
  void notificationWorker()
  return true
}

export function disableBrowserNotifications(): void {
  walletStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "off")
}

export function useBrowserNotifications() {
  const perm = useSyncExternalStore(permission.subscribe, readPermission)
  const pref = useSyncExternalStore(walletStorage.onCommit, () =>
    walletStorage.getItem(BROWSER_NOTIFICATIONS_KEY),
  )
  const asked = useSyncExternalStore(walletStorage.onCommit, () =>
    walletStorage.getItem(BROWSER_NOTIFICATIONS_ASKED_KEY),
  )
  return {
    supported: deliverable(),
    permission: perm,
    on: perm === "granted" && pref !== "off",
    /** The bell's card: browser not asked yet, and neither the card nor Settings answered. */
    shouldPrompt: deliverable() && perm === "default" && !asked && pref === null,
  }
}

/** One-time card at the top of the bell panel. */
export function BrowserNotificationsCard() {
  const { shouldPrompt } = useBrowserNotifications()
  if (!shouldPrompt) return null
  const answer = () => walletStorage.setItem(BROWSER_NOTIFICATIONS_ASKED_KEY, "1")
  return (
    <div className="ww-notifications__item">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-notifications__row"
        onClick={() => {
          answer()
          void enableBrowserNotifications()
        }}
      >
        <div className="zkm-avatar__disc zkm-activity-row__glyph">
          <Icon name="bell" size={20} color="#fff" />
        </div>
        <span className="ww-notifications__body">
          <span className="ww-notifications__title">Turn on browser notifications</span>
          <span className="ww-notifications__desc">
            Get an alert when this tab is in the background.
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label="Not now"
        className="zkm-btn-reset ww-notifications__dismiss"
        onClick={answer}
      >
        <Icon name="x" size={14} strokeWidth={2.5} />
      </button>
    </div>
  )
}

/** Settings row. Hidden where the browser cannot show one. */
export function BrowserNotificationsRow() {
  const { supported: has, permission: perm, on } = useBrowserNotifications()
  if (!has) return null
  return (
    <SettingsRow
      icon="bell"
      label="Browser notifications"
      {...(perm === "denied"
        ? { description: "Blocked by this browser. Allow it in site settings." }
        : {})}
      trailing={
        <GradientToggle
          isOn={on}
          onChange={(next) =>
            next ? void enableBrowserNotifications() : disableBrowserNotifications()
          }
        />
      }
    />
  )
}
