// @vitest-environment node
import { GPM_AAGUID, APPLE_ICLOUD_AAGUID, ONEPASSWORD_AAGUID } from "@obsidion/core/constants"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type DevicePosture,
  type DeviceSnapshot,
  classifyDevicePosture,
  currentDevicePosture,
} from "../../src/browser/devicePosture.js"
import {
  currentUserAgentInfoSync,
  iosBelowFloor,
  parseUserAgent,
} from "../../src/browser/userAgentInfo.js"
import {
  probePhoneReach,
  safariMislabelsCrossDevice,
} from "../../src/browser/passkeyCapabilities.js"
import { currentLaptopCreation, laptopCreationFor } from "../../src/rules/laptopCreation.js"
import {
  creationHintsFor,
  creationTimeoutMs,
  requestedAttachment,
  residentKeyFor,
  signInHintsFor,
} from "../../src/rules/slotRule.js"
import { PROTON_PASS_AAGUID } from "../../src/rules/passkeyProviders.js"
import { runPasskeyCreation } from "../../src/drivers.js"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "../support/fakePasskeyCeremony.js"
import {
  ANDROID_PHONES,
  DESKTOP_MODE_IPHONE,
  IPADS,
  IPHONE,
  MAC_CHROME_NO_TOUCH,
  MAC_SAFARI_NO_TOUCH,
} from "../support/iosDevices.js"
import { chrome, macSafari } from "../support/laptopRows.js"

const PHONE_RESULT = { local: false, chromeTip: false }

