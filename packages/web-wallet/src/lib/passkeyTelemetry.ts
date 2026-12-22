import {
  type CeremonyClock,
  type PasskeyClassification,
  type PasskeyEnvironment,
  type PasskeyErrorPredicate,
  type PasskeyTelemetry,
  type PasskeyTelemetryOptions,
  createPasskeyTelemetry,
  providerSlugFor,
  readPasskeyCapabilities,
} from "@obsidion/passkey-web"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import type { PasskeyFlow } from "@obsidion/core/passkeyTelemetry"
import { sinceLoad, wallNow } from "../platform/wallClock"

const PASSKEY_MISMATCH: PasskeyClassification = { outcome: "refused", reason: "passkey_mismatch" }
const SESSION_LOST: PasskeyClassification = { outcome: "failed", reason: "session_lost" }

const CODED = {
  "passkey.gateCancelled": { outcome: "cancelled", reason: "in_app_cancel" },
  "passkey.unasked": PASSKEY_MISMATCH,
  "passkey.claimMismatch": PASSKEY_MISMATCH,
  "passkey.hintedKeyMismatch": PASSKEY_MISMATCH,
  "passkey.signerKeyMismatch": { outcome: "failed", reason: "signer_mismatch" },
  "passkey.storedAddressMismatch": PASSKEY_MISMATCH,
  "passkey.envelopeUnopened": { outcome: "failed", reason: "backup_envelope" },
  "account.noPasskeySession": SESSION_LOST,
  "account.sessionChanged": SESSION_LOST,
} satisfies Partial<Record<ErrorCode, PasskeyClassification>>

const BACKUP_PROVIDER_REFUSED: PasskeyErrorPredicate = {
  test: (error) =>
    error instanceof WalletError &&
    error.code === "passkey.backupRefused" &&
    error.data?.kind === "provider",
  classification: { outcome: "refused", reason: "provider_not_supported" },
}

const SIGNING_FLOWS: readonly PasskeyFlow[] = [
  "send",
  "paylink-create",
  "paylink-claim-l1",
  "withdraw",
  "onboarding",
  "backup",
]

export interface WalletPasskeys {
  readonly tracker: PasskeyTelemetry
  bindEnvironment(read: () => PasskeyEnvironment | null): void
  bindClock(clock: CeremonyClock): void
  holdSigningFlow(flow: string): () => void
  activeSigningFlow(): PasskeyFlow
}

export function createWalletPasskeys(send: PasskeyTelemetryOptions["send"]): WalletPasskeys {
  let lastEnvironment = (): PasskeyEnvironment | null => null
  let pageClock: CeremonyClock | undefined
  const signingFlows: { flow: PasskeyFlow }[] = []
  return {
    tracker: createPasskeyTelemetry({
      send,
      now: sinceLoad,
      extraPredicates: [
        ...Object.entries(CODED).map(([code, classification]) => ({
          test: (error: unknown) => error instanceof WalletError && error.code === code,
          classification,
        })),
        BACKUP_PROVIDER_REFUSED,
      ],
      fallbackProvider: () => providerSlugFor(lastEnvironment()?.aaguid),
      wallClock: () => (pageClock ? pageClock.now() : wallNow()),
      capabilities: () =>
        pageClock
          ? readPasskeyCapabilities(pageClock.wait)
          : Promise.reject(
              new WalletError("passkey.capabilitiesUnread", "before the Page's clock"),
            ),
    }),
    bindEnvironment(read) {
      lastEnvironment = read
    },
    bindClock(clock) {
      pageClock = clock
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
