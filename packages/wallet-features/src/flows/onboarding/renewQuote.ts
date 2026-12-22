import { WalletError } from "@obsidion/core/errors"
import {
  claimRecord,
  loadedRegistrations,
  quoteExpired,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"
import { rememberReissuedClaim } from "../registration/receivedClaims"
import { runDetectionTick } from "../registration/registrationDetection"
import type { SignupFront, SignupSession } from "./signupFlow"

export async function renewRegistrationQuote(
  session: SignupSession,
  front: Pick<SignupFront, "askRules" | "detectionDeps">,
  rec: PendingRegistrationRecord,
  signDeps: NonNullable<OxideResumeDeps["getSignDeps"]>,
): Promise<{ taken: boolean }> {
  await session.registrations.apply(rec.sipaAddress, { type: "broadcastReset" })
  const saves: Promise<unknown>[] = []
  const detection = await front.detectionDeps(session, {
    getSignDeps: async (record) => {
      const built = await signDeps(record)
      if (!built) return null
      const { accountService } = built
      return {
        ...built,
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
