// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type LaptopCreation,
  type LocalManager,
  MAC_LAPTOP_CREATION_FLOOR,
  WITHDRAWN,
  currentLaptopCreation,
  laptopCreationFor,
} from "../src/policy/laptopCreation.js"
import { parseUserAgent } from "../src/policy/userAgentInfo.js"

const MAC_CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
const WINDOWS_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
const LINUX_CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
const CROS_UA =
  "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
const MAC_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
const MAC_FIREFOX_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:139.0) Gecko/20100101 Firefox/139.0"
const WINDOWS_FIREFOX_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:139.0) Gecko/20100101 Firefox/139.0"
const IPAD_CHROME_DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/154.0.8037.55 Safari/604.1"

const chrome = { brand: "Google Chrome", version: "155" }
const edge = { brand: "Microsoft Edge", version: "155" }
const brave = { brand: "Brave", version: "155" }
/** A Chromium that carries no brand of its own: Chrome only by its user-agent token. */
const chromium = { brand: "Chromium", version: "155" }

/** A Chromium on a Mac answering Client Hints with the given version. */
const mac = (version: string, brand: { brand: string; version: string } = chrome) =>
  parseUserAgent({
    userAgent: MAC_CHROME_UA,
    userAgentData: {
      platform: "macOS",
      platformVersion: version,
      brands: [brand, { brand: "Chromium", version: "155" }],
    },
  })

/** A Chromium on Windows; the hinted version is 13 or more on Windows 11, 10 or less before it. */
const windows = (brand = chrome, version = "15.0.0") =>
  parseUserAgent({
    userAgent: WINDOWS_CHROME_UA,
    userAgentData: {
      platform: "Windows",
      platformVersion: version,
      brands: [brand, { brand: "Chromium", version: "155" }],
    },
  })

/** Chrome on Linux as it answers Client Hints: the platform's name and an empty version. */
const linux = (brand = chrome) =>
  parseUserAgent({
    userAgent: LINUX_CHROME_UA,
    userAgentData: {
      platform: "Linux",
      platformVersion: "",
      brands: [brand, { brand: "Chromium", version: "155" }],
    },
  })

const phone: LaptopCreation = { local: false, chromeTip: false }
/** Phone creation, with the line saying Chrome can create here in Google Password Manager. */
const tipsChrome: LaptopCreation = { local: false, chromeTip: "gpm" }

