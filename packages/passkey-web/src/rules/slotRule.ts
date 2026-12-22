import { ZERO_AAGUID } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import type {
  PasskeyAttachment,
  PasskeyHint,
  PasskeyResidentKey,
} from "../ceremony/passkeyCeremony.js"
import type { DevicePosture } from "../browser/devicePosture.js"
import type { LocalManager } from "./laptopCreation.js"
import { providerNameFor } from "./passkeyProviders.js"
import { type Advice, laptopRefused, phoneRequired } from "../refusals/passkeyErrors.js"

export type { PrfSlot }

export const slotForAttachment = (attachment: PasskeyAttachment): PrfSlot =>
  attachment === "platform" ? "second" : "first"

const PHYSICAL_TRANSPORTS: readonly string[] = ["usb", "nfc", "ble", "smart-card"]

export const isPhysicalOnly = (transports: readonly string[] | undefined): boolean =>
  Boolean(transports?.length) && transports!.every((t) => PHYSICAL_TRANSPORTS.includes(t))

export function isSecurityKey(response: {
  authenticatorAttachment?: PasskeyAttachment
  transports: readonly string[] | undefined
  attestedAaguid?: string
}): boolean {
  if (response.authenticatorAttachment !== "cross-platform") return false
  if (isPhysicalOnly(response.transports)) return true
  return response.transports?.length === 0 && response.attestedAaguid === ZERO_AAGUID
}

const IMPLIED_KEY_TRANSPORTS: readonly string[] = ["usb", "nfc", "smart-card"]

export function impliedKeyTransports(evidence: {
  authenticatorAttachment?: PasskeyAttachment
  backupEligible?: boolean
}): readonly string[] | undefined {
  const key =
    evidence.authenticatorAttachment === "cross-platform" && evidence.backupEligible === false
  return key ? IMPLIED_KEY_TRANSPORTS : undefined
}

const expectedAtCreation = (
  posture: DevicePosture,
  securityKey: boolean,
  local: boolean,
): PasskeyAttachment => {
  if (securityKey) return "cross-platform"
  if (posture !== "laptop") return "platform"
  return local ? "platform" : "cross-platform"
}

export function checkCreationRoute(
  posture: DevicePosture,
  attachment: PasskeyAttachment | undefined,
  securityKey: boolean,
  providerName?: string,
  localManagers?: readonly LocalManager[],
  advice?: Advice,
): void {
  const local = localManagers !== undefined
  if (attachment === expectedAtCreation(posture, securityKey, local)) return
  if (securityKey) throw new WalletError("passkey.securityKeyRequired")
  if (posture === "phone") throw new WalletError("passkey.localPasskeyRequired")
  if (localManagers) {
    if (attachment === "cross-platform") {
      throw laptopRefused("not-local", localManagers)
    }
    throw phoneRequired({ localManagers })
  }
  throw phoneRequired({
    ceremony: "create",
    providerName: attachment === "platform" ? providerName : undefined,
    advice,
  })
}

export function checkAssertionRoute(
  posture: DevicePosture,
  attachment: PasskeyAttachment | undefined,
  localAllowed = false,
): void {
  if (posture !== "laptop") return
  if (attachment === "cross-platform") return
  if (localAllowed && attachment === "platform") return
  throw phoneRequired()
}

export const requestedAttachment = (
  posture: DevicePosture,
  local = false,
): PasskeyAttachment | undefined => {
  if (posture !== "laptop") return undefined
  return local ? "platform" : "cross-platform"
}

const LAPTOP_CREATION_WAIT_MS = 300_000

export const creationTimeoutMs = (posture: DevicePosture, local = false): number | undefined =>
  posture === "laptop" && !local ? LAPTOP_CREATION_WAIT_MS : undefined

const LOCAL_TRANSPORT = "internal"

const CROSS_DEVICE_TRANSPORTS: readonly string[] = ["hybrid", ...PHYSICAL_TRANSPORTS]

export function offerableTransports(
  posture: DevicePosture,
  transports?: readonly string[],
  localAllowed = false,
): readonly string[] | undefined {
  if (posture !== "laptop") return transports?.length ? transports : undefined
  if (localAllowed) return isPhysicalOnly(transports) ? transports : undefined
  const offered = transports?.filter((t) => t !== LOCAL_TRANSPORT) ?? []
  return offered.length ? offered : CROSS_DEVICE_TRANSPORTS
}

