import type { DeviceSnapshot } from "../../src/browser/devicePosture.js"

const MAC_SAFARI = (version: string) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`

const TOUCH = 5

export const IPADS: Record<string, DeviceSnapshot> = {
  "Safari, desktop mode": { userAgent: MAC_SAFARI("26.4"), maxTouchPoints: TOUCH },
  "Chrome, desktop mode": {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/154 Version/11.1.1 Safari/605.1.15",
    maxTouchPoints: TOUCH,
  },
  "Firefox, desktop mode": { userAgent: MAC_SAFARI("26.4"), maxTouchPoints: TOUCH },
  "Firefox, desktop mode with FxiOS": {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/150.0 Version/18.6 Safari/605.1.15",
    maxTouchPoints: TOUCH,
  },
  "Safari, mobile mode": {
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1",
    maxTouchPoints: TOUCH,
  },
  "Chrome, mobile mode": {
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_5_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/139.0.7258.76 Mobile/15E148 Safari/604.1",
    maxTouchPoints: TOUCH,
  },
  "Firefox, mobile mode": {
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/150.0 Mobile/15E148 Safari/604.1",
    maxTouchPoints: TOUCH,
  },
}

export const DESKTOP_MODE_IPHONE: DeviceSnapshot = {
  userAgent: MAC_SAFARI("18.6"),
  maxTouchPoints: TOUCH,
}

export const IPHONE: DeviceSnapshot = {
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1",
  maxTouchPoints: TOUCH,
}

const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36"

export const ANDROID_PHONES: Record<string, DeviceSnapshot> = {
  "Chrome with Client Hints": {
    userAgent: ANDROID_CHROME,
    userAgentDataMobile: true,
    maxTouchPoints: TOUCH,
  },
  "a browser without Client Hints": { userAgent: ANDROID_CHROME, maxTouchPoints: TOUCH },
  "Firefox": {
    userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:139.0) Gecko/139.0 Firefox/139.0",
    maxTouchPoints: TOUCH,
  },
}

export const MAC_SAFARI_NO_TOUCH: DeviceSnapshot = {
  userAgent: MAC_SAFARI("26.4"),
  maxTouchPoints: 0,
}

export const MAC_CHROME_NO_TOUCH: DeviceSnapshot = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
  userAgentDataMobile: false,
  maxTouchPoints: 0,
}
