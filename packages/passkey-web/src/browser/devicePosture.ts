export type DevicePosture = "phone" | "laptop"

export type TouchSnapshot = {
  userAgent: string
  maxTouchPoints?: number
}

export const iosBehindMacUserAgent = (device: TouchSnapshot): boolean =>
  /Macintosh/.test(device.userAgent) && (device.maxTouchPoints ?? 0) > 1

export const isIosDevice = (device: TouchSnapshot): boolean =>
  /iPhone|iPad|iPod/i.test(device.userAgent) || iosBehindMacUserAgent(device)

export type DeviceSnapshot = TouchSnapshot & {
  userAgentDataMobile?: boolean
}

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
