import { WalletError } from "@obsidion/core/errors"
import type { Session } from "@obsidion/front-core"
import { discardPasskey } from "@obsidion/passkey-web"
import type { SignupFront } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { statusForAttempt } from "../platform/auth/passkeyAttemptScope"
import { walletInAppUpFront } from "../platform/auth/inAppUpFront"
import { signInDeps } from "./signInDeps"
import { admissionRules, askRules } from "./askRules"
import { grantPastUser } from "@obsidion/wallet-features/flows/registration/pastUserClaim"
import { buildPageDetectionDeps } from "@obsidion/wallet-features/flows/registration/registrationFront"
import { backupPasskeySignupEnabled } from "../config/features"
import { signupBackup } from "./signupBackup"

/** What this build hands a signup on `page` that no platform member answers. */
export const signupFront = (page: Session["page"]): SignupFront => ({
  askRules,
  admissionRules,
  signIn: signInDeps,
  detectionDeps: (session, extras) => buildPageDetectionDeps(page, session, extras),
  // A taken tag is refused before the proof burns.
  grantPastUser: async (verified, tag) => {
    try {
      return await grantPastUser(page, verified, tag)
    } catch (err) {
      if (err instanceof WalletError && err.code === "pastUser.nameTaken")
        throw new WalletError("name.registered", undefined, { data: { handle: tag } })
      throw err
    }
  },
  pastUserUsed: (error) => error instanceof WalletError && error.code === "pastUser.alreadyUsed",
  inAppHold: () => walletInAppUpFront(page.device.get(), page.config.rpId) !== undefined,
  attemptStatus: statusForAttempt,
  ...(backupPasskeySignupEnabled && { signupBackup }),
  discardPasskey: (credentialId) => discardPasskey(page.config.rpId, credentialId),
})
