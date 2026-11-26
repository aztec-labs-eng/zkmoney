import type { PasskeyFlow } from "@obsidion/core/telemetry"
import type { PasskeyEnvironment } from "../platform/auth/passkey/browser/passkeyEnvironment"
import { providerSlugFor } from "../platform/auth/passkey/rules/passkeyProviders"
import type { PasskeyClassification } from "../platform/auth/passkey/telemetry/passkeyTelemetry"
import {
  type PasskeyTelemetry,
  type PasskeyTelemetryOptions,
  createPasskeyTelemetry,
} from "../platform/auth/passkey/telemetry/passkeyTelemetryTracker"
import { WalletError } from "@obsidion/core/errors"

const PASSKEY_MISMATCH: PasskeyClassification = { outcome: "refused", reason: "passkey_mismatch" }
const SESSION_LOST: PasskeyClassification = { outcome: "failed", reason: "session_lost" }

const SIGNING_FLOWS: readonly PasskeyFlow[] = [
  "send",
  "paylink-create",
  "paylink-claim-l1",
  "withdraw",
  // A signup funded by a payment link signs one batch to spend it, with the passkey just made.
  "onboarding",
  "backup",
]

/** The page's passkey tracker, and the proving screens that name the flow a signature belongs to. */
export interface WalletPasskeys {
  /**
   * The wallet's one passkey tracker. Its events go out through the page's `fireEvent`, which sends
   * a result the signup flow opened identifier-free and holds every other one behind the analytics
   * answer. A mismatched passkey reads the same on every path.
   */
  readonly tracker: PasskeyTelemetry
  /** The page's last passkey environment, from its device keys once the Page binds them. */
  bindEnvironment(read: () => PasskeyEnvironment | null): void
  /** Names the flow a signature belongs to until the returned release is called. */
  holdSigningFlow(flow: string): () => void
  /** The flow of the newest screen still holding one, else `other`. */
  activeSigningFlow(): PasskeyFlow
}

export function createWalletPasskeys(send: PasskeyTelemetryOptions["send"]): WalletPasskeys {
  let lastEnvironment = (): PasskeyEnvironment | null => null
  /** The proving screens holding an attempt, newest last. */
  const signingFlows: { flow: PasskeyFlow }[] = []
  return {
    tracker: createPasskeyTelemetry({
      send,
      extraNames: {
        PasskeyMismatchError: PASSKEY_MISMATCH,
        HintedKeyMismatchError: PASSKEY_MISMATCH,
        StoredAddressMismatchError: PASSKEY_MISMATCH,
        PasskeyEnvelopeError: { outcome: "failed", reason: "backup_envelope" },
        SignerKeyMismatchError: { outcome: "failed", reason: "signer_mismatch" },
        NoPasskeySessionError: SESSION_LOST,
        SessionChangedError: SESSION_LOST,
        GateCancelledError: { outcome: "cancelled", reason: "in_app_cancel" },
      },
      extraPredicates: [
        {
          test: (error) => error instanceof WalletError && error.code === "passkey.unasked",
          classification: PASSKEY_MISMATCH,
        },
      ],
      fallbackProvider: () => providerSlugFor(lastEnvironment()?.aaguid),
    }),
    bindEnvironment(read) {
      lastEnvironment = read
    },
    holdSigningFlow(flow) {
      const hold: { flow: PasskeyFlow } = {
        flow: SIGNING_FLOWS.find((known) => known === flow) ?? "other",
      }
      signingFlows.push(hold)
      return () => {
        const index = signingFlows.indexOf(hold)
        if (index >= 0) signingFlows.splice(index, 1)
      }
    },
    activeSigningFlow: () => signingFlows.at(-1)?.flow ?? "other",
  }
}
