/**
 * Which kind of device the visitor is on. Decides what a ceremony may be answered by: a laptop is
 * sent to another device on both creation and sign-in, a phone keeps its own passkey or uses a
 * security key held against it at creation and accepts any answer at sign-in. The response
 * attachment, not this guess, picks key material — a wrong guess ends in a loud refusal, never a
 * wrong slot.
 */
export type DevicePosture = "phone" | "laptop"

/**
 * What a page can read to tell an iOS device: the user-agent string and `navigator.maxTouchPoints`.
 * A Web Worker has no touch points, so its page reads them and passes the answer in.
 */
export type TouchSnapshot = {
  userAgent: string
  maxTouchPoints?: number
}

/**
 * iPadOS, and an iPhone with Request Desktop Website on, send a Mac's user agent and no Client
 * Hints. No Mac has a touch screen, so a Mac user agent with more than one touch point is an iPad
 * or an iPhone.
 */
export const iosBehindMacUserAgent = (device: TouchSnapshot): boolean =>
  /Macintosh/.test(device.userAgent) && (device.maxTouchPoints ?? 0) > 1

/** An iPhone, an iPad or an iPod touch, whether its user agent names it or poses as a Mac's. */
export const isIosDevice = (device: TouchSnapshot): boolean =>
  /iPhone|iPad|iPod/i.test(device.userAgent) || iosBehindMacUserAgent(device)

export type DeviceSnapshot = TouchSnapshot & {
  /** Client Hints `navigator.userAgentData.mobile`, when the browser exposes it. */
  userAgentDataMobile?: boolean
}

/**
 * Client Hints win when present; otherwise an iOS device or an Android phone is a phone, and
 * anything else, a Mac with no touch points included, is a laptop.
 */
export function classifyDevicePosture(snapshot: DeviceSnapshot): DevicePosture {
  if (snapshot.userAgentDataMobile !== undefined) {
    return snapshot.userAgentDataMobile ? "phone" : "laptop"
  }
  if (isIosDevice(snapshot)) return "phone"
  const ua = snapshot.userAgent
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return "phone"
  return "laptop"
}

type NavigatorWithHints = Navigator & { userAgentData?: { mobile?: boolean } }

export function currentDevicePosture(): DevicePosture {
  if (typeof navigator === "undefined") return "laptop"
  const nav = navigator as NavigatorWithHints
  return classifyDevicePosture({
    userAgentDataMobile: nav.userAgentData?.mobile,
    userAgent: nav.userAgent ?? "",
    maxTouchPoints: nav.maxTouchPoints,
  })
}
