import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import {
  parseUserAgent,
  runBackupPasskeyCreation,
  runPasskeyCreation,
  type BackupPasskeyCreation,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import type { BackupPlace } from "../protocol"

/**
 * A new passkey for `name`, under the web wallet's rules on a phone: passkey-web's
 * `runPasskeyCreation` checks the route, the provider and the backup flag, and reads the PRF again
 * when the creation gave none (internal-docs/mobile/README.md, "Creating a passkey").
 */
export function createPasskey(
  ceremony: PasskeyCeremony,
  { rpId, name, userAgent }: { rpId: string; name: string; userAgent: string },
): Promise<PasskeyCreation> {
  return runPasskeyCreation(ceremony, {
    posture: "phone",
    rpId,
    rpName: PASSKEY_RP_NAME,
    userName: name,
    userAgent: parseUserAgent({ userAgent }),
    // The app asks with its own challenge.
    challengeForChained: () => crypto.getRandomValues(new Uint8Array(32)),
    // iOS reports which kind of authenticator answered, so a refusal may name its provider.
    attachmentLabelTrusted: true,
  })
}

/**
 * A backup passkey for `name`, under the web wallet's backup rules on a phone: passkey-web's
 * `runBackupPasskeyCreation` admits its manager, refuses the sign-up passkey's, and reads its PRF
 * again when the creation gave none. A pick of a security key asks for one.
 */
export function createBackupPasskey(
  ceremony: PasskeyCeremony,
  {
    rpId,
    name,
    userAgent,
    signUpAaguid,
    where,
  }: { rpId: string; name: string; userAgent: string; signUpAaguid?: string; where: BackupPlace },
): Promise<BackupPasskeyCreation> {
  return runBackupPasskeyCreation(ceremony, {
    posture: "phone",
    rpId,
    rpName: PASSKEY_RP_NAME,
    userName: name,
    userAgent: parseUserAgent({ userAgent }),
    ...(where === "securityKey" && { choice: "key" as const }),
    ...(signUpAaguid && { signUpAaguid }),
    challengeForChained: () => crypto.getRandomValues(new Uint8Array(32)),
  })
}

/** The passkey a sign-up created, held in the page until the account that follows takes it. */
export interface HeldPasskey {
  hold(creation: PasskeyCreation): void
  /** The creation, once: a second account cannot open with it. */
  take(): PasskeyCreation | undefined
}

export function heldPasskey(): HeldPasskey {
  let held: PasskeyCreation | undefined
  return {
    hold(creation) {
      held = creation
    },
    take() {
      const creation = held
      held = undefined
      return creation
    },
  }
}
