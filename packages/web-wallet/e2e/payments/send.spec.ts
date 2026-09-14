import { expect, test, type Page } from "@playwright/test"
import {
  addVirtualAuthenticator,
  afterApprovingAgain,
  assertionCount,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo, pollBalance, walletBalance } from "../support/wallet"

/**
 * Paying a person by @tag — the wallet's reason to exist, and the one rail no other spec touches.
 *
 * The sender knows nothing but the tag. It is resolved against the L1 Registry to an L2 address,
 * saved as a contact, and paid over the ClaimFPC-sponsored private rail. So the recipient has to be
 * a real registered account: a second wallet, in its own browser context, with its own passkey and
 * its own PXE, onboarded first so its registration has settled before the sender types the tag.
 *
 * NOT asserted yet: that the money shows up in the recipient's wallet. Discovery runs off the
 * sender's XMTP hint, which registers the sender and pushes the note in, and neither test wallet
 * has an inbox — the sender logs `no-xmtp-address`. The note is on-chain and theirs, but a PXE
 * only scans senders it was told about, so it stays unseen; reopening the wallet does not change
 * that. Chain-native receive (the TransferEventScanner stack, #1350) drops the hint, and with it
 * the reason this is missing. Turn it on then: keep the recipient's context open, take a baseline
 * after their registration credit lands, and poll for `baseline + SEND_AMOUNT`. Anything looser
 * passes on that credit alone and proves nothing.
 *
 * The coda wipes the sender's browser and signs back in through /enter. The account has
 * transacted, so it says which of the passkey signature's two candidate keys it enabled, and the
 * sign-in costs exactly one assertion; the recovered signer then sends again.
 */
const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12

/** Pay `tag` by @tag from the top-bar search: resolve, add as a contact, send `amount`. */
async function sendToTag(page: Page, tag: string, amount: number) {
  // The row is a live Registry resolution the first time ("Not a contact" — picking it saves the
  // contact) and a saved contact after that: a wiped browser re-adopts past recipients from its own
  // Transfer events on rescan. Either row opens their chat.
  await page.getByPlaceholder("Search @tag").fill(tag)
  await page
    .getByRole("region", { name: "Contact search results" })
    .getByText(`@${tag}`, { exact: true })
    .click({ timeout: 60_000 })
  await expect(page.getByText(`@${tag}`).first()).toBeVisible({ timeout: 30_000 })

  // Send: amount → confirm. The screen hands off at the passkey ceremony, so the proof and the
  // mine happen with no UI attached and the assertions that follow are on state, not on a spinner.
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click()
  await page.getByLabel("Amount", { exact: true }).fill(String(amount))
  await page.getByLabel("Add note (optional)").fill("e2e dinner")
  await page.getByRole("button", { name: "Send money" }).click()
  const confirm = page.getByRole("button", { name: "Confirm & send" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
}

test("send: a tag resolved from the registry is paid over the sponsored rail", async ({
  browser,
  baseURL,
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)

  const recipientContext = await browser.newContext({ baseURL })
  const recipientPage = await recipientContext.newPage()
  await addVirtualAuthenticator(recipientContext, recipientPage)
  forwardBrowserProblems(recipientPage, "recipient")
  const recipientTag = `rx${Date.now().toString(36)}`
  await onboard(recipientPage, recipientTag, FLOW_TIMEOUT)
  // The tag is registered on-chain now; the wallet behind it has nothing left to do here.
  await recipientContext.close()

  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  const senderTag = `sd${Date.now().toString(36)}`
  await onboard(page, senderTag, FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  const senderBefore = await walletBalance(page)

  await sendToTag(page, recipientTag, SEND_AMOUNT)

  // The money left the account — the whole amount, and only once.
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(senderBefore - SEND_AMOUNT)
  await pollBalance(page).toBeGreaterThan(senderBefore - SEND_AMOUNT - 1)

  // ...and the feed carries one outgoing row, for that person and that amount.
  await navigateTo(page, "Activity")
  const rows = page.getByRole("main").getByRole("button", { name: "Open transaction details" })
  await expect(rows.filter({ hasText: recipientTag })).toContainText(`-$${SEND_AMOUNT}.00`, {
    timeout: 60_000,
  })

  // Sign back in on a wiped browser: two assertions settle the key, then the recovered signer
  // sends again.
  await wipeBrowserData(context, page)
  await page.goto("/")
  await expect(page.getByTestId("unlock-access")).toBeVisible({ timeout: 180_000 })
  const signedBefore = await assertionCount(authenticator)
  await page.goto("/enter")
  await continuePastPhoneSteps(page, 180_000)
  const accountFound = page.getByRole("textbox", { name: "Your tag" })
  await afterApprovingAgain(page, accountFound, 180_000)
  expect((await assertionCount(authenticator)) - signedBefore).toBe(2)
  await accountFound.fill(senderTag)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: 180_000 })
  // The wiped PXE finds the notes again after the balance first reads as known; wait for them.
  await pollBalance(page).toBeGreaterThan(senderBefore - SEND_AMOUNT - 1)
  const recoveredBefore = await walletBalance(page)

  await sendToTag(page, recipientTag, SEND_AMOUNT)
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(recoveredBefore - SEND_AMOUNT)
})
