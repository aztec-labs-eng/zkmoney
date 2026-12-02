import {
  type PasskeyClassification,
  type PasskeyEnvironment,
  type PasskeyFlow,
  type PasskeyTelemetry,
  type PasskeyTelemetryOptions,
  createPasskeyTelemetry,
  providerSlugFor,
} from "@obsidion/passkey-web"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { sinceLoad } from "../platform/wallClock"

const PASSKEY_MISMATCH: PasskeyClassification = { outcome: "refused", reason: "passkey_mismatch" }
const SESSION_LOST: PasskeyClassification = { outcome: "failed", reason: "session_lost" }

/** The wallet's own passkey failures, by their codes. */
const CODED = {
  "passkey.gateCancelled": { outcome: "cancelled", reason: "in_app_cancel" },
  "passkey.unasked": PASSKEY_MISMATCH,
  "passkey.hintedKeyMismatch": PASSKEY_MISMATCH,
  "passkey.signerKeyMismatch": { outcome: "failed", reason: "signer_mismatch" },
  "account.noPasskeySession": SESSION_LOST,
  "account.sessionChanged": SESSION_LOST,
} satisfies Partial<Record<ErrorCode, PasskeyClassification>>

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
      now: sinceLoad,
      extraNames: {
        PasskeyMismatchError: PASSKEY_MISMATCH,
        StoredAddressMismatchError: PASSKEY_MISMATCH,
        PasskeyEnvelopeError: { outcome: "failed", reason: "backup_envelope" },
      },
      extraPredicates: Object.entries(CODED).map(([code, classification]) => ({
        test: (error) => error instanceof WalletError && error.code === code,
        classification,
      })),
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
