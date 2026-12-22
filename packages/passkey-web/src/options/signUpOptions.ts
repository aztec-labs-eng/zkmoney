import type { SignInRoute } from "@obsidion/core/types"
import type { LaptopCreation, LocalManager } from "../rules/laptopCreation.js"
import type { PhoneReach } from "../browser/passkeyCapabilities.js"
import type { PasskeyExtension, PasskeySheetChoice } from "@obsidion/core/passkeyTelemetry"
import {
  PHONE_STEPS_COPY,
  SECURITY_KEY_NAME,
  SIGN_UP_SHEET_COPY,
  SUPPORTED_NAMES,
} from "../refusals/refusalCopy.js"
import type { OsFamily, UserAgentInfo } from "../browser/userAgentInfo.js"

export type SignUpChoice = PasskeySheetChoice

export type KeyWarning = typeof SIGN_UP_SHEET_COPY.keyWarning

export type HelloWarning = typeof SIGN_UP_SHEET_COPY.computer.helloWarning

export type ProtonWarning = typeof SIGN_UP_SHEET_COPY.proton.warning

export type SignUpOption = {
  id: SignUpChoice
  label: string
  description: string
  advice: readonly string[]
  keyWarning?: KeyWarning
  helloWarning?: HelloWarning
  protonWarning?: ProtonWarning
  phoneLink?: true
  supported: readonly string[]
}

export type SheetReopen = "unfinished" | "blocked" | "blocked-again"

export type SignUpSheetLine = {
  kind: "unfinished" | "blocked" | "steered" | "install-extension"
  text: string
}

export type SignUpOptions = {
  options: readonly SignUpOption[]
  selected: SignUpChoice
  line?: SignUpSheetLine
  warning?: string
}

export type SignUpOptionsInput = {
  creation: LaptopCreation
  reach: PhoneReach
  extension: PasskeyExtension
  protonKept: boolean
  refusedOften: boolean
  ignoresHints: boolean
  os: OsFamily
  phoneLink: boolean
  preferred?: SignUpChoice
  reopened?: SheetReopen
}

const ROUTES: Readonly<Record<SignUpChoice, SignInRoute>> = {
  "1password": "this-device",
  "proton": "this-device",
  "computer": "this-device",
  "phone": "phone",
  "phone-or-key": "phone",
  "key": "security-key",
}

export const routeForChoice = (choice: SignUpChoice): SignInRoute => ROUTES[choice]

export const ignoresHintsFor = (ua: UserAgentInfo): boolean =>
  ua.browserFamily === "safari" || ua.browserFamily === "firefox" || ua.osFamily === "windows"

const FALLBACK: Readonly<Record<SignUpChoice, readonly SignUpChoice[]>> = {
  "phone": ["phone", "phone-or-key", "key"],
  "phone-or-key": ["phone-or-key", "phone", "key"],
  "key": ["key", "phone-or-key"],
  "1password": ["1password", "computer", "proton"],
  "proton": ["proton", "1password", "computer"],
  "computer": ["computer", "1password", "proton"],
}

