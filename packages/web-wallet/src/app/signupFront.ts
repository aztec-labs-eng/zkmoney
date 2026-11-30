import { WalletError } from "@obsidion/core/errors"
import type { Session } from "@obsidion/front-core"
import type { SignupFront } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { statusForAttempt } from "../platform/auth/passkeyAttemptScope"
import { walletInAppUpFront } from "../platform/auth/inAppUpFront"
import { signInDeps } from "./signInDeps"
import { admissionRules, askRules } from "./askRules"
import { grantPastUser } from "@obsidion/wallet-features/flows/registration/pastUserClaim"
import { buildPageDetectionDeps } from "@obsidion/wallet-features/flows/registration/registrationFront"

/** What this build hands a signup on `page` that no platform member answers. */
export const signupFront = (page: Session["page"]): SignupFront => ({
  askRules,
  admissionRules,
  signIn: signInDeps,
  detectionDeps: (session, extras) => buildPageDetectionDeps(page, session, extras),
  grantPastUser: (verified, tag) => grantPastUser(page, verified, tag),
  pastUserUsed: (error) => error instanceof WalletError && error.code === "pastUser.alreadyUsed",
  inAppHold: () => walletInAppUpFront(page.device.get(), page.config.rpId) !== undefined,
  attemptStatus: statusForAttempt,
})
