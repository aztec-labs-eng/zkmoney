export const DEVICE_CLASSES = ["ios", "android", "mac", "windows", "linux", "other"] as const
export const BROWSER_FAMILIES = ["chrome", "safari", "firefox", "edge", "other"] as const

export type DeviceClass = (typeof DEVICE_CLASSES)[number]
export type BrowserFamily = (typeof BROWSER_FAMILIES)[number]

export function deviceClass(userAgent: string | undefined): DeviceClass {
  const ua = userAgent ?? ""
  if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return "ios"
  if (/\bAndroid\b/.test(ua)) return "android"
  if (/\bWindows\b/.test(ua)) return "windows"
  if (/\bMacintosh\b|\bMac OS X\b/.test(ua)) return "mac"
  if (/\bLinux\b|\bX11\b|\bCrOS\b/.test(ua)) return "linux"
  return "other"
}

export function browserFamily(userAgent: string | undefined): BrowserFamily {
  const ua = userAgent ?? ""
  if (/\b(Edg|EdgA|EdgiOS)\//.test(ua)) return "edge"
  if (/\b(Firefox|FxiOS)\//.test(ua)) return "firefox"
  if (
    /\b(OPR|OPiOS|SamsungBrowser|YaBrowser|UCBrowser)\/|\b(FBAN|FBAV|Instagram|Twitter|Line)\b/.test(
      ua,
    )
  )
    return "other"
  if (/\b(Chrome|CriOS)\//.test(ua)) return "chrome"
  if (/\bVersion\/[\d.]+.*\bSafari\//.test(ua)) return "safari"
  return "other"
}
