import { expect, test, worldAccountDb } from "../support/test"
import pg from "pg"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { fundSipaAddress, signedRegistrationFloor } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"
import { shownTag } from "../support/wallet"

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

const FUNDING = [
  { caseId: "pwask", name: "the asked total", pick: (_floor: bigint, ask: bigint) => ask },
  { caseId: "pwfloor", name: "the signed floor", pick: (floor: bigint) => floor },
] as const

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
      await route.fallback()
    })

    await onboard(page, handle, FLOW_TIMEOUT, {
      fund: async (depositAddress) => {
        const terms = await storedRegistrationTerms(page)
        expect(terms.feeWaived).toBe(true)
        expect(BigInt(terms.fee)).toBeGreaterThan(0n)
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
