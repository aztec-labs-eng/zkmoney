import {
  buildRetrySignDeps,
  closeRegistration,
  type OnboardingKeys,
  type PendingRegistrationRecord,
  type Session,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { getClaimStatus } from "@obsidion/wallet-features/flows/onboarding/tagClaim"
import { rememberReissuedClaim } from "@obsidion/wallet-features/flows/registration/receivedClaims"
import { runDetectionTick } from "@obsidion/wallet-features/flows/registration/registrationDetection"
import { askRules } from "../registration/askRules"
import { buildWebDetectionDeps } from "../registration/webRegistration"

/**
 * A forced detection tick over `rec`, which re-signs its claim where it must. `ticketRefused`: the
 * renewed terms are not ones its payment link can pay.
 */
export async function forceRegistrationTick(
  session: Session,
  rec: PendingRegistrationRecord,
  /** Read when the tick signs: none leaves the claim as it is. */
  signer: () => { keys: OnboardingKeys; wallet: ObsidionWallet } | null,
): Promise<{ ticketRefused: boolean }> {
  let ticketRefused = false
  const detection = await buildWebDetectionDeps(session.page.config, session, {
    getSignDeps: async () => {
      const held = signer()
      if (!held) return null
      const signDeps = await buildRetrySignDeps(
        session.signup.grantToken(rec.tag),
        held.keys,
        session.page,
        held.wallet.networkId,
        session.sipaDeposits,
        session.accountRecord,
      )
      // The terms follow a re-issued claim; a ticket's refusal is kept for the caller to report.
      const { accountService } = signDeps
      return {
        ...signDeps,
        accountService: {
          signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
            const claim = await accountService.signDomain(...args)
            if (rememberReissuedClaim(askRules, session.registrations, rec, claim).ticketRefused)
              ticketRefused = true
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
  return { ticketRefused }
}

/**
 * Re-signs a lapsed quote. A name that is now someone else's closes the record instead, and
 * `taken` says so.
 */
export async function renewRegistrationQuote(
  session: Session,
  rec: PendingRegistrationRecord,
  signer: { keys: OnboardingKeys; wallet: ObsidionWallet },
): Promise<{ taken: boolean }> {
  if ((await getClaimStatus(session.page, rec.tag)) === "claimed") {
    await closeRegistration(session, rec, { type: "closed", outcome: "taken" })
    return { taken: true }
  }
  await session.registrations.apply(rec.sipaAddress, { type: "broadcastReset" })
  await forceRegistrationTick(session, rec, () => signer)
  return { taken: false }
}
