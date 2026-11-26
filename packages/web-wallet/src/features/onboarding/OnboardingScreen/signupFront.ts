import type { Session } from "@obsidion/front-core"
import { BackupPasskeyRefusedError, discardPasskey } from "@obsidion/passkey-web"
import type {
  SignupFront,
  SignupSession,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { backupPasskeySignupEnabled } from "../../../config/features"
import { statusForAttempt } from "../../../platform/auth/passkeyAttemptScope"
import { walletInAppUpFront } from "../../identity/inAppUpFront"
import { signInDeps } from "../../identity/signInDeps"
import { admissionRules, askRules } from "../../registration/askRules"
import { labelSessionPasskey } from "../../registration/chooseOwnName"
import { grantPastUser, PastUserAlreadyUsedError } from "../../registration/pastUserClaim"
import { buildWebDetectionDeps } from "../../registration/webRegistration"
import { activeNamespace } from "../../../session/session"
import {
  addSignupBackup,
  madePasskeyOf,
  makeSignupBackup,
  saveSignupBackup,
  signupOffersBackup,
  signupPasskeyOf,
  type MadeBackup,
} from "../signupBackup"

/** A signup runs in the page's whole session; the backup's steps read past the signup's view of it. */
const whole = (session: SignupSession) => session as unknown as Session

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
  discardPasskey: (credentialId) => discardPasskey(page.config.rpId, credentialId),
  signedOut: () => page.switchTo(activeNamespace(page.device)),
  labelPasskey: (session, tag) => labelSessionPasskey(whole(session), tag),
  askDeposit: (open) => page.depositSheet.set(open),
  backup: backupPasskeySignupEnabled
    ? {
        offered: (session) => signupOffersBackup(whole(session)),
        passkeyOf: (session) => signupPasskeyOf(whole(session)),
        add: ({ session, ...input }) => addSignupBackup({ ...input, session: whole(session) }),
        sameManager: (error) =>
          error instanceof BackupPasskeyRefusedError && error.kind === "same-manager",
        madePasskeyOf: (session, made) => madePasskeyOf(whole(session).auth, made),
        make: ({ session, ...input }) => makeSignupBackup({ ...input, session: whole(session) }),
        // Only `make` above creates what `save` is handed.
        save: ({ session, made, ...input }) =>
          saveSignupBackup({ ...input, session: whole(session), made: made as MadeBackup }),
      }
    : undefined,
})
