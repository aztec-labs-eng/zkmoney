import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import { mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  homeScreen,
  navigateTo,
  pollBalance,
  walletBalance,
} from "../support/wallet"

const home = homeScreen

const PRESS_TIMEOUT = 10_000

async function addBackup(page: Page): Promise<void> {
  await navigateTo(page, "Settings")
  await page.getByRole("button", { name: /^Passkeys/ }).click()
  const sheet = page.getByRole("dialog", { name: "Passkeys" })
  await sheet.getByTestId("backup-start").click()
  const protectedTitle = page.getByRole("heading", { name: "Your account is protected" })
  const steps = [
    sheet.getByRole("button", { name: "Choose a place" }),
    sheet.getByRole("button", { name: "Continue", exact: true }),
    sheet.getByTestId("backup-add"),
    sheet.getByRole("button", { name: /^Approve adding / }),
    sheet.getByRole("button", { name: /^Approve and pay / }),
    sheet.getByRole("button", { name: "Finish with passkey" }),
    sheet.getByRole("button", { name: "Check again" }),
  ]
  const enabled = sheet.getByRole("button", { disabled: false })
  const deadline = Date.now() + FLOW_TIMEOUT
  while (!(await protectedTitle.isVisible())) {
    if (Date.now() > deadline) throw new Error("the backup add did not finish")
    const error = page.getByTestId("backup-error")
    if (await error.isVisible()) throw new Error(`backup add failed: ${await error.innerText()}`)
    for (const step of steps) {
      const button = step.and(enabled).first()
      if (!(await button.isVisible())) continue
      await button.click({ timeout: PRESS_TIMEOUT }).catch(async (error: unknown) => {
        if (await button.isVisible()) throw error
      })
      break
    }
    await mineBlocks(1)
    await page.waitForTimeout(2_000)
  }
  await sheet.getByRole("button", { name: "Done", exact: true }).click()
  await expect(sheet.getByText("Backup passkey", { exact: true })).toBeVisible()
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toBeHidden()
}

test("a backup passkey alone opens its wallet on a wiped browser, funds and all", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 3)
  const handle = suiteHandle("bkr")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sign-up device")
  await onboard(page, handle, FLOW_TIMEOUT)
  await depositIntoWallet(page, 50n)
  const rootId = (await readWalletKey(page, "webwallet.credentialId"))!

  await addBackup(page)
  const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: authenticator.authenticatorId,
  })
  const rootRaw = Buffer.from(rootId, "base64url").toString("base64")
  const backup = credentials.find((c) => c.credentialId !== rootRaw)
  expect(backup, "the add saved a backup on the authenticator").toBeDefined()
  await navigateTo(page, "Home")
  await expect(page.getByText("Crediting", { exact: true }).filter({ visible: true })).toHaveCount(
    0,
    { timeout: 300_000 },
  )
  await pollBalance(page).toBeGreaterThan(0)
  const funds = await walletBalance(page)
  await mineBlocks(2)

  await wipeBrowserData(context, page)
  await authenticator.cdp.send("WebAuthn.removeCredential", {
    authenticatorId: authenticator.authenticatorId,
    credentialId: rootRaw,
  })
  forwardBrowserProblems(page, "new device")
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, home(page), 180_000)

  const recovered = JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    handle: string
  }
  expect(recovered.handle).toBe(handle)
  expect(Buffer.from((await readWalletKey(page, "webwallet.credentialId"))!, "base64url")).toEqual(
    Buffer.from(backup!.credentialId, "base64"),
  )
  await pollBalance(page).toBe(funds)
})
