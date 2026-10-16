import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, continuePastPhoneSteps, FLOW_TIMEOUT } from "../support/browser"
import { isIdentitySettled, pendingRegistrationRecord } from "../support/onboarding"
import { fundSipaAddress } from "../support/l1"
import { CHAIN_POLL, mineBlocks } from "../support/chain"

test("Home replaces activation with the funded account after confirmation", async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  await page.goto("/")
  await page.getByTestId("create-wallet").click()
  const frame = page.getByTestId("home-page")
  const before = await frame.boundingBox()
  await page.evaluate(() => {
    const check = () => {
      if (
        document.querySelector(
          "[data-testid='activation-home'], [data-testid='activation-finishing']",
        ) &&
        document.querySelector(".ww-home__account")
      ) {
        document.documentElement.dataset.activationOverlap = "true"
      }
    }
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true })
  })
  await page.getByTestId("activation-keep-tag").click()
  await page.getByTestId("activation-create-passkey").click()
  await continuePastPhoneSteps(page)
  await expect(page.getByTestId("activation-home")).toBeVisible({ timeout: 180_000 })
  await expect(page.locator(".ww-home__account")).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath("home-activation.png"),
    animations: "disabled",
  })
  await page.getByTestId("activation-deposit").click()
  await expect
    .poll(async () => (await pendingRegistrationRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  const record = (await pendingRegistrationRecord(page))!
  await page
    .getByRole("dialog", { name: "Deposit to activate your account", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click()
  await fundSipaAddress(record.sipaAddress, 100n * 10n ** 18n)
  await expect
    .poll(async () => {
      const settled = await isIdentitySettled(page)
      if (!settled) {
        expect(await page.locator(".ww-home__account").count()).toBe(0)
        await mineBlocks(1)
      }
      return settled
    }, CHAIN_POLL)
    .toBe(true)
  await expect(page.getByTestId("activation-home")).toHaveCount(0)
  await expect(page.getByTestId("activation-finishing")).toHaveCount(0)
  await expect(page.getByTestId("wallet-balance")).toHaveText("$99.50", { timeout: 180_000 })
  expect(await page.locator("html").getAttribute("data-activation-overlap")).toBeNull()
  const after = await frame.boundingBox()
  expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(after!.width - before!.width)).toBeLessThanOrEqual(1)
  await expect(page.getByRole("heading", { name: "Help improve zk.money" })).toBeVisible()
  await page.getByRole("button", { name: "No thanks", exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath("home-funded.png"), animations: "disabled" })
  await page.reload()
  await expect(page.getByTestId("wallet-balance")).toHaveText("$99.50", { timeout: 180_000 })
  await expect(page.getByTestId("activation-home")).toHaveCount(0)
})
