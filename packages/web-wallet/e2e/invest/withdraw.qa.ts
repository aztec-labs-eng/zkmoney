import type { Page } from "@playwright/test"
import { formatUnits } from "viem"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  bellEntries,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountRecords,
  wipeBrowserData,
} from "../support/browser"
import { CHAIN_READ_POLL, mineBlocks, pacedMiner } from "../support/chain"
import { exportedActivity, l1Balance, sendWeth, wethBridge } from "../support/invest"
import { onboard } from "../support/onboarding"
import { depositAddressDialog, homeScreen, navigateTo } from "../support/wallet"

/**
 * Manual QA of an Invest withdrawal on the sandbox. An account that holds only ETH burns part of
 * it, and the release unwraps it and pays ether to an address nothing else in the suite touches.
 * The relayer's tip and the 0.00007 ETH protocol fee come out of the burn: the fee jar's WETH and
 * the recipient's ether are the two figures local state cannot fake.
 */
const RECIPIENT = "0x0000000000000000000000000000000000e7e7e7"
/** 0.5 WETH, and what the 0.0001 sweep fee leaves of it. */
const SENT = 5n * 10n ** 17n
const CREDITED = "0.4999 ETH"
const WITHDRAWN = 10n ** 17n
const PROTOCOL_FEE = 7n * 10n ** 13n
/** An amount of ETH beside its worth in dollars. */
const PRICED = /^[\d.<]+ ETH \(<?\$[\d,]+\.\d\d\)$/

interface StoredWithdrawal {
  phase: string
  relayerTip?: string
  withdrawalFee?: string
}

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: test.info().outputPath(name), fullPage, animations: "disabled" })