const names = (managers: readonly LocalManager[]) => managers.map((m) => SUPPORTED_NAMES[m])
const either = (xs: readonly string[]) =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`

const PHONE_SUPPORTED = names(["apple", "gpm", "1password"])
const KEY_SUPPORTED = [SECURITY_KEY_NAME]
const ANOTHER_DEVICE_SUPPORTED = [...PHONE_SUPPORTED, ...KEY_SUPPORTED]

const lines = (...xs: (string | false | undefined)[]): string[] =>
  xs.filter((x): x is string => typeof x === "string")

export function signUpOptionsFor(input: SignUpOptionsInput): SignUpOptions {
  const { creation, reach, extension, protonKept, refusedOften, ignoresHints, os } = input
  const { preferred, reopened } = input
  const copy = SIGN_UP_SHEET_COPY
  const keyWarning = copy.keyWarning
  const localCopy = PHONE_STEPS_COPY.local
  const row = creation.local ? creation : undefined
  const own = row?.managers.filter((m) => m !== "1password" && m !== "proton") ?? []
  const mac = row?.os === "macos"
  const listsOnePassword = row?.managers.includes("1password") ?? false
  const onePasswordAlone = row !== undefined && own.length === 0
  const offersProton = protonKept && (row?.managers.includes("proton") ?? false)
  const script = extension !== "none"
  const unsupported = extension === "bitwarden" || extension === "other"
  const viaExtension = extension === "1password"
  const macOnePassword = mac && listsOnePassword && !viaExtension
  const macWindow = macOnePassword && onePasswordAlone
  const offersOnePassword = viaExtension && listsOnePassword
  const linkOnly = reach === "no-hybrid"
  const phone = linkOnly
    ? input.phoneLink
      ? "phone"
      : undefined
    : ignoresHints
    ? "phone-or-key"
    : "phone"
  const computerLabel = mac ? copy.computer.macLabel : copy.computer.label
  const crossDevice = script && PHONE_STEPS_COPY.extension
  const windows = os === "windows"

  const options: SignUpOption[] = []
  if (offersOnePassword) {
    options.push({
      id: "1password",
      label: copy.onePassword.label,
      description: copy.onePassword.description,
      advice: [],
      supported: names(["1password"]),
    })
  }
  if (offersProton) {
    options.push({
      id: "proton",
      label: copy.proton.label,
      description: copy.proton.description,
      advice: [],
      protonWarning: copy.proton.warning,
      supported: names(["proton"]),
    })
  }
  if (own.length > 0) {
    const managers = names(macOnePassword ? [...own, "1password"] : own)
    options.push({
      id: "computer",
      label: computerLabel,
      description: `${copy.computer.savedIn} ${either(managers)}`,
      advice: lines(
        row?.windows10 && copy.computer.windows10,
        row?.edge && copy.computer.edgeHello,
        script ? localCopy.extension : listsOnePassword && !mac && localCopy.installExtension,
        refusedOften && localCopy.refusedOften,
      ),
      ...(own.includes("windows_hello") ? { helloWarning: copy.computer.helloWarning } : {}),
      supported: managers,
    })
  } else if (macWindow) {
    options.push({
      id: "computer",
      label: computerLabel,
      description: copy.computer.macWindow,
      advice: lines(
        localCopy.pickOnePassword,
        phone && localCopy.noOnePasswordHere,
        unsupported && localCopy.extension,
      ),
      supported: names(["1password"]),
    })
  }
  if (phone === "phone") {
    options.push({
      id: "phone",
      label: copy.phone.label,
      description: linkOnly ? copy.phone.linkDescription : copy.phone.description,
      advice: linkOnly ? [] : lines(crossDevice),
      ...(linkOnly ? { phoneLink: true as const } : {}),
      supported: PHONE_SUPPORTED,
    })
  } else if (phone === "phone-or-key") {
    options.push({
      id: "phone-or-key",
      label: copy.phoneOrKey.label,
      description: copy.phoneOrKey.description,
      advice: lines(windows && copy.phoneOrKey.windows, crossDevice),
      keyWarning,
      supported: ANOTHER_DEVICE_SUPPORTED,
    })
  }
  if (phone !== "phone-or-key") {
    const noPhone =
      phone === undefined &&
      (options.length === 0 ? PHONE_STEPS_COPY.noPhone.caption : copy.key.noPhone)
    options.push({
      id: "key",
      label: copy.key.label,
      description: copy.key.description,
      advice: lines(noPhone, crossDevice),
      keyWarning,
      supported: KEY_SUPPORTED,
    })
  }

  const first = (choices: readonly SignUpChoice[]) =>
    choices.find((c) => options.some((o) => o.id === c))
  const anotherDevice = first(["phone", "phone-or-key"]) ?? "key"
  const steer =
    refusedOften &&
    row !== undefined &&
    !reopened &&
    (preferred === undefined || routeForChoice(preferred) === "this-device")
  const selected: SignUpChoice = steer
    ? own.length > 0
      ? "computer"
      : anotherDevice
    : (preferred && first(FALLBACK[preferred])) ??
      (offersOnePassword
        ? "1password"
        : offersProton
        ? "proton"
        : own.length > 0
        ? "computer"
        : anotherDevice)

  const line: SignUpSheetLine | undefined =
    reopened === "unfinished"
      ? {
          kind: "unfinished",
          text:
            routeForChoice(selected) === "this-device" && first(["phone", "phone-or-key"])
              ? localCopy.unfinished
              : localCopy.unfinishedElsewhere,
        }
      : reopened
      ? {
          kind: "blocked",
          text: reopened === "blocked" ? localCopy.blocked : localCopy.blockedAgain,
        }
      : steer && selected !== "computer"
      ? { kind: "steered", text: localCopy.steered[selected === "key" ? "key" : "phone"] }
      : onePasswordAlone && listsOnePassword && !offersProton && !mac && !script
      ? { kind: "install-extension", text: localCopy.installExtension }
      : undefined
  return {
    options,
    selected,
    ...(line ? { line } : {}),
    ...(unsupported ? { warning: copy.extensionWarning } : {}),
  }
}
