import {
  buildRetrySignDeps,
  closeRegistration,
  type OnboardingKeys,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import { rememberReissuedClaim } from "../registration/receivedClaims"
import { runDetectionTick } from "../registration/registrationDetection"
import type { SignupFront, SignupSession } from "./signupFlow"
import { getClaimStatus } from "./tagClaim"

/**
 * Re-signs a lapsed quote. A name that is now someone else's closes the record instead, and
 * `taken` says so.
 */
export async function renewRegistrationQuote(
  session: SignupSession,
  front: Pick<SignupFront, "askRules" | "detectionDeps">,
  rec: PendingRegistrationRecord,
  { keys, wallet }: { keys: OnboardingKeys; wallet: ObsidionWallet },
): Promise<{ taken: boolean }> {
  if ((await getClaimStatus(session.page, rec.tag)) === "claimed") {
    await closeRegistration(session, rec, { type: "closed", outcome: "taken" })
    return { taken: true }
  }
  await session.registrations.apply(rec.sipaAddress, { type: "broadcastReset" })
  const detection = await front.detectionDeps(session, {
    getSignDeps: async () => {
      const signDeps = await buildRetrySignDeps(
        session.signup.grantToken(rec.tag),
        keys,
        session.page,
        wallet.networkId,
        session.sipaDeposits,
        session.accountRecord,
      )
      // The terms follow a re-issued claim.
      const { accountService } = signDeps
      return {
        ...signDeps,
        accountService: {
          signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
            const claim = await accountService.signDomain(...args)
            rememberReissuedClaim(front.askRules, session.registrations, rec, claim)
            return claim
          },
        },
      }
    },
  })
  await runDetectionTick(detection, {
    force: true,
    expectedRecord: { account: rec.account, nameHash: rec.nameHash },
  })
  return { taken: false }
}
