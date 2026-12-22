import type { PhoneReach } from "../browser/passkeyCapabilities.js"
import type { PasskeyExtension } from "@obsidion/core/passkeyTelemetry"
import {
  BACKUP_ADD_SHEET_COPY,
  PHONE_STEPS_COPY,
  SIGN_UP_SHEET_COPY,
} from "../refusals/refusalCopy.js"
import type { OsFamily } from "../browser/userAgentInfo.js"
import type { PasskeyProvider } from "@obsidion/core/passkeyTelemetry"

export type BackupAddChoice = "1password" | "proton" | "computer" | "phone" | "phone-or-key" | "key"

export type BackupKeyWarning = typeof BACKUP_ADD_SHEET_COPY.keyWarning

export type BackupManagersLink = typeof BACKUP_ADD_SHEET_COPY.managersLink

export type BackupAddOption = {
  id: BackupAddChoice
  label: string
  description?: string
  advice: readonly string[]
  keyWarning?: BackupKeyWarning
  managersLink?: BackupManagersLink
  badge?: "recommended"
}

export type BackupAddOptionsInput = {
  reach: PhoneReach
  extension: PasskeyExtension
  protonKept: boolean
  ignoresHints: boolean
  os: OsFamily
  signUpManager?: string
  signUpProvider?: PasskeyProvider
}

export type BackupAddOptions = {
  options: readonly BackupAddOption[]
  selected: BackupAddChoice
  signUpManager?: string
  signUpProvider?: PasskeyProvider
}

const lines = (...xs: (string | false | undefined)[]): string[] =>
  xs.filter((x): x is string => typeof x === "string")

export function backupAddOptionsFor(input: BackupAddOptionsInput): BackupAddOptions {
  const { reach, extension, protonKept, ignoresHints, os, signUpManager, signUpProvider } = input
  const copy = SIGN_UP_SHEET_COPY
  const own = BACKUP_ADD_SHEET_COPY
  const script = extension !== "none"
  const phone = reach === "no-hybrid" ? undefined : ignoresHints ? "phone-or-key" : "phone"
  const crossDevice = script && PHONE_STEPS_COPY.extension

  const options: BackupAddOption[] = []
  if (phone === "phone") {
    options.push({
      id: "phone",
      label: copy.phone.label,
      description: own.phone.description,
      advice: lines(crossDevice),
      managersLink: own.managersLink,
      badge: "recommended",
    })
  } else if (phone === "phone-or-key") {
    options.push({
      id: "phone-or-key",
      label: copy.phoneOrKey.label,
      description: own.phoneOrKey.description,
      advice: lines(os === "windows" && copy.phoneOrKey.windows, crossDevice),
      keyWarning: own.keyWarning,
      managersLink: own.managersLink,
      badge: "recommended",
    })
  }
  if (phone !== "phone-or-key") {
    options.push({
      id: "key",
      label: copy.key.label,
      description: own.key.description,
      advice: lines(phone === undefined && copy.key.noPhone, crossDevice),
      keyWarning: own.keyWarning,
    })
  }
  options.push({
    id: extension === "1password" ? "1password" : "computer",
    label: own.manager.label,
    advice: lines(extension !== "1password" && script && PHONE_STEPS_COPY.local.extension),
    ...(phone === undefined && { managersLink: own.managersLink }),
  })
  if (protonKept && signUpProvider !== "proton_pass") {
    options.push({
      id: "proton",
      label: own.proton.label,
      description: own.proton.description,
      advice: [],
    })
  }
  return {
    options,
    selected: phone ?? "key",
    ...(signUpManager && { signUpManager }),
    ...(signUpProvider && { signUpProvider }),
  }
}
