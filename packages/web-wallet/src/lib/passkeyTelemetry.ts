import {
  type PasskeyCeremonyProps,
  type PasskeyClassification,
  type PasskeyFlow,
  createPasskeyTelemetry,
  lastPasskeyEnvironment,
  providerSlugFor,
} from "@obsidion/passkey-web"
import { PASSKEY_ENVIRONMENT_KEY } from "../platform/auth/passkeyEnvironmentKey"
import { UNASKED_PASSKEY_MESSAGE } from "../platform/auth/unaskedPasskey"
import { type PasskeyDivergence, fireEvent, fireSignupEvent } from "./analytics"

const PASSKEY_MISMATCH: PasskeyClassification = { outcome: "refused", reason: "passkey_mismatch" }
const SESSION_LOST: PasskeyClassification = { outcome: "failed", reason: "session_lost" }

// Read by shape: the auth service that tags the verdict imports this module.
const storedAddressMismatch = (error: unknown): { verdict?: unknown } | undefined => {
  const named = error as { name?: unknown; verdict?: unknown } | null | undefined
  return named?.name === "StoredAddressMismatchError" ? named : undefined
}

/**
 * What a result says of this computer's own passkey copy, if anything: it certainly returned the
 * wrong key, or a Mac answered a sign-in with it and no wallet was found. The second is likely
 * divergence, not proof: a passkey that has no wallet looks the same.
 */
function divergenceOf(row: PasskeyCeremonyProps): PasskeyDivergence | undefined {
  const { ceremony } = row
  if (ceremony !== "sign_in" && ceremony !== "unlock") return undefined
  const certain = row.reason === "local_copy_wrong_key"
  const likely =
    row.reason === "no_wallet_for_passkey" &&
    ceremony === "sign_in" &&
    row.device_class === "laptop" &&
    row.os === "macos" &&
    row.route === "same_device"
  if (!certain && !likely) return undefined
  return {
    reason: certain ? "local_copy_wrong_key" : "no_wallet_for_passkey",
    ceremony,
    os: row.os,
    browser: row.browser,
    ...(row.extension_present ? { extension_present: row.extension_present } : {}),
    ...(row.os_version ? { os_version: row.os_version } : {}),
  }
}

const walletTracker = () =>
  createPasskeyTelemetry({
    send: (props) => {
      fireEvent("passkey_ceremony", props)
      const divergence = divergenceOf(props)
      if (divergence) fireSignupEvent({ event: "passkey_divergence", props: divergence })
    },
    extraNames: {
      PasskeyMismatchError: PASSKEY_MISMATCH,
      HintedKeyMismatchError: PASSKEY_MISMATCH,
      SignerKeyMismatchError: { outcome: "failed", reason: "signer_mismatch" },
      NoPasskeySessionError: SESSION_LOST,
      SessionChangedError: SESSION_LOST,
      GateCancelledError: { outcome: "cancelled", reason: "in_app_cancel" },
    },
    extraPredicates: [
      {
        test: (error) => storedAddressMismatch(error)?.verdict === "wrong-key",
        classification: { outcome: "refused", reason: "local_copy_wrong_key" },
      },
      {
        test: (error) => storedAddressMismatch(error) !== undefined,
        classification: PASSKEY_MISMATCH,
      },
      {
        test: (error) => error instanceof Error && error.message === UNASKED_PASSKEY_MESSAGE,
        classification: PASSKEY_MISMATCH,
      },
    ],
    fallbackProvider: () =>
      providerSlugFor(lastPasskeyEnvironment(PASSKEY_ENVIRONMENT_KEY)?.aaguid),
  })

/**
 * The wallet's one passkey tracker. Its events go out through `fireEvent`, which sends a result the
 * signup flow opened identifier-free and holds every other one behind the analytics answer.
 * A mismatched passkey reads the same on every path, apart from the certain wrong key. A result
 * that points at a diverged copy also sends `passkey_divergence`, identifier-free whatever the
 * answer.
 */
export let passkeyTelemetry = walletTracker()

/** Test-only seam: the tracker a fresh page load would hold, with none of its counts or dedupes. */
export function __resetPasskeyTelemetryForTests(): void {
  passkeyTelemetry = walletTracker()
}

const SIGNING_FLOWS: readonly PasskeyFlow[] = [
  "send",
  "paylink-create",
  "paylink-claim-l1",
  "withdraw",
  // A signup funded by a payment link signs one batch to spend it, with the passkey just made.
  "onboarding",
]

/** The proving screens holding an attempt, newest last. */
const signingFlows: { flow: PasskeyFlow }[] = []

/** Names the flow a signature belongs to until the returned release is called. */
export function holdSigningFlow(flow: string): () => void {
  const hold: { flow: PasskeyFlow } = {
    flow: SIGNING_FLOWS.find((known) => known === flow) ?? "other",
  }
  signingFlows.push(hold)
  return () => {
    const index = signingFlows.indexOf(hold)
    if (index >= 0) signingFlows.splice(index, 1)
  }
}

/** The flow of the newest screen still holding one, else `other`. */
export const activeSigningFlow = (): PasskeyFlow => signingFlows.at(-1)?.flow ?? "other"
