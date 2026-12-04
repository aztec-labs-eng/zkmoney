export function xBrowser(userAgent: string): "ios_x" | "android_x" | undefined {
  if (/\bTwitter for iPhone\b/.test(userAgent)) return "ios_x"
  if (/\bTwitterAndroid\b/.test(userAgent)) return "android_x"
}
