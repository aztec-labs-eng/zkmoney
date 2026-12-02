import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
  recordShown,
  wipeBrowserData,
} from "../support/browser"
import { addBackupAtSignUp, signUpToBroadcast } from "../support/onboarding"

/**
 * A sign-up with a backup passkey stops once its broadcast has landed, unfunded. On a browser that
 * never held it, a sign-in with either passkey alone reads the account record that broadcast wrote,
 * which names the tag, the fee and the salt, and picks the registration up on the sign-up's own
 * pending step at the address the broadcast published: no tag to choose, no invite to unlock, no
 * second claim.
 */

/** The tag field, the invite field and the claim modal: the sign-up the restore must skip. */
const SKIPPED = ["choose-tag-field", "invite-tag-field", "claim-tag-modal"]

for (const passkey of ["backup", "sign-up"] as const) {
  test(`a sign-in with the ${passkey} passkey on a wiped browser resumes the unfunded registration`, async ({
    context,
    page,
  }) => {
    test.setTimeout(FLOW_TIMEOUT)
    const handle = suiteHandle(passkey === "backup" ? "rrb" : "rrs")
    const authenticator = await addVirtualAuthenticator(context, page)
    forwardBrowserProblems(page, "sign-up device")
    const record = await signUpToBroadcast(page, handle, { afterPasskey: addBackupAtSignUp })

    const rootRaw = Buffer.from(
      (await readWalletKey(page, "webwallet.credentialId"))!,
      "base64url",
    ).toString("base64")
    const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
      authenticatorId: authenticator.authenticatorId,
    })
    expect(credentials, "the sign-up saved a backup beside its passkey").toHaveLength(2)
    const dropped = credentials.find(
      (c) => (c.credentialId === rootRaw) === (passkey === "backup"),
    )!

    // A new device: nothing local, and the authenticator holds the one passkey under test.
    await wipeBrowserData(context, page)
    await authenticator.cdp.send("WebAuthn.removeCredential", {
      authenticatorId: authenticator.authenticatorId,
      credentialId: dropped.credentialId,
    })
    const shown = await recordShown(page, SKIPPED)
    forwardBrowserProblems(page, "new device")
    await page.goto("/")
    await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
    await page.goto("/enter")
    await continueSignIn(page, 180_000)

    const address = page.getByTestId("registration-address")
    await afterOnePrompt(page, address, 180_000)
    await expect(page).toHaveURL(/\/claim$/)
    await expect(page.getByText(`@${handle}`, { exact: true })).toBeVisible()
    expect((await address.getAttribute("title"))!.toLowerCase()).toBe(
      record.sipaAddress.toLowerCase(),
    )
    expect([...shown], "the sign-in showed a step of a new sign-up").toEqual([])
  })
}