const namingSecurityKey = (hints: readonly PasskeyHint[]): readonly PasskeyHint[] =>
  hints.includes("security-key") ? hints : [...hints, "security-key"]

const PHONE_CREATION_HINTS: readonly PasskeyHint[] = ["client-device", "security-key"]

export const LAPTOP_CREATION_HINTS: readonly PasskeyHint[] = ["hybrid", "security-key"]

export const LAPTOP_LOCAL_HINTS: readonly PasskeyHint[] = ["client-device"]

export const LAPTOP_LOCAL_CREATION_HINTS: readonly PasskeyHint[] = ["client-device", "security-key"]

export function creationHintsFor(
  posture: DevicePosture,
  laptopHints?: readonly PasskeyHint[] | null,
  local = false,
): readonly PasskeyHint[] | undefined {
  if (posture !== "laptop") return PHONE_CREATION_HINTS
  if (laptopHints === null) return undefined
  if (local) return laptopHints?.length ? laptopHints : LAPTOP_LOCAL_CREATION_HINTS
  return laptopHints?.length ? namingSecurityKey(laptopHints) : LAPTOP_CREATION_HINTS
}

export function residentKeyFor(
  posture: DevicePosture,
  hints: readonly PasskeyHint[] | undefined,
): PasskeyResidentKey {
  return posture === "laptop" && hints?.includes("security-key") ? "preferred" : "required"
}

const LAPTOP_SIGN_IN_HINTS: readonly PasskeyHint[] = ["hybrid", "security-key"]

export const EVERY_SIGN_IN_ROUTE: readonly PasskeyHint[] = [
  "client-device",
  "hybrid",
  "security-key",
]

export function chosenKeyHints(transports?: readonly string[]): readonly PasskeyHint[] {
  const routes = new Set((transports ?? []).map(routeOf))
  const named = EVERY_SIGN_IN_ROUTE.filter((hint) => routes.has(hint))
  return named.length ? named : EVERY_SIGN_IN_ROUTE
}

const routeOf = (transport: string): PasskeyHint | undefined => {
  if (transport === LOCAL_TRANSPORT) return "client-device"
  if (transport === "hybrid") return "hybrid"
  return PHYSICAL_TRANSPORTS.includes(transport) ? "security-key" : undefined
}

export function signInHintsFor(
  posture: DevicePosture,
  laptopHints?: readonly PasskeyHint[] | null,
  localAllowed = false,
  securityKey = false,
  chosen?: { transports?: readonly string[] },
): readonly PasskeyHint[] | undefined {
  if (posture !== "laptop" || laptopHints === null) return undefined
  if (laptopHints?.length) return namingSecurityKey(laptopHints)
  if (!localAllowed) return LAPTOP_SIGN_IN_HINTS
  if (chosen) return chosenKeyHints(chosen.transports)
  return securityKey ? namingSecurityKey(LAPTOP_LOCAL_HINTS) : LAPTOP_LOCAL_HINTS
}

export type AccountKey = {
  credentialId: string
  backup: boolean
  aaguid?: string
  usedAt?: number
}

export type SignInKeyChoice = {
  credentialId: string
  label: string
  provider?: string
  lastUsed?: true
}

export function signInKeyChoices(keys: readonly AccountKey[]): SignInKeyChoice[] | undefined {
  const byId = new Map<string, AccountKey>()
  for (const key of keys) if (!byId.has(key.credentialId)) byId.set(key.credentialId, key)
  const unique = [...byId.values()]
  if (unique.length < 2) return undefined
  const lastUsed = unique.reduce<AccountKey | undefined>(
    (latest, k) => (k.usedAt !== undefined && k.usedAt > (latest?.usedAt ?? -1) ? k : latest),
    undefined,
  )
  const choice = (key: AccountKey, label: string): SignInKeyChoice => {
    const provider = providerNameFor(key.aaguid)
    return {
      credentialId: key.credentialId,
      label,
      ...(provider ? { provider } : {}),
      ...(key === lastUsed ? { lastUsed: true as const } : {}),
    }
  }
  const backups = unique.filter((k) => k.backup)
  return [
    ...unique.filter((k) => !k.backup).map((k) => choice(k, "Sign-up passkey")),
    ...backups.map((k, i) =>
      choice(k, backups.length > 1 ? `Backup passkey ${i + 1}` : "Backup passkey"),
    ),
  ]
}
