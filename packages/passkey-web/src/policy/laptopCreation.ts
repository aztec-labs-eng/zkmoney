import type { DevicePosture } from "./devicePosture.js"
import { TRUSTED_CHROMIUM } from "./passkeyCapabilities.js"
import {
  type UserAgentInfo,
  atLeast,
  currentUserAgentInfo,
  systemProviderPossible,
} from "./userAgentInfo.js"

/**
 * Whether a laptop may create the wallet's passkey on its own password manager ("laptop
 * creation") instead of on a phone over QR, and which managers it may use. Decided once per
 * attempt before the steps sheet opens; the sheet shows the answer and the creation driver checks
 * the manager that answered against it.
 *
 * Only a browser that answers Client Hints is eligible: it is the only way to read the macOS
 * version (Safari and Firefox freeze theirs) and it keeps WebKit browsers that imitate a Mac
 * (an iPad in desktop mode) on phone creation. Apple Passwords is admitted only where a Mac is
 * known to read its own synced passkey correctly: macOS 26.4.1 or later. Below that an Apple
 * answer is refused after creation. 1Password is admitted on the Chrome rows through the
 * operating system's passkey-provider surface, on the systems that have one; its answer there
 * carries its id, while its browser extension's in-page answer carries none and is refused by the
 * named-id rule.
 */

/** The managers a row may admit. */
export type LocalManager = "apple" | "gpm" | "1password"

export type LaptopCreation =
  | {
      local: false
      /**
       * A line saying Chrome can create on this computer, and in which manager: Apple Passwords
       * for Safari or Firefox on a Mac, Google Password Manager for another browser on Windows or
       * Linux.
       */
      chromeTip: false | "apple" | "gpm"
    }
  | {
      local: true
      os: "macos" | "windows" | "linux"
      /** The managers this row admits, in the order the copy names them. */
      managers: readonly LocalManager[]
      /** Managers a failed release gate removed from this row. */
      withdrawn: readonly LocalManager[]
    }

/** A `LaptopCreation` that offers the local route. */
export type LocalCreation = Extract<LaptopCreation, { local: true }>

/** The first macOS at which a Mac is known to read its own synced passkey right. */
export const MAC_LAPTOP_CREATION_FLOOR = "26.4.1"

type Row = "macChrome" | "macEdgeBrave" | "windowsChrome" | "linuxChrome"

/** Managers a release gate withdrew, per row. Empty at launch; one entry removes a manager. */
export const WITHDRAWN: Readonly<Record<Row, readonly LocalManager[]>> = {
  macChrome: [],
  macEdgeBrave: [],
  windowsChrome: [],
  linuxChrome: [],
}

const PHONE: LaptopCreation = { local: false, chromeTip: false }

const appleAdmitted = (ua: UserAgentInfo): boolean =>
  atLeast(ua.osVersionReported, MAC_LAPTOP_CREATION_FLOOR)

function row(
  os: "macos" | "windows" | "linux",
  key: Row,
  base: readonly LocalManager[],
  withdrawnOverride?: Readonly<Record<Row, readonly LocalManager[]>>,
): LaptopCreation {
  const withdrawnAll = (withdrawnOverride ?? WITHDRAWN)[key]
  const withdrawn = base.filter((m) => withdrawnAll.includes(m))
  const managers = base.filter((m) => !withdrawnAll.includes(m))
  if (managers.length === 0) return PHONE
  // A Windows sheet without Google Password Manager would offer only managers most people
  // don't have, so the row falls back to the phone instead.
  if (os === "windows" && !managers.includes("gpm")) return PHONE
  return { local: true, os, managers, withdrawn }
}

/**
 * The decision for a laptop, from the browser's claims. `withdrawn` is a test seam over the
 * release-gate constant.
 */
export function laptopCreationFor(
  ua: UserAgentInfo,
  withdrawn?: Readonly<Record<Row, readonly LocalManager[]>>,
): LaptopCreation {
  const apple = appleAdmitted(ua)
  const appleWithdrawn = (withdrawn ?? WITHDRAWN).macChrome.includes("apple")
  // Linux hints carry no version, so naming the platform is its proof of Client Hints.
  const hinted = ua.osVersionFromHints || (ua.osFamily === "linux" && ua.platformFromHints)
  // Google Password Manager lives only in the browser that names itself Google Chrome; another
  // Chromium carries Chrome's user-agent token without it.
  const googleChrome = hinted && ua.browserFamily === "chrome" && ua.browserFromHints === true
  // 1Password answers through the system's passkey provider, which older systems do not have.
  const onePassword: LocalManager[] = systemProviderPossible(ua) ? ["1password"] : []
  if (ua.osFamily === "windows" || ua.osFamily === "linux") {
    const chrome =
      ua.osFamily === "windows"
        ? row("windows", "windowsChrome", ["gpm", ...onePassword], withdrawn)
        : row("linux", "linuxChrome", ["gpm"], withdrawn)
    if (googleChrome) return chrome
    // Another browser has no admitted manager here; Chrome is where this computer can create.
    const chromeCreates = chrome.local && chrome.managers.includes("gpm")
    return { local: false, chromeTip: chromeCreates ? "gpm" : false }
  }
  if (!hinted) {
    const macWebKitOrGecko =
      ua.osFamily === "macos" && (ua.browserFamily === "safari" || ua.browserFamily === "firefox")
    return { local: false, chromeTip: macWebKitOrGecko && !appleWithdrawn ? "apple" : false }
  }
  if (ua.osFamily === "macos" && googleChrome) {
    const managers: LocalManager[] = ["gpm", ...onePassword]
    return row("macos", "macChrome", apple ? ["apple", ...managers] : managers, withdrawn)
  }
  if (ua.osFamily === "macos" && TRUSTED_CHROMIUM.includes(ua.browserFamily)) {
    // Edge, Brave and a Chromium without Chrome's name have no Google Password Manager and are
    // not measured with 1Password, so without Apple there is nothing to offer.
    return apple ? row("macos", "macEdgeBrave", ["apple"], withdrawn) : PHONE
  }
  return PHONE
}

/** The live browser's decision. A phone never creates on a laptop's terms, so it reads no hints. */
export async function currentLaptopCreation(posture: DevicePosture): Promise<LaptopCreation> {
  if (posture !== "laptop") return PHONE
  return laptopCreationFor(await currentUserAgentInfo())
}
