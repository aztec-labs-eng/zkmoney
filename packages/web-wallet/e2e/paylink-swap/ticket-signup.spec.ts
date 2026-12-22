import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_POLL, mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
  openCreatedPaylink,
  bellEntries,
  readAccountRecords,
  FLOW_TIMEOUT,
} from "../support/browser"
import {
  isIdentitySettled,
  onboard,
  passReadyCard,
  pendingRegistrationRecord,
  storedRegistrationTerms,
} from "../support/onboarding"
import { fundWalletBalance } from "../support/l1"
import { walletBalance, homeScreen, openCreatePaymentLink } from "../support/wallet"

type StoredBurn = { recipient: string; phase: string; l2TxHash?: string; error?: string }

test("golden ticket: the visitor enters on the passkey and the wallet claims and registers in the background", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  const creatorAddress = await onboard(page, suiteHandle("gtc"), FLOW_TIMEOUT)
  await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill("20")
  await page.getByLabel("Add note (optional)").fill("golden ticket")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review", exact: true }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await openCreatedPaylink(page)
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toContain("/link#")
  await mineBlocks(2)
  await warpChainBy(605)

  const handle = suiteHandle("gtv")
  const visitorContext = await browser.newContext()
  try {
    const visitor = await visitorContext.newPage()
    await addVirtualAuthenticator(visitorContext, visitor)
    forwardBrowserProblems(visitor, "visitor")
    await visitor.goto(link)
    await expect(visitor.getByText("golden ticket")).toBeVisible({ timeout: 120_000 })
    await expect(visitor.getByText("$20", { exact: true })).toBeVisible({ timeout: 120_000 })
    const receive = visitor.getByRole("button", { name: /Receive to zk.money/ })
    await expect(receive).toBeEnabled({ timeout: 60_000 })
    await expect(receive).toContainText("Private")
    await receive.click()
    await visitor.getByLabel("Your tag").fill(handle)
    const kept = visitor.getByTestId("paylink-signup-balance-after")
    await expect(kept).toBeVisible({ timeout: 60_000 })
    await expect(kept).not.toContainText("Checking", { timeout: 60_000 })
    const keptAmount = parseFloat((await kept.textContent()) ?? "")
    expect(keptAmount).toBeGreaterThan(15)
    expect(keptAmount).toBeLessThan(20)
    await expect(visitor.getByTestId("paylink-signup-tag-price")).toHaveText("Free with ticket")
    await visitor.getByRole("button", { name: new RegExp(`^Claim @${handle} and `) }).click()
    await expect(visitor.getByTestId("phone-steps")).toBeVisible({ timeout: 60_000 })
    await expect(visitor.getByRole("heading", { name: "Get instant access" })).toHaveCount(0)
    await expect(visitor.getByRole("button", { name: "Create account", exact: true })).toHaveCount(
      0,
    )
    await continuePastPhoneSteps(visitor)
    await passReadyCard(visitor)

    await expect(homeScreen(visitor)).toBeVisible({
      timeout: 300_000,
    })
    expect(await visitor.getByRole("button", { name: "Claim", exact: true }).count()).toBe(0)

    const terms = (await storedRegistrationTerms(visitor)) as {
      feeWaived: boolean
      paylinkFunded?: boolean
      paylinkId?: string
    }
    expect(terms).toMatchObject({ feeWaived: true, paylinkFunded: true })
    expect(terms.paylinkId).toBeTruthy()
    await expect(
      visitor.getByRole("heading", { name: /^(Activate account|Get instant access)$/ }),
    ).toHaveCount(0)

    const record = await pendingRegistrationRecord(visitor)
    expect(record?.sipaAddress).toMatch(/^0x/)
    const sipa = record!.sipaAddress.toLowerCase()
    const burn = async () => {
      const records = await readAccountRecords<StoredBurn>(visitor, "withdrawals")
      return records.find((r) => r.recipient.toLowerCase() === sipa) ?? null
    }
    await expect
      .poll(
        async () => {
          const b = await burn()
          if (b?.phase === "failed") throw new Error(b.error ?? "the funding burn failed")
          return b?.l2TxHash
        },
        { timeout: 420_000, intervals: [5_000] },
      )
      .toMatch(/^0x/)
    expect(await visitor.getByRole("button", { name: "Claim", exact: true }).count()).toBe(0)
    await visitor.evaluate(() => {
      history.pushState(null, "", "/wallet")
      dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(
      visitor.locator(".zkm-feed-row").filter({ hasText: "Registration" }),
    ).toContainText(/-\$\d/, { timeout: 120_000 })

    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await pendingRegistrationRecord(visitor))?.phase
        },
        { timeout: 600_000, intervals: [10_000] },
      )
      .toBe("confirmed")
    await expect
      .poll(async () => {
        await mineBlocks(1)
        return isIdentitySettled(visitor)
      }, CHAIN_POLL)
      .toBe(true)
    const titles = (await bellEntries(visitor)).map((entry) => entry.title)
    expect(titles).toContain(`@${handle} is registered`)
    expect(titles.filter((t) => /withdraw/i.test(t))).toEqual([])
    await expect(visitor.getByTestId("secure-name-notice")).toHaveCount(0)
    await visitor.waitForTimeout(5_000)
    await expect(visitor.getByRole("dialog", { name: "Claim your payment" })).toHaveCount(0)
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return walletBalance(visitor)
        },
        { timeout: 300_000, intervals: [10_000] },
      )
      .toBeGreaterThan(15)
  } finally {
    await visitorContext.close()
  }
})
