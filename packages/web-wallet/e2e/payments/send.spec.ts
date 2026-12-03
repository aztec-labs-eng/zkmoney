import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type ConsoleMessage, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  afterApprovingAgain,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  afterOnePrompt,
  forwardBrowserProblems,
  hideL1AccountCode,
  wipeBrowserData,
} from "../support/browser"
import { nodeUrl } from "../support/chain"
import { L1_RPC } from "../support/l1"
import { cachedMasterSecret, hideAccountRecord } from "../support/recoveryEntries"
import { onboard, pendingRegistrationRecord } from "../support/onboarding"
import {
  depositIntoWallet,
  navigateTo,
  pollBalance,
  walletBalance,
  homeScreen,
} from "../support/wallet"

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
 * The coda wipes the sender's browser and signs back in through /enter with the sender's L1 account
 * and its account record hidden, so nothing names the passkey's key and a second assertion recovers
 * it; the recovered signer then sends again. A last wipe hides the L1 account alone: the account
 * record the registration broadcast posted names the key, so one assertion signs in. The one-prompt
 * sign-in from the L1 account is claim.spec's.
 */
const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12

/** Pay `tag` by @tag from the top-bar search: resolve, add as a contact, send `amount`. */
async function sendToTag(page: Page, tag: string, amount: number) {
  // The row is a live Registry resolution the first time ("Not a contact" — picking it saves the
  // contact) and a saved contact after that: a wiped browser re-adopts past recipients from its own
  // Transfer events on rescan. Either row opens their chat.
  await page.getByLabel("Search @tag").fill(tag)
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
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Send", exact: true })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
}

test("send: a tag resolved from the registry is paid over the sponsored rail", async ({
  browser,
  baseURL,
  context,
  page,
  request,
}) => {
  test.setTimeout(FLOW_TIMEOUT)

  const recipientContext = await browser.newContext({ baseURL })
  const recipientPage = await recipientContext.newPage()
  await addVirtualAuthenticator(recipientContext, recipientPage)
  forwardBrowserProblems(recipientPage, "recipient")
  const recipientTag = suiteHandle("rx")
  await onboard(recipientPage, recipientTag, FLOW_TIMEOUT)
  // The tag is registered on-chain now; the wallet behind it has nothing left to do here.
  await recipientContext.close()

  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  const senderTag = suiteHandle("sd")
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
  const rows = page.getByRole("main").getByRole("button", { name: "Open payment details" })
  await expect(rows.filter({ hasText: recipientTag })).toContainText(`-$${SEND_AMOUNT}.00`, {
    timeout: 60_000,
  })

  // Sign back in on a wiped browser with the L1 account and the account record hidden: two
  // assertions settle the key, then the recovered signer sends again.
  const senderAccount = (await pendingRegistrationRecord(page))?.account.toLowerCase()
  expect(senderAccount, "the sender's registration record names its L1 account").toBeTruthy()
  const masterSecret = await cachedMasterSecret(page)
  await wipeBrowserData(context, page)
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  const signedBefore = await assertionCount(authenticator)
  const hidden = await hideL1AccountCode(page, L1_RPC)
  const hiddenRecord = await hideAccountRecord(page, request, nodeUrl(), masterSecret)
  const installedKeyWarnings: string[] = []
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.text().includes("installed passkey key:")) installedKeyWarnings.push(msg.text())
  }
  page.on("console", onConsole)
  const home = homeScreen(page)
  try {
    await page.goto("/enter")
    await continueSignIn(page, 180_000)
    await afterApprovingAgain(page, home, 180_000)
  } finally {
    page.off("console", onConsole)
    hidden.restore()
    hiddenRecord.restore()
  }
  expect(hiddenRecord.emptied, "the sender's account record was not hidden").not.toHaveLength(0)
  // The fallback came from the hidden account, not from a slow or failed read.
  expect(hidden.deployed, "the sender's L1 account code read was not rewritten").toContain(
    senderAccount,
  )
  expect(installedKeyWarnings).toEqual([])
  expect((await assertionCount(authenticator)) - signedBefore).toBe(2)
  // The wiped PXE finds the notes again after the balance first reads as known; wait for them.
  await pollBalance(page).toBeGreaterThan(senderBefore - SEND_AMOUNT - 1)
  const recoveredBefore = await walletBalance(page)

  await sendToTag(page, recipientTag, SEND_AMOUNT)
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(recoveredBefore - SEND_AMOUNT)

  // Again on a wiped browser with only the L1 account hidden: the account record names the key, so
  // one assertion signs in.
  await wipeBrowserData(context, page)
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  const recordedBefore = await assertionCount(authenticator)
  const hiddenAgain = await hideL1AccountCode(page, L1_RPC)
  try {
    await page.goto("/enter")
    await continueSignIn(page, 180_000)
    await afterOnePrompt(page, home, 180_000)
  } finally {
    hiddenAgain.restore()
  }
  expect(hiddenAgain.deployed, "the sender's L1 account code read was not rewritten").toContain(
    senderAccount,
  )
  expect((await assertionCount(authenticator)) - recordedBefore).toBe(1)
})
