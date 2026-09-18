import { expect, test } from "@playwright/test"
import { REGISTRATION_EARNED_DEPOSIT_TOTAL, REGISTRATION_FEE } from "@obsidion/core/constants"
import { suiteHandle } from "../../../../scripts/e2e/suite-client"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { fundSipaAddress } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"

// SANDBOX_ENTITLEMENTS_TOKEN in packages/backend/scripts/sandboxEnvFiles.ts.
const ENTITLEMENTS_TOKEN = process.env.E2E_ENTITLEMENTS_TOKEN ?? "sandbox-entitlements"

// An earned tag signs the reduced schedule: the tag price is waived and the signed fee is the
// relayer's sweep fee, the least `RegistrationController._checkPayment` accepts. The campaign earns
// it by posting an entitlement for the credential subject; here the test posts it the moment the
// wallet asks the claim server to sign, off the subject the sign request names (in test mode the
// gate takes the declared keyId as the subject). The deposit is exactly the signed reduced total,
// and `onboard` proves the sweep still registered the name.
test("onboarding: an earned tag signs the reduced schedule and its deposit sweeps", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("pwfree")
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
      const fee = BigInt(terms.fee)
      expect(fee).toBeGreaterThan(0n)
      expect(fee).toBeLessThan(REGISTRATION_FEE)
      expect(BigInt(terms.minDeposit) + fee).toBe(REGISTRATION_EARNED_DEPOSIT_TOTAL)
      await expect(page.getByText("Network fee", { exact: true })).toBeVisible()
      await fundSipaAddress(depositAddress, BigInt(terms.minDeposit) + fee)
    },
  })
  expect(subject).toBeDefined()
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