/** Puts the page on a device, as the browser's own navigator would read. */
function onDevice(device: DeviceSnapshot) {
  vi.stubGlobal("navigator", {
    userAgent: device.userAgent,
    maxTouchPoints: device.maxTouchPoints,
    ...(device.userAgentDataMobile === undefined
      ? {}
      : { userAgentData: { mobile: device.userAgentDataMobile } }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Everything the phone and laptop rules decide from the posture and the browser's claims. */
function steering(device: DeviceSnapshot) {
  const posture = classifyDevicePosture(device)
  const hints = creationHintsFor(posture)
  return {
    posture,
    requested: requestedAttachment(posture, false),
    creationHints: hints,
    residentKey: residentKeyFor(posture, hints),
    creationTimeoutMs: creationTimeoutMs(posture),
    signInHints: signInHintsFor(posture),
    phoneReach: probePhoneReach({ posture, userAgent: parseUserAgent(device) }),
    laptopCreation: posture === "laptop" ? laptopCreationFor(parseUserAgent(device)) : PHONE_RESULT,
  }
}

const iPads = Object.entries(IPADS)

describe("an iPhone in its normal mode", () => {
  it("is a phone on iOS, with the phone's own steering", () => {
    expect(classifyDevicePosture(IPHONE)).toBe("phone")
    expect(parseUserAgent(IPHONE)).toMatchObject({ osFamily: "ios", osVersionReported: "26.4" })
    expect(steering(IPHONE)).toEqual({
      posture: "phone",
      requested: undefined,
      creationHints: ["client-device", "security-key"],
      residentKey: "required",
      creationTimeoutMs: undefined,
      signInHints: undefined,
      phoneReach: "ok",
      laptopCreation: PHONE_RESULT,
    })
  })
})

describe("Android phones", () => {
  it.each(Object.entries(ANDROID_PHONES))("%s is a phone on Android", (_, device) => {
    expect(classifyDevicePosture(device)).toBe("phone")
    expect(parseUserAgent(device).osFamily).toBe("android")
  })
})

describe("an iPad", () => {
  it.each(iPads)("in %s is a phone on iOS", (_, device) => {
    expect(classifyDevicePosture(device)).toBe("phone")
    expect(parseUserAgent(device).osFamily).toBe("ios")
  })

  it.each(iPads)("in %s gets the iPhone's steering, never the laptop's", (_, device) => {
    expect(steering(device)).toEqual(steering(IPHONE))
    expect(creationHintsFor(classifyDevicePosture(device))).not.toContain("hybrid")
  })

  it.each([
    ["Safari, desktop mode", "26.4"],
    ["Chrome, desktop mode", "unknown"],
    ["Firefox, desktop mode with FxiOS", "unknown"],
    ["Safari, mobile mode", "26.4"],
  ])("in %s reports iOS %s", (name, version) => {
    expect(parseUserAgent(IPADS[name]!).osVersionReported).toBe(version)
  })

  it("in Firefox's desktop string without FxiOS reads Safari's version, as Safari's string does", () => {
    const firefox = parseUserAgent(IPADS["Firefox, desktop mode"]!)
    expect(firefox.osVersionReported).toBe("26.4")
    expect(firefox).toEqual(parseUserAgent(IPADS["Safari, desktop mode"]!))
  })

  it("on an iOS below 18.4 gets the iPhone's warning, read from Safari's version", () => {
    const ipad = {
      ...IPADS["Safari, desktop mode"]!,
      userAgent: IPADS["Safari, desktop mode"]!.userAgent.replace("26.4", "18.3"),
    }
    const iphone = {
      ...IPHONE,
      userAgent: IPHONE.userAgent.replace("18_7", "18_3").replace("26.4", "18.3"),
    }
    expect(iosBelowFloor(parseUserAgent(ipad))).toBe(true)
    expect(iosBelowFloor(parseUserAgent(iphone))).toBe(true)
  })

  it("with no iOS version gets what an iPhone with no version gets: no warning", () => {
    const iphone = { userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15", maxTouchPoints: 5 }
    expect(parseUserAgent(iphone).osVersionReported).toBe("unknown")
    expect(iosBelowFloor(parseUserAgent(IPADS["Chrome, desktop mode"]!))).toBe(
      iosBelowFloor(parseUserAgent(iphone)),
    )
  })

  it("in Safari is outside the Mac Safari mislabel window, as an iPhone is", () => {
    const ipad = {
      ...IPADS["Safari, desktop mode"]!,
      userAgent: IPADS["Safari, desktop mode"]!.userAgent.replace("26.4", "18.6"),
    }
    expect(safariMislabelsCrossDevice(parseUserAgent(ipad))).toBe(false)
    expect(safariMislabelsCrossDevice(parseUserAgent({ ...ipad, maxTouchPoints: 0 }))).toBe(true)
  })
})

describe("an iPhone with Request Desktop Website on", () => {
  it("is a phone on iOS, with the iPhone's steering", () => {
    expect(classifyDevicePosture(DESKTOP_MODE_IPHONE)).toBe("phone")
    expect(parseUserAgent(DESKTOP_MODE_IPHONE)).toMatchObject({
      osFamily: "ios",
      osVersionReported: "18.6",
    })
    expect(steering(DESKTOP_MODE_IPHONE)).toEqual(steering(IPHONE))
  })
})

describe("a Mac with no touch points", () => {
  it("keeps Safari's laptop row", () => {
    expect(classifyDevicePosture(MAC_SAFARI_NO_TOUCH)).toBe("laptop")
    expect(laptopCreationFor(parseUserAgent(MAC_SAFARI_NO_TOUCH))).toEqual(macSafari())
  })

  it("keeps Chrome's laptop row, whose Client Hints decide", () => {
    const hinted = {
      ...MAC_CHROME_NO_TOUCH,
      userAgentData: { platform: "macOS", platformVersion: "15.6.0", brands: [chrome] },
    }
    expect(classifyDevicePosture(MAC_CHROME_NO_TOUCH)).toBe("laptop")
    expect(laptopCreationFor(parseUserAgent(hinted))).toMatchObject({
      local: true,
      row: "macChrome",
    })
  })

  it("is a laptop when the page reads no touch points, as in a Web Worker", () => {
    const { maxTouchPoints: _, ...noTouch } = MAC_SAFARI_NO_TOUCH
    expect(classifyDevicePosture(noTouch)).toBe("laptop")
    expect(parseUserAgent(noTouch).osFamily).toBe("macos")
  })

  it("keeps Client Hints over touch points", () => {
    expect(classifyDevicePosture({ ...MAC_CHROME_NO_TOUCH, maxTouchPoints: 10 })).toBe("laptop")
    const hinted = {
      ...MAC_CHROME_NO_TOUCH,
      maxTouchPoints: 10,
      userAgentData: { platform: "macOS", brands: [chrome] },
    }
    expect(parseUserAgent(hinted).osFamily).toBe("macos")
  })
})

describe("laptopCreationFor on the live page", () => {
  it.each([...iPads, ["an iPhone with Request Desktop Website on", DESKTOP_MODE_IPHONE] as const])(
    "never sees an iPad in %s",
    async (_, device) => {
      onDevice(device)
      const posture = currentDevicePosture()
      expect(posture).toBe("phone")
      expect(await currentLaptopCreation(posture)).toEqual(PHONE_RESULT)
      expect(currentUserAgentInfoSync().osFamily).toBe("ios")
    },
  )
})

describe("a sign-up on an iPad", () => {
  /** What a sign-up on the live page makes of one answer: the bound slot, or the refusal. */
  async function signUp(device: DeviceSnapshot, fake: FakeCeremonyOptions) {
    onDevice(device)
    const posture: DevicePosture = currentDevicePosture()
    const creation = await currentLaptopCreation(posture)
    return runPasskeyCreation(new FakePasskeyCeremony({ route: "local", ...fake }), {
      posture,
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      challengeForChained: () => new Uint8Array(32).fill(9),
      userAgent: currentUserAgentInfoSync(),
      ...(creation.local ? { localCreation: { managers: creation.managers } } : {}),
    }).then(
      (made) => ({ slot: made.slot }),
      (error: unknown) => ({ refused: (error as Error).constructor.name }),
    )
  }

  const answers: [string, FakeCeremonyOptions][] = [
    ["Google Password Manager", { manager: "gpm", aaguid: GPM_AAGUID }],
    ["iCloud Keychain", { manager: "icloud", aaguid: APPLE_ICLOUD_AAGUID }],
    ["1Password", { manager: "1password", aaguid: ONEPASSWORD_AAGUID }],
    ["Proton Pass", { manager: "icloud", aaguid: PROTON_PASS_AAGUID }],
    ["a manager without a backup", { manager: "gpm", aaguid: GPM_AAGUID, backupEligible: false }],
    [
      "a manager without key material",
      { manager: "gpm", aaguid: GPM_AAGUID, prfAtCreate: false, prfAtAssert: false },
    ],
  ]

  it("binds Google Password Manager's passkey, as an iPhone does", async () => {
    expect(await signUp(IPADS["Safari, desktop mode"]!, answers[0]![1])).toEqual({ slot: "second" })
  })

  it.each(iPads)("in %s admits and refuses what an iPhone does", async (_, device) => {
    for (const [, fake] of answers) {
      expect(await signUp(device, fake)).toEqual(await signUp(IPHONE, fake))
    }
  })
})
