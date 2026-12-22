import type { PrfSlot } from "@obsidion/core/types"
import type {
  PasskeyAnswerEvidence,
  PasskeyAssertResult,
  PasskeyAttachment,
  PasskeyCreateResult,
  PasskeyHint,
} from "../ceremony/passkeyCeremony.js"
import { preferredSlot } from "./evidence.js"
import { providerAllowed, providerNameFor, providerSlugFor } from "./passkeyProviders.js"
import type { PasskeyProvider } from "@obsidion/core/passkeyTelemetry"
import {
  type OsFamily,
  type UserAgentInfo,
  windowsReleaseFromHints,
} from "../browser/userAgentInfo.js"

export type BackupCandidateProvider = "windows_hello" | "proton_pass" | "samsung_pass"

export type BackupCandidate = { osFamilies: readonly OsFamily[]; measured: boolean }

export type BackupCandidates = Readonly<Record<BackupCandidateProvider, BackupCandidate>>

export const BACKUP_CANDIDATES: BackupCandidates = {
  windows_hello: { osFamilies: ["windows"], measured: true },
  proton_pass: {
    osFamilies: ["macos", "windows", "linux", "chromeos", "android", "ios", "unknown"],
    measured: true,
  },
  samsung_pass: { osFamilies: ["android"], measured: true },
}

export const BACKUP_CREATION_HINTS: readonly PasskeyHint[] = ["client-device", "security-key"]

const WINDOWS_10_BACKUP_WARNING =
  "On Windows 10, Windows Hello can't hold a backup passkey. Use a security key, Google Password " +
  "Manager in Chrome, or 1Password."

export function windowsHelloBackupWarning(
  info: Pick<UserAgentInfo, "osFamily" | "osVersionReported" | "osVersionFromHints">,
  options: Pick<BackupAdmissionOptions, "candidates"> = {},
): string | undefined {
  if (windowsReleaseFromHints(info) !== "10") return undefined
  const candidates = options.candidates ?? BACKUP_CANDIDATES
  return candidates.windows_hello.measured ? WINDOWS_10_BACKUP_WARNING : undefined
}

export type BackupAnswer = {
  aaguid: string | undefined
  securityKey: boolean
  attachment: PasskeyAttachment | undefined
  osFamily: OsFamily
}

export type BackupAdmissionOptions = {
  extraProviders?: readonly string[]
  candidates?: BackupCandidates
}

const KEY_SLUGS: ReadonlySet<PasskeyProvider> = new Set(["yubikey", "ledger", "trezor"])

export function backupProviderAllowed(
  answer: BackupAnswer,
  options: BackupAdmissionOptions = {},
): boolean {
  const slug = providerSlugFor(answer.aaguid)
  if (answer.securityKey) return KEY_SLUGS.has(slug) || providerNameFor(answer.aaguid) === undefined
  if (providerAllowed(answer.aaguid, false, options.extraProviders)) return true
  const candidates = options.candidates ?? BACKUP_CANDIDATES
  if (!Object.hasOwn(candidates, slug)) return false
  const candidate = candidates[slug as BackupCandidateProvider]
  return (
    candidate.measured &&
    answer.attachment === "platform" &&
    candidate.osFamilies.includes(answer.osFamily)
  )
}

const prf32 = (out: Uint8Array | undefined): Uint8Array | undefined =>
  out?.length === 32 ? out : undefined

export function backupPrfFrom(response: {
  authenticatorAttachment?: PasskeyAttachment
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
}): { slot: PrfSlot; prfOutput: Uint8Array } | undefined {
  const preferred = preferredSlot(response.authenticatorAttachment)
  const other: PrfSlot = preferred === "first" ? "second" : "first"
  for (const slot of [preferred, other]) {
    const prfOutput = prf32(slot === "first" ? response.prfFirst : response.prfSecond)
    if (prfOutput) return { slot, prfOutput }
  }
  return undefined
}

const UNNAMED: ReadonlySet<PasskeyProvider> = new Set(["unknown", "not_reported"])

export function sameBackupManager(
  rootAaguid: string | undefined,
  backup: { aaguid: string | undefined; securityKey: boolean },
): boolean | undefined {
  if (backup.securityKey) return false
  const root = providerSlugFor(rootAaguid)
  const added = providerSlugFor(backup.aaguid)
  if (UNNAMED.has(root) || UNNAMED.has(added)) return undefined
  if (root === "other" && added === "other") {
    return rootAaguid!.toLowerCase() === backup.aaguid!.toLowerCase()
  }
  return root === added
}

export type BackupPasskeyFacts = {
  provider: PasskeyProvider
  aaguid?: string
  deviceBound?: boolean
  prfAtCreate?: boolean
}

function providerFacts(
  aaguid: string | undefined,
): Pick<BackupPasskeyFacts, "provider" | "aaguid"> {
  const provider = providerSlugFor(aaguid)
  return provider === "other" ? { provider, aaguid: aaguid!.toLowerCase() } : { provider }
}

const deviceBoundFact = (backupEligible: boolean | undefined) =>
  backupEligible === undefined ? {} : { deviceBound: !backupEligible }

export function backupCreationFacts(created: PasskeyCreateResult): BackupPasskeyFacts {
  return {
    ...providerFacts(created.attestedAaguid),
    ...deviceBoundFact(created.backupEligible),
    prfAtCreate: Boolean(prf32(created.prfFirst) ?? prf32(created.prfSecond)),
  }
}

export function backupAnswerFacts(
  evidence: Pick<PasskeyAnswerEvidence, "aaguid" | "backupEligible">,
): BackupPasskeyFacts {
  return { ...providerFacts(evidence.aaguid), ...deviceBoundFact(evidence.backupEligible) }
}

export function backupSignInFacts(
  assertion: Pick<PasskeyAssertResult, "backupEligible">,
  known: { aaguid?: string } = {},
): BackupPasskeyFacts {
  return { ...providerFacts(known.aaguid), ...deviceBoundFact(assertion.backupEligible) }
}