test("Invest withdraws ETH to an Ethereum address, less the tip and the protocol fee", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 2)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  const { token: weth, feeJar } = await wethBridge()

  await onboard(page, suiteHandle("iw"), FLOW_TIMEOUT)
  await navigateTo(page, "Invest")
  const invest = page.getByTestId("invest")
  await expect(invest.getByTestId("invest-units")).toHaveText("0 ETH", { timeout: 120_000 })
  // Nothing to withdraw yet.
  await expect(invest.getByRole("button", { name: "Withdraw", exact: true })).toHaveCount(0)

  await invest.getByRole("button", { name: "Deposit", exact: true }).click()
  const address = depositAddressDialog(page).getByTestId("deposit-address")
  await expect(address).toBeVisible({ timeout: 180_000 })
  sendWeth(weth, (await address.getAttribute("title"))!, SENT)
  await expect(invest.getByTestId("invest-units")).toHaveText(CREDITED, { timeout: 600_000 })
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click()
  await expect(page.getByRole("dialog")).toBeHidden()

  // What Accounts counts while the account holds the ETH.
  await navigateTo(page, "Accounts")
  const portfolio = page.getByTestId("portfolio")
  await expect(portfolio.getByTestId("invest-balance")).not.toHaveText("$0.00", { timeout: 60_000 })
  const totalBefore = await portfolio.getByTestId("portfolio-total").innerText()
  const dollarsBefore = await portfolio.getByTestId("wallet-balance").innerText()
  await navigateTo(page, "Invest")

  const etherBefore = l1Balance(RECIPIENT)
  const jarBefore = l1Balance(feeJar, weth)

  await invest.getByRole("button", { name: "Withdraw", exact: true }).click()
  const sheet = page.getByRole("dialog", { name: "Withdraw ETH", exact: true })
  await sheet.getByTestId("invest-withdraw-address").fill(RECIPIENT)
  const amount = sheet.getByTestId("invest-withdraw-amount").getByRole("textbox")
  // More than the account holds is refused before any quote.
  await amount.fill("1")
  await expect(sheet.getByTestId("invest-withdraw-problem")).toContainText(CREDITED)
  await expect(sheet.getByRole("button", { name: "Review", exact: true })).toBeDisabled()
  await amount.fill("0.1")
  const fact = (label: string) =>
    sheet.locator(".zkm-fact-box__row").filter({ hasText: label }).locator(".zkm-fact-box__value")
  await expect(fact("Fee")).toHaveText(PRICED, { timeout: 60_000 })
  await expect(sheet.locator(".zkm-fact-box__note")).toHaveText(
    /^Includes a 0\.00007 ETH \(\$\d+\.\d\d\) protocol fee\.$/,
  )
  await expect(fact("You receive")).toHaveText(PRICED)
  await shot(page, "invest-withdraw-form.png")
  await sheet.getByRole("button", { name: "Review", exact: true }).click()
  // The form slides out as the review slides in, and both show a fee until it has.
  await expect(sheet.locator(".zkm-fact-box__row").filter({ hasText: "Fee" })).toHaveCount(1)
  for (const label of ["Amount", "Fee", "You receive"]) await expect(fact(label)).toHaveText(PRICED)
  await shot(page, "invest-withdraw-review.png")
  await sheet.getByRole("button", { name: "Withdraw ETH", exact: true }).click()
  await expect(sheet).toBeHidden({ timeout: 600_000 })
  await expect(invest.getByTestId("invest-units")).toHaveText("0.3999 ETH", { timeout: 600_000 })
  await shot(page, "invest-after-withdraw.png", true)

  // The relayer releases the burn once its block is proven: the recipient's ether rises by what
  // the record's tip and fee leave, and the fee jar's WETH by the protocol fee.
  const mine = pacedMiner()
  const withdrawals = () => readAccountRecords<StoredWithdrawal>(page, "withdrawals")
  await expect
    .poll(
      async () => {
        await mine()
        return (await withdrawals())[0]?.phase
      },
      { ...CHAIN_READ_POLL, timeout: 900_000 },
    )
    .toBe("done")
  const [record] = await withdrawals()
  expect(record!.withdrawalFee).toBe(PROTOCOL_FEE.toString())
  const received = WITHDRAWN - PROTOCOL_FEE - BigInt(record!.relayerTip!)
  expect(l1Balance(RECIPIENT) - etherBefore).toBe(received)
  expect(l1Balance(feeJar, weth) - jarBefore).toBe(PROTOCOL_FEE)
  // The bell names what left in ETH, never in dollars.
  await expect
    .poll(async () => (await bellEntries(page)).map((e) => `${e.title} ${e.description}`), {
      timeout: 60_000,
    })
    .toContainEqual(expect.stringMatching(/^[^$]* ETH sent to Ethereum[^$]*$/))

  await navigateTo(page, "Activity")
  // The withdrawal counts in ETH on its row and in its detail, never as dollars.
  const row = page
    .getByRole("main")
    .getByRole("button", { name: "Open withdrawal details" })
    .first()
  await expect(row).toContainText("-0.1 ETH", { timeout: 60_000 })
  await shot(page, "activity-withdrawal.png", true)
  await row.click()
  const detail = page.getByRole("dialog", { name: "Withdrawal details", exact: true })
  await expect(detail.getByTestId("withdrawal-detail-sent")).toHaveText("0.1 ETH")
  await expect(detail.getByTestId("withdrawal-detail-fee")).toHaveText(/^-[\d.<]+ ETH$/)
  await expect(detail.getByTestId("withdrawal-detail-received")).toHaveText(/^0\.09\d* ETH$/)
  await shot(page, "activity-withdrawal-detail.png")
  await detail.getByRole("button", { name: "Close", exact: true }).click()
  await expect(detail).toBeHidden()
  // The export counts what the recipient received in ETH, and the tip and fee as its fee.
  expect(await exportedActivity(page)).toContainEqual(
    expect.objectContaining({
      "Sent Amount": formatUnits(received, 18),
      "Sent Currency": "ETH",
      "Fee Amount": formatUnits(WITHDRAWN - received, 18),
      "Fee Currency": "ETH",
    }),
  )
  // Saved as a contact, the recipient's chat counts the withdrawal in ETH.
  await navigateTo(page, "Contacts")
  await page.getByRole("button", { name: "Add contact", exact: true }).first().click()
  const add = page.getByRole("dialog")
  await add.getByRole("button", { name: /External wallet/ }).click()
  await add.getByLabel("Paste the address").fill(RECIPIENT)
  await add.getByLabel("Name", { exact: true }).fill("Recipient")
  await add.getByTestId("add-contact-save").click()
  await add.getByTestId("add-contact-open").getByRole("button").first().click()
  const chat = page.getByTestId("contact-page")
  await expect(chat).toContainText("0.1 ETH", { timeout: 60_000 })
  await expect(chat).not.toContainText("$0.1")
  await shot(page, "contact-withdrawal.png", true)

  // The withdrawal lowers Total value and spends no dollars: its fees came out of the ETH.
  await navigateTo(page, "Accounts")
  await expect(portfolio.getByTestId("portfolio-total")).not.toHaveText(totalBefore, {
    timeout: 60_000,
  })
  await expect(portfolio.getByTestId("wallet-balance")).toHaveText(dollarsBefore)
  await shot(page, "portfolio-after-withdraw.png", true)

  // A new device: the same passkey, nothing local. It rebuilds the withdrawal from the burn's memo
  // and route, with its tip and its fee, and counts it in ETH.
  await mineBlocks(2)
  await wipeBrowserData(context, page)
  forwardBrowserProblems(page, "new device")
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)
  await expect
    .poll(
      async () => {
        await mine()
        const [rebuilt] = await withdrawals()
        return rebuilt?.phase === "done" ? rebuilt : undefined
      },
      { ...CHAIN_READ_POLL, timeout: 900_000 },
    )
    .toMatchObject({ relayerTip: record!.relayerTip, withdrawalFee: PROTOCOL_FEE.toString() })
  await navigateTo(page, "Activity")
  await expect(row).toContainText("-0.1 ETH", { timeout: 60_000 })
  await shot(page, "activity-new-device.png", true)
})
