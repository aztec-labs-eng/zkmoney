import { WalletError, type PasskeyRefusalCode } from "@obsidion/core/errors"
import type { LocalManager } from "../rules/laptopCreation.js"
import { PROTON_PASS, WINDOWS_HELLO } from "../rules/passkeyProviders.js"
import { MAC_FIREFOX_FLOOR, MAC_SAFARI_FLOOR } from "../browser/passkeyCapabilities.js"
import {
  IOS_PASSKEY_FLOOR,
  MACOS_APPLE_PRF_FLOOR,
  type UserAgentInfo,
  windowsReleaseFromHints,
} from "../browser/userAgentInfo.js"

type Data = Readonly<Record<string, string | undefined>>

function refusal(code: PasskeyRefusalCode, data: Data = {}, cause?: unknown): WalletError {
  const set: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) if (value !== undefined) set[key] = value
  return new WalletError(code, undefined, { data: set, ...(cause !== undefined && { cause }) })
}

export type LocalRouteOptions = { localManagers?: readonly LocalManager[] }

export type Advice =
  | { advice: "bitwarden"; host: string }
  | { advice: "samsungPass" }
  | { advice: "microsoftPasswordManager" }

const localTail = (managers: readonly LocalManager[]): Data =>
  managers.length ? { tail: "local", managers: managers.join(",") } : { tail: "phone" }

export const phoneRequired = (
  options: {
    providerName?: string
    ceremony?: "create" | "sign-in"
    advice?: Advice
  } & LocalRouteOptions = {},
): WalletError =>
  refusal("passkey.phoneRequired", {
    ...(options.localManagers
      ? { variant: "local", ...localTail(options.localManagers) }
      : {
          variant:
            options.providerName === WINDOWS_HELLO
              ? "windowsHello"
              : options.providerName
              ? "named"
              : options.ceremony === "create"
              ? "create"
              : undefined,
        }),
    provider: options.providerName,
    ...options.advice,
  })

export const deviceBound = (options: LocalRouteOptions = {}): WalletError =>
  refusal("passkey.deviceBound", options.localManagers ? localTail(options.localManagers) : {})

export type LaptopRefusalKind =
  | "apple"
  | "apple-withdrawn"
  | "unnamed"
  | "windows-hello"
  | "not-local"

export const laptopRefused = (
  kind: LaptopRefusalKind,
  managers: readonly LocalManager[] = [],
): WalletError =>
  refusal("passkey.laptopRefused", {
    kind,
    ...localTail(managers),
    macosFloor: kind === "apple" ? MACOS_APPLE_PRF_FLOOR : undefined,
  })

export const appleRefusedHere = (e: {
  code?: string
  data?: Readonly<Record<string, string>>
}): boolean => e.code === "passkey.laptopRefused" && e.data?.kind === "apple"

export const creationIncomplete = (
  kind: "mislabelled" | "other-credential" | "unverified",
): WalletError => refusal("passkey.creationIncomplete", { kind })

export const noPrf = (
  options: { manager?: LocalManager; signInOnIos?: true } & LocalRouteOptions = {},
): WalletError =>
  refusal("passkey.noPrf", {
    manager: options.manager,
    ...(options.localManagers
      ? localTail(options.localManagers)
      : options.manager === "proton"
      ? { tail: "protonApp" }
      : {}),
    advice: options.signInOnIos ? "signInOnIos" : undefined,
  })

export const providerUnsupported = (
  kind: "manager" | "security-key",
  options: {
    providerName?: string
    userAgent?: UserAgentInfo
    advice?: Advice
  } & LocalRouteOptions = {},
): WalletError => {
  const { providerName, localManagers } = options
  const local = localManagers && localTail(localManagers)
  const words: Data =
    kind === "security-key"
      ? { variant: "securityKey", ...local }
      : providerName === PROTON_PASS && localManagers?.includes("proton")
      ? { variant: "protonSheet", ...local }
      : { ...(local ?? { tail: "managersOrKey" }) }
  return refusal("passkey.providerUnsupported", {
    kind,
    provider: providerName,
    ...words,
    ...options.advice,
  })
}

export const singleSalt = (options: LocalRouteOptions = {}): WalletError =>
  refusal("passkey.singleSalt", options.localManagers ? localTail(options.localManagers) : {})

export const BACKUP_REFUSAL_KINDS = [
  "provider",
  "no-prf",
  "key-no-prf",
  "unverified",
  "other-credential",
  "same-manager",
] as const
export type BackupRefusalKind = (typeof BACKUP_REFUSAL_KINDS)[number]

export function backupRefused(
  kind: BackupRefusalKind,
  options: {
    providerName?: string
    userAgent?: UserAgentInfo
    overQr?: boolean
  } = {},
): WalletError {
  return refusal("passkey.backupRefused", {
    kind,
    variant: backupVariant(kind, options),
    provider: options.providerName,
  })
}

function backupVariant(
  kind: BackupRefusalKind,
  {
    providerName,
    userAgent,
    overQr,
  }: { providerName?: string; userAgent?: UserAgentInfo; overQr?: boolean },
): string {
  switch (kind) {
    case "provider":
      return overQr ? "providerOverQr" : "provider"
    case "no-prf":
      if (providerName === PROTON_PASS) return "noPrfProton"
      if (providerName !== WINDOWS_HELLO) return "noPrf"
      return userAgent && windowsReleaseFromHints(userAgent) === "10"
        ? "noPrfWindows10"
        : "noPrfWindowsHello"
    case "key-no-prf":
      return "keyNoPrf"
    case "unverified":
      return "unverified"
    case "other-credential":
      return "otherCredential"
    case "same-manager":
      return "sameManager"
  }
}

export const EXISTING_BACKUP_REFUSAL_KINDS = [
  "sign-up",
  "other-account",
  "no-prf",
  "unverified",
] as const
export type ExistingBackupRefusalKind = (typeof EXISTING_BACKUP_REFUSAL_KINDS)[number]

export const existingBackupRefused = (kind: ExistingBackupRefusalKind): WalletError =>
  refusal("passkey.existingBackupRefused", { kind })

export const phoneUnreachable = (): WalletError =>
  refusal("passkey.phoneUnreachable", {
    variant: "floors",
    safariFloor: MAC_SAFARI_FLOOR,
    firefoxFloor: MAC_FIREFOX_FLOOR,
  })

export const relatedOrigin = (
  cause: unknown,
  options: { iosBelowFloor?: boolean; bitwarden?: boolean; advice?: Advice } = {},
): WalletError =>
  refusal(
    "passkey.relatedOrigin",
    {
      ...(options.iosBelowFloor && { variant: "iosBelowFloor", iosFloor: IOS_PASSKEY_FLOOR }),
      bitwarden: options.bitwarden ? "true" : undefined,
      ...options.advice,
    },
    cause,
  )

export function isPasskeyCancelled(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name
  return name === "NotAllowedError" || name === "AbortError"
}

const WRITTEN = Symbol("passkeyWritten")

export function markPasskeyWritten<T>(err: T): T {
  if (typeof err === "object" && err !== null)
    Reflect.defineProperty(err, WRITTEN, { value: true, configurable: true })
  return err
}

export function passkeyWritten(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false
  if (Object.hasOwn(err, WRITTEN)) return true
  const cause = (err as { cause?: unknown }).cause
  return typeof cause === "object" && cause !== null && Object.hasOwn(cause, WRITTEN)
}
