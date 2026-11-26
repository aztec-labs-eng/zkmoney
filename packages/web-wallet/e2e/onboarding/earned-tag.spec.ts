import { expect, test, worldAccountDb } from "../support/test"
import pg from "pg"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { fundSipaAddress, signedRegistrationFloor } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"
import { shownTag } from "../support/wallet"

// The sandbox account-service database, on the same defaults as its pool.
function accountServiceDb(): pg.Client {
  return process.env.DATABASE_URL
    ? new pg.Client({ connectionString: process.env.DATABASE_URL })
    : new pg.Client({
        host: process.env.PGHOST ?? "localhost",
        port: Number(process.env.PGPORT ?? 5432),
        database: process.env.PGDATABASE ?? "account_service",
        user: process.env.PGUSER ?? "postgres",
        password: process.env.PGPASSWORD ?? "postgres",
      })
}

/**
 * The ask is a prompt, never a gate: the chain takes any deposit at or above the signed floor. One
 * run funds the whole ask, the other the least the chain accepts, and both must register.
 */
const FUNDING = [
  { caseId: "pwask", name: "the asked total", pick: (_floor: bigint, ask: bigint) => ask },
  { caseId: "pwfloor", name: "the signed floor", pick: (floor: bigint) => floor },
] as const

// An earned tag signs the reduced schedule: the tag price is waived and the signed fee is the
// relayer's sweep fee, the least `RegistrationController._checkPayment` accepts. The test records an
// entitlement for the credential subject the moment the wallet asks the claim server to sign, off the
// subject the sign request names (in test mode the gate takes the declared keyId as the subject). `onboard` proves the sweep still registered the
// name.
for (const funding of FUNDING) {
  test(`onboarding: an earned tag signs the reduced schedule and sweeps at ${funding.name}`, async ({
    context,
    page,
  }) => {
    test.setTimeout(FLOW_TIMEOUT)
    const handle = suiteHandle(funding.caseId)
    await addVirtualAuthenticator(context, page)
    forwardBrowserProblems(page)

    let subject: string | undefined
    await page.route("**/domain/sign", async (route) => {
      const { keyId } = route.request().postDataJSON() as { keyId: string }
      const entitle = `INSERT INTO entitlements (subject, camp) VALUES ($1, 'invites') ON CONFLICT (subject) DO NOTHING`
      const worldDb = worldAccountDb()
      if (worldDb) {
        await worldDb.query(entitle, [keyId.toLowerCase()])
      } else {
        const db = accountServiceDb()
        await db.connect()
        try {
          await db.query(entitle, [keyId.toLowerCase()])
        } finally {
          await db.end()
        }
      }
      subject = keyId
      // fallback, not continue: a world's account-service is answered by the context's route, not the network.
      await route.fallback()
    })

    await onboard(page, handle, FLOW_TIMEOUT, {
      fund: async (depositAddress) => {
        const terms = await storedRegistrationTerms(page)
        expect(terms.feeWaived).toBe(true)
        // The tag price is gone, the relayer's cut is not: a fee of 0 could never sweep.
        expect(BigInt(terms.fee)).toBeGreaterThan(0n)
        // The signed schedule's own floor stays strictly under the earned deposit, which is the
        // headroom a swapped stablecoin spends on the way in.
        const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag
        const floor = signedRegistrationFloor(terms)
        expect(floor).toBeLessThan(ask)
        await fundSipaAddress(depositAddress, funding.pick(floor, ask))
      },
    })
    expect(subject).toBeDefined()
    await expect(shownTag(page, handle)).toBeVisible()
  })
}
