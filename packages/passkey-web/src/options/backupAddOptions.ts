import type { PhoneReach } from "../browser/passkeyCapabilities.js"
import type { PasskeyExtension } from "../telemetry/passkeyTelemetryVocabulary.js"
import {
  BACKUP_ADD_SHEET_COPY,
  PHONE_STEPS_COPY,
  SIGN_UP_SHEET_COPY,
} from "../refusals/refusalCopy.js"
import type { OsFamily } from "../browser/userAgentInfo.js"
import type { PasskeyProvider } from "../telemetry/passkeyTelemetryVocabulary.js"

/** Where the user says the backup passkey will live. */
export type BackupAddChoice = "1password" | "proton" | "computer" | "phone" | "phone-or-key" | "key"

export type BackupKeyWarning = typeof BACKUP_ADD_SHEET_COPY.keyWarning

export type BackupManagersLink = typeof BACKUP_ADD_SHEET_COPY.managersLink

export type BackupAddOption = {
  id: BackupAddChoice
  label: string
  /** Absent on the password manager option: its description names `signUpManager`. */
  description?: string
  advice: readonly string[]
  /** On every option that can reach a key, which keeps the only copy of the backup. */
  keyWarning?: BackupKeyWarning
  /** Where a phone is reached, else on this computer: not every manager is admitted. */
  managersLink?: BackupManagersLink
  /** The phone is recommended: a backup there survives losing this computer, one here is lost. */
  badge?: "recommended"
}

export type BackupAddOptionsInput = {
  reach: PhoneReach
  /** Which extension's script answers the page's creation. */
  extension: PasskeyExtension
  /** Whether the page-start lock kept Proton Pass's creation wrapper. */
  protonKept: boolean
  /** See `ignoresHintsFor`. */
  ignoresHints: boolean
  os: OsFamily
  /** The sign-up passkey's manager, where this browser recorded it: the backup belongs elsewhere. */
  signUpManager?: string
  /** That manager's provider (`providerSlugFor`), beside its name. */
  signUpProvider?: PasskeyProvider
}

export type BackupAddOptions = {
  options: readonly BackupAddOption[]
  selected: BackupAddChoice
  /** Where the sign-up passkey lives, where this browser recorded it: the lead names it. */
  signUpManager?: string
  /** That manager's provider, which the view branches on instead of its name. */
  signUpProvider?: PasskeyProvider
}

const lines = (...xs: (string | false | undefined)[]): string[] =>
  xs.filter((x): x is string => typeof x === "string")

/**
 * The Passkeys sheet's picker for a backup passkey, and the option it opens on: another device
 * first, a password manager last. A password manager is always offered: a backup has no route rule,
 * admission reads the answer. With 1Password's extension answering the page it is that option, so
 * the extension answers it.
 */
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
  // A backup in the sign-up passkey's own manager is refused.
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