describe("laptopCreationFor", () => {
  it("admits Apple on Mac Chrome at the floor, beside Google Password Manager and 1Password", () => {
    const expected = {
      local: true,
      os: "macos",
      managers: ["apple", "gpm", "1password"],
      withdrawn: [],
    }
    expect(laptopCreationFor(mac(MAC_LAPTOP_CREATION_FLOOR))).toEqual(expected)
    expect(laptopCreationFor(mac("26.6.2"))).toEqual(expected)
    expect(laptopCreationFor(mac("27.0.1"))).toEqual(expected)
  })

  it("offers Mac Chrome without Apple below the floor", () => {
    const expected = { local: true, os: "macos", managers: ["gpm", "1password"], withdrawn: [] }
    for (const ua of [mac("26.4.0"), mac("26.3.9"), mac("15.8.1")]) {
      expect(laptopCreationFor(ua)).toEqual(expected)
    }
  })

  it("offers Mac Edge and Brave Apple only, and nothing below the floor", () => {
    for (const brand of [edge, brave]) {
      expect(laptopCreationFor(mac("26.4.1", brand))).toEqual({
        local: true,
        os: "macos",
        managers: ["apple"],
        withdrawn: [],
      })
      expect(laptopCreationFor(mac("26.3.0", brand))).toEqual(phone)
    }
  })

  it("offers Windows Chrome Google Password Manager and 1Password", () => {
    expect(laptopCreationFor(windows())).toEqual({
      local: true,
      os: "windows",
      managers: ["gpm", "1password"],
      withdrawn: [],
    })
  })

  it("leaves 1Password off a system too old to make it the passkey provider", () => {
    expect(laptopCreationFor(windows(chrome, "10.0.0"))).toEqual({
      local: true,
      os: "windows",
      managers: ["gpm"],
      withdrawn: [],
    })
    expect(laptopCreationFor(mac("13.6.0"))).toEqual({
      local: true,
      os: "macos",
      managers: ["gpm"],
      withdrawn: [],
    })
    expect(laptopCreationFor(mac("14.0.0"))).toMatchObject({ managers: ["gpm", "1password"] })
  })

  it("keeps Windows Edge, Brave and Firefox on phone creation, and says Chrome can create here", () => {
    expect(laptopCreationFor(windows(edge))).toEqual(tipsChrome)
    expect(laptopCreationFor(windows(brave))).toEqual(tipsChrome)
    expect(
      laptopCreationFor(
        parseUserAgent({
          userAgent: WINDOWS_FIREFOX_UA,
          userAgentData: { platform: "Windows", platformVersion: "15.0.0" },
        }),
      ),
    ).toEqual(tipsChrome)
    expect(laptopCreationFor(parseUserAgent({ userAgent: WINDOWS_FIREFOX_UA }))).toEqual(tipsChrome)
  })

  it("takes only a browser that names itself Google Chrome for Chrome", () => {
    // A Chromium with Chrome's user-agent token has no Google Password Manager.
    expect(laptopCreationFor(windows(chromium))).toEqual(tipsChrome)
    expect(laptopCreationFor(linux(chromium))).toEqual(tipsChrome)
    // Nor has one whose brand only contains Chrome's name.
    expect(laptopCreationFor(windows({ brand: "Not Google Chrome", version: "155" }))).toEqual(
      tipsChrome,
    )
    // On a Mac it can still save in Apple Passwords, as Edge and Brave can.
    expect(laptopCreationFor(mac("26.4.1", chromium))).toEqual({
      local: true,
      os: "macos",
      managers: ["apple"],
      withdrawn: [],
    })
    expect(laptopCreationFor(mac("26.3.0", chromium))).toEqual(phone)
  })

  it("needs Client Hints: no hints is phone creation, WebKit in a Mac's clothing included", () => {
    expect(laptopCreationFor(parseUserAgent({ userAgent: MAC_CHROME_UA }))).toEqual(phone)
    expect(laptopCreationFor(parseUserAgent({ userAgent: WINDOWS_CHROME_UA }))).toEqual(tipsChrome)
    expect(laptopCreationFor(parseUserAgent({ userAgent: IPAD_CHROME_DESKTOP_UA }))).toEqual(phone)
    expect(
      laptopCreationFor(parseUserAgent({ userAgent: MAC_CHROME_UA, userAgentData: {} })),
    ).toEqual(phone)
  })

  it("offers Linux Chrome Google Password Manager on its platform claim, which carries no version", () => {
    expect(laptopCreationFor(linux())).toEqual({
      local: true,
      os: "linux",
      managers: ["gpm"],
      withdrawn: [],
    })
  })

  it("keeps Linux without Client Hints, and its other browsers, on phone creation with the tip", () => {
    expect(laptopCreationFor(parseUserAgent({ userAgent: LINUX_CHROME_UA }))).toEqual(tipsChrome)
    expect(
      laptopCreationFor(parseUserAgent({ userAgent: LINUX_CHROME_UA, userAgentData: {} })),
    ).toEqual(tipsChrome)
    expect(laptopCreationFor(linux(edge))).toEqual(tipsChrome)
    expect(laptopCreationFor(linux(brave))).toEqual(tipsChrome)
  })

  it("keeps other systems on phone creation", () => {
    expect(
      laptopCreationFor(
        parseUserAgent({ userAgent: CROS_UA, userAgentData: { platformVersion: "6.1.0" } }),
      ),
    ).toEqual(phone)
    expect(
      laptopCreationFor(
        parseUserAgent({
          userAgent: LINUX_CHROME_UA,
          userAgentData: { platform: "Android", platformVersion: "15.0.0" },
        }),
      ),
    ).toEqual(phone)
  })

  it("tips Safari and Firefox on a Mac towards Chrome and Apple Passwords", () => {
    expect(laptopCreationFor(parseUserAgent({ userAgent: MAC_SAFARI_UA }))).toEqual({
      local: false,
      chromeTip: "apple",
    })
    expect(laptopCreationFor(parseUserAgent({ userAgent: MAC_FIREFOX_UA }))).toEqual({
      local: false,
      chromeTip: "apple",
    })
  })

  describe("withdrawal", () => {
    const withdrawn = (overrides: Partial<Record<keyof typeof WITHDRAWN, LocalManager[]>>) => ({
      macChrome: [],
      macEdgeBrave: [],
      windowsChrome: [],
      linuxChrome: [],
      ...overrides,
    })

    it("removes the manager from its row and names it", () => {
      expect(laptopCreationFor(mac("26.4.1"), withdrawn({ macChrome: ["gpm"] }))).toEqual({
        local: true,
        os: "macos",
        managers: ["apple", "1password"],
        withdrawn: ["gpm"],
      })
      expect(laptopCreationFor(windows(), withdrawn({ windowsChrome: ["1password"] }))).toEqual({
        local: true,
        os: "windows",
        managers: ["gpm"],
        withdrawn: ["1password"],
      })
    })

    it("falls back to the phone when a row has no manager left", () => {
      expect(
        laptopCreationFor(mac("15.8.1"), withdrawn({ macChrome: ["gpm", "1password"] })),
      ).toEqual(phone)
      expect(
        laptopCreationFor(mac("26.4.1"), withdrawn({ macChrome: ["apple", "gpm", "1password"] })),
      ).toEqual(phone)
      expect(
        laptopCreationFor(mac("26.4.1", edge), withdrawn({ macEdgeBrave: ["apple"] })),
      ).toEqual(phone)
    })

    it("needs Google Password Manager on Windows: a 1Password-only sheet is not offered", () => {
      expect(laptopCreationFor(windows(), withdrawn({ windowsChrome: ["gpm"] }))).toEqual(phone)
      expect(laptopCreationFor(linux(), withdrawn({ linuxChrome: ["gpm"] }))).toEqual(phone)
      // With nothing for Chrome to create in, no other browser is pointed at it.
      expect(laptopCreationFor(windows(edge), withdrawn({ windowsChrome: ["gpm"] }))).toEqual(phone)
    })

    it("drops the Chrome tip while Apple is withdrawn", () => {
      expect(
        laptopCreationFor(
          parseUserAgent({ userAgent: MAC_SAFARI_UA }),
          withdrawn({ macChrome: ["apple"] }),
        ),
      ).toEqual(phone)
    })

    it("ships with nothing withdrawn", () => {
      expect(WITHDRAWN).toEqual({
        macChrome: [],
        macEdgeBrave: [],
        windowsChrome: [],
        linuxChrome: [],
      })
    })
  })
})

describe("currentLaptopCreation", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("reads no hints on a phone", async () => {
    const getHighEntropyValues = vi.fn()
    vi.stubGlobal("navigator", {
      userAgent: WINDOWS_CHROME_UA,
      userAgentData: { platform: "Windows", getHighEntropyValues },
    })
    expect(await currentLaptopCreation("phone")).toEqual(phone)
    expect(getHighEntropyValues).not.toHaveBeenCalled()
  })

  it("asks the live browser for the version", async () => {
    const getHighEntropyValues = vi.fn().mockResolvedValue({ platformVersion: "26.4.1" })
    vi.stubGlobal("navigator", {
      userAgent: MAC_CHROME_UA,
      userAgentData: {
        platform: "macOS",
        brands: [chrome, { brand: "Chromium", version: "155" }],
        getHighEntropyValues,
      },
    })
    expect(await currentLaptopCreation("laptop")).toEqual({
      local: true,
      os: "macos",
      managers: ["apple", "gpm", "1password"],
      withdrawn: [],
    })
    expect(getHighEntropyValues).toHaveBeenCalledWith(["platformVersion", "architecture"])
  })
})
