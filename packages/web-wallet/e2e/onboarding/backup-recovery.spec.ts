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
import { depositIntoWallet, navigateTo, pollBalance, walletBalance } from "../support/wallet"

/**
 * A backup passkey opens its wallet on a browser that has never held it. The account adds a backup
 * through the wallet (the real rotation: the sign-up passkey approves, the fee is paid, the relayer
 * sweeps, and the funds move to the two-key account). Then the origin is wiped and the sign-up
 * passkey leaves the authenticator: the sign-in, with the backup alone, reads the account from the
 * tag its user handle names, opens the envelope from L1 and lands on the funds the rotation moved.
 */

const home = (page: Page) => page.getByText(/^(Balance|Main account)$/i)

/** How long a press waits for a step that left the sheet before it landed. */
const PRESS_TIMEOUT = 10_000

/**
 * Press through the add, each step's own button as it shows, until the sheet says the account is
 * protected. Mines while it waits, since the sweep and the fund move land in mined blocks.
 */
async function addBackup(page: Page): Promise<void> {
  await navigateTo(page, "Settings")
  await page.getByRole("button", { name: /^Passkeys/ }).click()
  const sheet = page.getByRole("dialog", { name: "Passkeys" })
  await sheet.getByTestId("backup-start").click()
  const protectedTitle = page.getByRole("heading", { name: "Your account is protected" })
  // The sheet is a modal: only its own buttons can be pressed while it is open.
  const steps = [
    sheet.getByRole("button", { name: "Choose where to save it" }),
    sheet.getByRole("button", { name: "Continue", exact: true }),
    sheet.getByTestId("backup-add"),
    sheet.getByRole("button", { name: /^Approve adding / }),
    sheet.getByRole("button", { name: /^Approve and pay / }),
    sheet.getByRole("button", { name: "Finish with sign-up passkey" }),
    sheet.getByRole("button", { name: "Check again" }),
  ]
  const enabled = sheet.getByRole("button", { disabled: false })
  const deadline = Date.now() + FLOW_TIMEOUT
  while (!(await protectedTitle.isVisible())) {
    if (Date.now() > deadline) throw new Error("the backup add did not finish")
    const error = page.getByTestId("backup-error")
    if (await error.isVisible()) throw new Error(`backup add failed: ${await error.innerText()}`)
    for (const step of steps) {
      // Shown and enabled in one read: a step can leave between two.
      const button = step.and(enabled).first()
      if (!(await button.isVisible())) continue
      // A delay lifts by itself: when its step leaves before the press, the next pass reads the sheet.
      await button.click({ timeout: PRESS_TIMEOUT }).catch(async (error: unknown) => {
        if (await button.isVisible()) throw error
      })
      break
    }
    await mineBlocks(1)
    await page.waitForTimeout(2_000)
  }
  await sheet.getByRole("button", { name: "Done", exact: true }).click()
  // Done returns to the sheet's key list, which now names the backup.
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
  // The funds the rotation moved to the two-key account, once they settle there.
  await navigateTo(page, "Home")
  await expect(page.getByText("Crediting", { exact: true }).filter({ visible: true })).toHaveCount(
    0,
    { timeout: 300_000 },
  )
  await pollBalance(page).toBeGreaterThan(0)
  const funds = await walletBalance(page)
  await mineBlocks(2)

  // A new device: nothing local, and the backup is the only passkey the authenticator holds.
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
