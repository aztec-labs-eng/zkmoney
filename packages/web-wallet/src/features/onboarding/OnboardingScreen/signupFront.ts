import type { Session } from "@obsidion/front-core"
import type { SignupFront } from "@obsidion/wallet-features/engine/onboarding/signupFlow"
import { statusForAttempt } from "../../../platform/auth/passkeyAttemptScope"
import { walletInAppUpFront } from "../../identity/inAppUpFront"
import { phoneHandoffReopened } from "../../identity/phoneHandoffTelemetry"
import { signInDeps } from "../../identity/signInDeps"
import { admissionRules, askRules } from "../../registration/askRules"
import { grantPastUser, PastUserAlreadyUsedError } from "../../registration/pastUserClaim"
import { buildWebDetectionDeps } from "../../registration/webRegistration"

/** What this build hands a signup on `page` that no platform member answers. */
export const signupFront = (page: Session["page"]): SignupFront => ({
  askRules,
  admissionRules,
  signIn: signInDeps,
  detectionDeps: (session, extras) => buildWebDetectionDeps(page.config, session, extras),
  grantPastUser: (verified, tag) => grantPastUser(page, verified, tag),
  pastUserUsed: (error) => error instanceof PastUserAlreadyUsedError,
  inAppHold: () => walletInAppUpFront(page.device.get(), page.config.rpId) !== undefined,
  attemptStatus: statusForAttempt,
  sheetReopened: phoneHandoffReopened,
})
