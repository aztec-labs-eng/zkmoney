import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { Page } from "@playwright/test"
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
import { continueToAddress } from "../support/wallet"

const SKIPPED = ["choose-tag-field", "invite-tag-field", "claim-tag-modal", "registration-sheet"]

const PASSKEY_MAP = "obsidion.obsidion_web_passkey_identity_map"

async function whereEachLives(page: Page): Promise<Record<string, object>> {
  const map = JSON.parse((await readWalletKey(page, PASSKEY_MAP)) ?? "{}") as {
    entries?: Record<
      string,
      { prfAaguid?: string; securityKey?: boolean; backupEligible?: boolean }
    >
  }
  return Object.fromEntries(
    Object.entries(map.entries ?? {}).map(([id, e]) => [
      id,
      {
        prfAaguid: e.prfAaguid,
        securityKey: e.securityKey === true,
        backupEligible: e.backupEligible,
      },
    ]),
  )
}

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

    const rootId = (await readWalletKey(page, "webwallet.credentialId"))!
    const rootRaw = Buffer.from(rootId, "base64url").toString("base64")
    const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
      authenticatorId: authenticator.authenticatorId,
    })
    expect(credentials, "the sign-up saved a backup beside its passkey").toHaveLength(2)
    const dropped = credentials.find(
      (c) => (c.credentialId === rootRaw) === (passkey === "backup"),
    )!

    const signedUp = await whereEachLives(page)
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

    const coinStep = page
      .getByRole("dialog")
      .filter({ has: page.getByTestId("deposit-coin-continue") })
    await afterOnePrompt(page, coinStep, 180_000)
    expect(new URL(page.url()).pathname).toBe("/")
    await continueToAddress(page, coinStep)
    const address = page.getByTestId("deposit-address")
    await expect(address).toBeVisible({ timeout: 60_000 })
    expect((await address.getAttribute("title"))!.toLowerCase()).toBe(
      record.sipaAddress.toLowerCase(),
    )
    expect([...shown], "the sign-in showed a step of a new sign-up").toEqual([])

    const laptop = { prfAaguid: undefined, securityKey: true, backupEligible: false }
    expect(Object.values(signedUp), "the sign-up browser's passkeys").toEqual([laptop, laptop])
    expect(await whereEachLives(page), "the sign-up passkey and its backup").toEqual(signedUp)
  })
}
