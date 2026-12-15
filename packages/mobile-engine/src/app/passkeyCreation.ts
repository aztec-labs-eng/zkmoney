import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import {
  parseUserAgent,
  runPasskeyCreation,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"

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
