import type { BackupSignInRoute, UnreadableRotationRow } from "@obsidion/front-core"
import { WalletError, bestEffort, bestEffortSync, isPasskeyRefusal } from "@obsidion/core/errors"
import {
  type BackupAddChoice,
  type BackupPasskeyFacts,
  BrowserPasskeyCeremony,
  type CeremonyClock,
  type CeremonyObserver,
  DEFAULT_CEREMONY_TIMING,
  type PasskeyAnswerEvidence,
  type PasskeyCeremony,
  type PasskeyRequestHook,
  type TabRequestSink,
  backupAnswerFacts,
  backupCreationFacts,
  backupSignInFacts,
  isPasskeyCancelled,
  providerSlugFor,
  windowsReleaseFromHints,
} from "@obsidion/passkey-web"
import { userAgentInfoSoon } from "../platform/userAgent"
import type { Analytics } from "./analytics"

export const BACKUP_PASSKEY_OUTCOMES = ["succeeded", "cancelled", "refused", "failed"] as const
export type BackupPasskeyOutcome = (typeof BACKUP_PASSKEY_OUTCOMES)[number]

export interface BackupAddContext {
  choice: BackupAddChoice | "none" | "existing"
  attempt: "1" | "2+"
}

function backupPasskeyCeremony(
  clock: CeremonyClock,
  passkeyRequest: TabRequestSink,
  saved: (evidence: PasskeyAnswerEvidence) => void,
): PasskeyCeremony {
  const hook: PasskeyRequestHook = (signal) => {
    if (signal.phase === "answered" && signal.kind === "create") saved(signal.evidence)
  }
  return new BrowserPasskeyCeremony(clock, DEFAULT_CEREMONY_TIMING, hook, passkeyRequest)
}

export function backupPasskeyOutcomeFor(
  error: unknown,
): Exclude<BackupPasskeyOutcome, "succeeded"> {
  return bestEffortSync<Exclude<BackupPasskeyOutcome, "succeeded">>(
    "unknown",
    () => {
      if (isPasskeyCancelled(error)) return "cancelled"
      if (error instanceof WalletError && isPasskeyRefusal(error.code)) return "refused"
      return "failed"
    },
    "failed",
  )
}

function otherAaguid(facts: BackupPasskeyFacts | undefined): string | undefined {
  const aaguid = facts?.aaguid?.toLowerCase()
  return facts?.provider === "other" && providerSlugFor(aaguid) === "other" ? aaguid : undefined
}

function reportBackupPasskeyAdd(
  analytics: Analytics,
  outcome: BackupPasskeyOutcome,
  facts: BackupPasskeyFacts | undefined,
  windowsRelease: "10" | "11" | undefined,
  context: BackupAddContext | undefined,
  error?: unknown,
): void {
  bestEffortSync(
    "unknown",
    () =>
      analytics.fireEvent("backup_passkey_add", {
        outcome,
        provider: facts?.provider ?? "unknown",
        device_bound: facts?.deviceBound,
        prf_at_create: facts?.prfAtCreate,
        reason:
          error instanceof WalletError &&
          (error.code === "passkey.backupRefused" || error.code === "passkey.existingBackupRefused")
            ? error.data?.kind
            : undefined,
        aaguid: otherAaguid(facts),
        windows_release: windowsRelease,
        choice: context?.choice,
        attempt: context?.attempt,
      }),
    undefined,
  )
}

export async function trackBackupPasskeyAdd<T>(
  analytics: Analytics,
  clock: CeremonyClock,
  passkeyRequest: TabRequestSink,
  run: (ceremony: PasskeyCeremony, observe: CeremonyObserver) => Promise<T>,
  context?: BackupAddContext,
): Promise<T> {
  let saved: PasskeyAnswerEvidence | undefined
  let facts: BackupPasskeyFacts | undefined
  const windowsRelease = bestEffort("unknown", userAgentInfoSoon().then(windowsReleaseFromHints))
  const ceremony = backupPasskeyCeremony(clock, passkeyRequest, (evidence) => {
    saved = evidence
  })
  const observe: CeremonyObserver = (event) => {
    if (event.phase === "created")
      facts = bestEffortSync("unknown", () => backupCreationFacts(event.result), facts)
    if (event.phase === "asserted")
      facts = bestEffortSync("unknown", () => backupSignInFacts(event.result), facts)
  }
  let result: T
  try {
    result = await run(ceremony, observe)
  } catch (error) {
    const known = facts ?? (saved && backupAnswerFacts(saved))
    reportBackupPasskeyAdd(
      analytics,
      backupPasskeyOutcomeFor(error),
      known,
      await windowsRelease,
      context,
      error,
    )
    throw error
  }
  reportBackupPasskeyAdd(analytics, "succeeded", facts, await windowsRelease, context)
  return result
}

export function reportBackupPasskeySignIn(
  analytics: Pick<Analytics, "fireEvent">,
  outcome: BackupPasskeyOutcome,
  facts: BackupPasskeyFacts = { provider: "unknown" },
  route?: BackupSignInRoute,
): void {
  bestEffortSync(
    "unknown",
    () =>
      analytics.fireEvent("backup_passkey_sign_in", {
        outcome,
        provider: facts.provider,
        device_bound: facts.deviceBound,
        aaguid: otherAaguid(facts),
        route,
      }),
    undefined,
  )
}

export function reportBackupRotationUnreadable(
  analytics: Analytics,
  row: UnreadableRotationRow,
): void {
  analytics.fireEvent("backup_rotation_unreadable", {
    phase: row.phase,
    outcome: row.outcome,
    unswept: row.unswept,
  })
}
