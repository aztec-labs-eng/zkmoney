import { WalletError } from "@obsidion/core/errors"
import {
  buildRetrySignDeps,
  claimRecord,
  loadedRegistrations,
  quoteExpired,
  type OnboardingKeys,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import { rememberReissuedClaim } from "../registration/receivedClaims"
import { runDetectionTick } from "../registration/registrationDetection"
import type { SignupFront, SignupSession } from "./signupFlow"

/**
 * Re-signs a lapsed quote in a forced detection tick. The tick reads the Registry first: a name
 * this account now holds needs no quote, and a name someone else holds closes the record, which
 * `taken` says. Any other outcome that leaves the quote lapsed throws, so Activate can try again.
 */
export async function renewRegistrationQuote(
  session: SignupSession,
  front: Pick<SignupFront, "askRules" | "detectionDeps">,
  rec: PendingRegistrationRecord,
  { keys, wallet }: { keys: OnboardingKeys; wallet: ObsidionWallet },
): Promise<{ taken: boolean }> {
  await session.registrations.apply(rec.sipaAddress, { type: "broadcastReset" })
  const saves: Promise<unknown>[] = []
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
            saves.push(
              rememberReissuedClaim(front.askRules, session.registrations, rec, claim).saved,
            )
            return claim
          },
        },
      }
    },
  })
  const { outcome } = await runDetectionTick(detection, {
    force: true,
    expectedRecord: { account: rec.account, nameHash: rec.nameHash },
  })
  if (outcome === "taken") return { taken: true }
  if (outcome === "confirmed") return { taken: false }
  await Promise.all(saves)
  const terms = claimRecord(loadedRegistrations(session.registrations), rec.account, rec.tag)?.terms
  if (!terms || quoteExpired(terms, session.page.now()))
    throw new WalletError("registration.quoteUnrenewed", outcome)
  return { taken: false }
}
