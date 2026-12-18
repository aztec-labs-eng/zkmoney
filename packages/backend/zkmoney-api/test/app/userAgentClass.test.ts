import { describe, expect, it } from "vitest"

import { browserFamily, deviceClass } from "../../src/userAgentClass.js"

const UA = {
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  ipadDesktop:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  windowsFirefox:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  linuxChrome:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  macOpera:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
  iphoneX:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.70",
  bot: "Googlebot/2.1 (+http://www.google.com/bot.html)",
}

describe("deviceClass and browserFamily", () => {
  it.each([
    ["iphoneSafari", "ios", "safari"],
    ["iphoneChrome", "ios", "chrome"],
    ["ipadDesktop", "mac", "safari"],
    ["androidChrome", "android", "chrome"],
    ["androidSamsung", "android", "other"],
    ["windowsEdge", "windows", "edge"],
    ["windowsFirefox", "windows", "firefox"],
    ["linuxChrome", "linux", "chrome"],
    ["macOpera", "mac", "other"],
    ["iphoneX", "ios", "other"],
    ["bot", "other", "other"],
  ] as const)("reads %s as %s and %s", (name, device, browser) => {
    expect(deviceClass(UA[name])).toBe(device)
    expect(browserFamily(UA[name])).toBe(browser)
  })

  it("buckets a missing header as other", () => {
    expect(deviceClass(undefined)).toBe("other")
    expect(browserFamily(undefined)).toBe("other")
  })
})
