import type { DevicePosture } from "../browser/devicePosture.js"
import { TRUSTED_CHROMIUM, trustsAttachmentLabel } from "../browser/passkeyCapabilities.js"
import {
  type UserAgentInfo,
  atLeast,
  currentUserAgentInfo,
  macosGivesApplePrf,
  windowsReleaseFromHints,
} from "../browser/userAgentInfo.js"

export type LocalManager = "apple" | "gpm" | "windows_hello" | "1password" | "proton"

export type Row =
  | "macChrome"
  | "macEdgeBrave"
  | "macSafari"
  | "macFirefox"
  | "windowsChrome"
  | "windowsEdgeBrave"
  | "windowsFirefox"
  | "linuxChrome"
  | "linuxEdgeBrave"
  | "linuxFirefox"

export type ChromeTip = "gpm"

export type LaptopCreation =
  | {
      local: false
      chromeTip: false | ChromeTip
    }
  | {
      local: true
      os: "macos" | "windows" | "linux"
      row: Row
      managers: readonly LocalManager[]
      withdrawn: readonly LocalManager[]
      chromeTip?: ChromeTip
      windows10?: true
      edge?: true
    }

export type LocalCreation = Extract<LaptopCreation, { local: true }>

export type Withdrawn = Readonly<Record<Row, readonly LocalManager[]>>

export const WITHDRAWN: Withdrawn = {
  macChrome: [],
  macEdgeBrave: [],
  macSafari: [],
  macFirefox: [],
  windowsChrome: [],
  windowsEdgeBrave: [],
  windowsFirefox: [],
  linuxChrome: [],
  linuxEdgeBrave: [],
  linuxFirefox: [],
}

export const MAC_FIREFOX_PROVIDER_ID_FLOOR = "153"

export const appleKeyAtCreation = (creation: LocalCreation): boolean =>
  creation.row === "macSafari" || creation.row === "macFirefox"

const PHONE: LaptopCreation = { local: false, chromeTip: false }

const appleAdmitted = (ua: UserAgentInfo): boolean => macosGivesApplePrf(ua.osVersionReported)

function row(
  os: "macos" | "windows" | "linux",
  key: Row,
  base: readonly LocalManager[],
  withdrawn: Withdrawn,
  chromeTip?: ChromeTip,
): LaptopCreation {
  const gone = withdrawn[key]
  const managers = base.filter((m) => !gone.includes(m))
  if (managers.length === 0) return { local: false, chromeTip: chromeTip ?? false }
  const alone = managers.every((m) => m === "1password" || m === "proton" || m === "windows_hello")
  return {
    local: true,
    os,
    row: key,
    managers,
    withdrawn: base.filter((m) => gone.includes(m)),
    ...(alone && chromeTip ? { chromeTip } : {}),
  }
}

export function laptopCreationFor(
  ua: UserAgentInfo,
  withdrawn: Withdrawn = WITHDRAWN,
): LaptopCreation {
  const admits = (key: Row, manager: LocalManager) => !withdrawn[key].includes(manager)
  const apple = appleAdmitted(ua)
  const hinted = ua.osVersionFromHints || (ua.osFamily === "linux" && ua.platformFromHints)
  const googleChrome = hinted && ua.browserFamily === "chrome" && ua.browserFromHints === true
  if (ua.osFamily === "windows" || ua.osFamily === "linux") {
    const windows = ua.osFamily === "windows"
    const chromeKey: Row = windows ? "windowsChrome" : "linuxChrome"
    const release = windowsReleaseFromHints(ua)
    const hello: LocalManager[] = release === "11" ? ["windows_hello"] : []
    if (googleChrome) {
      const base: LocalManager[] = ["gpm", ...hello, "1password", "proton"]
      const creation = row(ua.osFamily, chromeKey, base, withdrawn)
      return creation.local && release === "10" ? { ...creation, windows10: true } : creation
    }
    const gpmTip = admits(chromeKey, "gpm") ? "gpm" : undefined
    if (ua.browserFamily === "firefox") {
      const key: Row = windows ? "windowsFirefox" : "linuxFirefox"
      const base: LocalManager[] = windows
        ? ["windows_hello", "1password", "proton"]
        : ["1password", "proton"]
      return row(ua.osFamily, key, base, withdrawn, gpmTip)
    }
    if (hinted && TRUSTED_CHROMIUM.includes(ua.browserFamily)) {
      const key: Row = windows ? "windowsEdgeBrave" : "linuxEdgeBrave"
      const creation = row(ua.osFamily, key, [...hello, "1password", "proton"], withdrawn, gpmTip)
      const edgeHello =
        creation.local && creation.managers.includes("windows_hello") && ua.browserFamily === "edge"
      return edgeHello ? { ...creation, edge: true } : creation
    }
    return { local: false, chromeTip: gpmTip ?? false }
  }
  if (!hinted) {
    if (ua.osFamily === "macos" && ua.browserFamily === "safari" && trustsAttachmentLabel(ua)) {
      return row("macos", "macSafari", ["apple", "1password", "proton"], withdrawn)
    }
    const firefoxNamesProvider =
      ua.browserFamily === "firefox" &&
      atLeast(ua.browserVersionReported, MAC_FIREFOX_PROVIDER_ID_FLOOR)
    if (ua.osFamily === "macos" && firefoxNamesProvider) {
      return row("macos", "macFirefox", ["apple", "1password", "proton"], withdrawn)
    }
    return PHONE
  }
  if (ua.osFamily === "macos" && googleChrome) {
    return row(
      "macos",
      "macChrome",
      apple ? ["apple", "gpm", "1password", "proton"] : ["gpm", "1password", "proton"],
      withdrawn,
    )
  }
  if (ua.osFamily === "macos" && TRUSTED_CHROMIUM.includes(ua.browserFamily)) {
    const gpmTip = admits("macChrome", "gpm") ? "gpm" : undefined
    return row(
      "macos",
      "macEdgeBrave",
      apple ? ["apple", "1password", "proton"] : ["1password", "proton"],
      withdrawn,
      gpmTip,
    )
  }
  return PHONE
}

export function withoutManager(creation: LaptopCreation, manager: LocalManager): LaptopCreation {
  if (!creation.local || !creation.managers.includes(manager)) return creation
  const managers = creation.managers.filter((m) => m !== manager)
  if (managers.length === 0) return { local: false, chromeTip: creation.chromeTip ?? false }
  const { edge, ...rest } = creation
  return { ...rest, managers, ...(edge && manager !== "windows_hello" ? { edge } : {}) }
}

export async function currentLaptopCreation(posture: DevicePosture): Promise<LaptopCreation> {
  if (posture !== "laptop") return PHONE
  return laptopCreationFor(await currentUserAgentInfo())
}
