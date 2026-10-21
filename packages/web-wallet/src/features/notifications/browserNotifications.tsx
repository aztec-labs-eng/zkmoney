/**
 * This device's browser notification setting. Permission is asked only from a tap on the bell's card
 * or the Settings toggle, never on load.
 */

import { GradientToggle, Icon, SettingsRow } from "@obsidion/web-ds"
import { useSyncExternalStore } from "react"
import type { AppNotificationEntry } from "@obsidion/front-core"
import { createExternalState } from "../../lib/externalState"
import { currentDevicePosture } from "../../platform/auth/devicePosture"
import { deviceStorage } from "../../platform/storage/rollupStorage"

/** "on" or "off" on this device. Unset reads as off, even where the browser already allows it. */
export const BROWSER_NOTIFICATIONS_KEY = "webwallet.browser-notifications"
/** Served from public/ under its own scope, so it controls no page. */
const WORKER_SCRIPT = "/notifications-sw.js"
const WORKER_SCOPE = "/notifications-sw/"
const ICON = "/favicon.png"
/** What the worker posts to a wallet tab when its notification is clicked. */
export const OPEN_MESSAGE = "wallet-notification-open"

const hasApi = () => typeof window !== "undefined" && "Notification" in window

/** Phones show one only through a worker, and iOS only inside a home-screen app. */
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
const readPreference = () => deviceStorage.getItem(BROWSER_NOTIFICATIONS_KEY)

const version = createExternalState(0)
/** Re-reads after a write here, or on a return to the tab: site settings can change the permission. */
export const refreshBrowserNotifications = () => version.set(version.get() + 1)

function setPreference(value: "on" | "off"): void {
  deviceStorage.setItem(BROWSER_NOTIFICATIONS_KEY, value)
  refreshBrowserNotifications()
}

export function browserNotificationsOn(): boolean {
  return deliverable() && readPermission() === "granted" && readPreference() === "on"
}

/** The wallet's worker once active; undefined where workers are missing or refused. */
export async function notificationWorker(): Promise<ServiceWorkerRegistration | undefined> {
  if (!("serviceWorker" in navigator)) return undefined
  try {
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
 * Through the worker where there is one (Android Chrome makes none from a page), else from the
 * page. `onOpen` runs on a page notification's click; the worker's click posts {@link OPEN_MESSAGE}.
 */
export async function showBrowserNotification(
  entry: AppNotificationEntry,
  url: string,
  onOpen: () => void,
): Promise<void> {
  const options = { body: entry.description, tag: entry.id, icon: ICON }
  const reg = await notificationWorker()
  try {
    if (reg)
      return await reg.showNotification(entry.title, { ...options, data: { entry: entry.id, url } })
  } catch (e) {
    console.warn("[browserNotifications] worker could not show:", e)
  }
  try {
    const n = new Notification(entry.title, options)
    n.onclick = () => {
      window.focus()
      n.close()
      onOpen()
    }
  } catch (e) {
    console.warn("[browserNotifications] not shown:", e)
  }
}

/** Records "on" for this device, asking the browser if it never was. */
export async function enableBrowserNotifications(): Promise<void> {
  if (!deliverable()) return
  setPreference("on")
  if (readPermission() === "default") {
    try {
      await Notification.requestPermission()
    } catch (e) {
      console.warn("[browserNotifications] permission request failed:", e)
    }
    refreshBrowserNotifications()
  }
  if (readPermission() === "granted") void notificationWorker()
}

export const disableBrowserNotifications = () => setPreference("off")

export function useBrowserNotifications() {
  const permission = useSyncExternalStore(version.subscribe, readPermission)
  const preference = useSyncExternalStore(version.subscribe, readPreference)
  const supported = deliverable()
  return {
    supported,
    permission,
    on: supported && permission === "granted" && preference === "on",
    /** The bell's card: the browser was never asked and this device never answered. */
    offer: supported && permission === "default" && preference === null,
  }
}

/** One-time card at the top of the bell panel. */
export function BrowserNotificationsCard() {
  const { offer } = useBrowserNotifications()
  if (!offer) return null
  return (
    <div className="ww-notifications__item">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-notifications__row"
        onClick={() => void enableBrowserNotifications()}
      >
        <div className="zkm-avatar__disc zkm-activity-row__glyph">
          <Icon name="bell" size={20} color="#fff" />
        </div>
        <span className="ww-notifications__body">
          <span className="ww-notifications__title">Turn on browser notifications</span>
          <span className="ww-notifications__desc">
            Get alerts while this tab is in the background.
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label="Not now"
        className="zkm-btn-reset ww-notifications__dismiss"
        onClick={disableBrowserNotifications}
      >
        <Icon name="x" size={14} strokeWidth={2.5} />
      </button>
    </div>
  )
}

/** Settings row, hidden where the browser cannot show one. */
export function BrowserNotificationsRow() {
  const { supported, permission, on } = useBrowserNotifications()
  if (!supported) return null
  const blocked = permission === "denied"
  return (
    <SettingsRow
      icon="bell"
      label="Browser notifications"
      className={blocked ? "ww-settings__described" : undefined}
      description={blocked ? "Blocked by this browser. Allow it in site settings." : undefined}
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
