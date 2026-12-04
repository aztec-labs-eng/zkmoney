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

/**
 * Backup passkey reporters: one `backup_passkey_add` per add attempt, one `backup_passkey_sign_in`
 * per sign-in with a backup passkey, and `backup_rotation_unreadable` when a saved rotation fails
 * its check. All go through the consent-gated `fireEvent`.
 */

export const BACKUP_PASSKEY_OUTCOMES = ["succeeded", "cancelled", "refused", "failed"] as const
export type BackupPasskeyOutcome = (typeof BACKUP_PASSKEY_OUTCOMES)[number]

/**
 * Where an add was asked to save the passkey (`none` without a picker, `existing` for a backup the
 * account already has, picked again), and its try in the sheet.
 */
export interface BackupAddContext {
  choice: BackupAddChoice | "none" | "existing"
  attempt: "1" | "2+"
}

/** How a backup sign-in came: signing in, or unlocking a signed-in page. */

/**
 * The ceremony one backup add runs on. It has no passkey tracker, so an add never writes a
 * `passkey_ceremony` row, never joins an open attempt, and never takes the signup channel. Its
 * request hook hands over what the browser said about a passkey it saved, read before the
 * response is decoded, so an add that fails on the decode still names the provider. Its requests
 * reach a Proton Pass wrapper the page's lock kept aside, where one exists.
 */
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
  // An error whose fields throw when read is still a failure.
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

/** The id rides only for an `other` provider whose id is itself unlisted, lowercased. */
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
  // Telemetry never fails the add.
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

/**
 * Runs one backup add attempt and reports it once, when `run` settles: `succeeded` when it
 * resolves, else what its error maps to. `run` gets the ceremony to run on and the observer to
 * pass to `runBackupPasskeyCreation`, so a refusal, a dismissed second prompt or a saved passkey
 * whose response failed to decode still names the passkey. The ceremony reports the tab's request
 * to `passkeyRequest`. `context` rides on the report.
 */
export async function trackBackupPasskeyAdd<T>(
  analytics: Analytics,
  clock: CeremonyClock,
  passkeyRequest: TabRequestSink,
  run: (ceremony: PasskeyCeremony, observe: CeremonyObserver) => Promise<T>,
  context?: BackupAddContext,
): Promise<T> {
  let saved: PasskeyAnswerEvidence | undefined
  let facts: BackupPasskeyFacts | undefined
  // Read beside the ceremony, so the prompt still opens on the tap. Windows Hello's key material
  // depends on the release; the event keeps the release only, never the build.
  const windowsRelease = bestEffort("unknown", userAgentInfoSoon().then(windowsReleaseFromHints))
  const ceremony = backupPasskeyCeremony(clock, passkeyRequest, (evidence) => {
    saved = evidence
  })
  const observe: CeremonyObserver = (event) => {
    // Unreadable facts leave the add with what the browser said, if anything. A backup the account
    // already has is described by the assertion that picked it.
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

/** One call per sign-in whose answering key is a backup passkey, once its outcome is known. */
export function reportBackupPasskeySignIn(
  analytics: Pick<Analytics, "fireEvent">,
  outcome: BackupPasskeyOutcome,
  facts: BackupPasskeyFacts = { provider: "unknown" },
  route?: BackupSignInRoute,
): void {
  // Telemetry never fails a sign-in.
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
