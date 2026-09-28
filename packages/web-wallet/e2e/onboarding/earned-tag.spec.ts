import { expect, test } from "@playwright/test"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { fundSipaAddress, signedRegistrationFloor } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"

// SANDBOX_ENTITLEMENTS_TOKEN in packages/tooling/sandbox-env/scripts/sandboxEnvFiles.ts.
const ENTITLEMENTS_TOKEN = process.env.E2E_ENTITLEMENTS_TOKEN ?? "sandbox-entitlements"

/**
 * The ask is a prompt, never a gate: the chain takes any deposit at or above the signed floor. One
 * run funds the whole ask, the other the least the chain accepts, and both must register.
 */
const FUNDING = [
  { caseId: "pwask", name: "the asked total", pick: (_floor: bigint, ask: bigint) => ask },
  { caseId: "pwfloor", name: "the signed floor", pick: (floor: bigint) => floor },
] as const

// An earned tag signs the reduced schedule: the tag price is waived and the signed fee is the
// relayer's sweep fee, the least `RegistrationController._checkPayment` accepts. The campaign earns
// it by posting an entitlement for the credential subject; here the test posts it the moment the
// wallet asks the claim server to sign, off the subject the sign request names (in test mode the
// gate takes the declared keyId as the subject). `onboard` proves the sweep still registered the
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
      // Same base the wallet reached the claim server on (its proxy): Node's own fetch refuses the
      // sandbox's port 5060 outright as a WHATWG "bad port".
      const res = await page.request.post(
        route
          .request()
          .url()
          .replace(/\/domain\/sign$/, "/domain/entitlements"),
        {
          headers: { authorization: `Bearer ${ENTITLEMENTS_TOKEN}` },
          data: { subject: keyId, camp: "invites" },
        },
      )
      expect(res.ok(), `entitlement grant answered ${res.status()}`).toBe(true)
      subject = keyId
      await route.continue()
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
        const floor = await signedRegistrationFloor(terms)
        expect(floor).toBeLessThan(ask)
        await expect(page.getByText("Network funding", { exact: true })).toBeVisible()
        await fundSipaAddress(depositAddress, funding.pick(floor, ask))
      },
    })
    expect(subject).toBeDefined()
    await expect(page.getByText(`@${handle}`).first()).toBeVisible()
  })
}
