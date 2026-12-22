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

const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12

async function sendToTag(page: Page, tag: string, amount: number) {
  await page.getByLabel("Search @tag").fill(tag)
  await page
    .getByRole("region", { name: "Contact search results" })
    .getByText(`@${tag}`, { exact: true })
    .click({ timeout: 60_000 })
  await expect(page.getByText(`@${tag}`).first()).toBeVisible({ timeout: 30_000 })

  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click()
  await page.getByLabel("Amount", { exact: true }).fill(String(amount))
  await page.getByLabel("Add note (optional)").fill("e2e dinner")
  const send = page.getByRole("dialog").getByRole("button", { name: "Send money" })
  await expect(send).toBeEnabled({ timeout: 120_000 })
  await send.click()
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
  await recipientContext.close()

  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  const senderTag = suiteHandle("sd")
  await onboard(page, senderTag, FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  const senderBefore = await walletBalance(page)

  await sendToTag(page, recipientTag, SEND_AMOUNT)

  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(senderBefore - SEND_AMOUNT)
  await pollBalance(page).toBeGreaterThan(senderBefore - SEND_AMOUNT - 1)

  await navigateTo(page, "Activity")
  const rows = page.getByRole("main").getByRole("button", { name: "Open payment details" })
  await expect(rows.filter({ hasText: recipientTag })).toContainText(`-$${SEND_AMOUNT}.00`, {
    timeout: 60_000,
  })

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
  expect(hidden.deployed, "the sender's L1 account code read was not rewritten").toContain(
    senderAccount,
  )
  expect(installedKeyWarnings).toEqual([])
  expect((await assertionCount(authenticator)) - signedBefore).toBe(2)
  await pollBalance(page).toBeGreaterThan(senderBefore - SEND_AMOUNT - 1)
  const recoveredBefore = await walletBalance(page)

  await sendToTag(page, recipientTag, SEND_AMOUNT)
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThanOrEqual(recoveredBefore - SEND_AMOUNT)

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
