import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  continueSignIn,
  signInPrompt,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
} from "../support/browser"
import { fundRegistrationDeposit } from "../support/l1"
import {
  expectRegistrationSheet,
  FIRST_LOAD_MS,
  hasSettledIdentity,
  openActivationDeposit,
  passReadyCard,
  pendingRegistrationRecord as pendingRecord,
} from "../support/onboarding"
import { homeScreen, shownTag } from "../support/wallet"

test("registration checkpoints: a fault at every phase boundary still converges", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("cp")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await page.addInitScript(() => {
    window.__zkmWalletSeed = {
      ...window.__zkmWalletSeed,
      "obsidion.obsidion_config:analyticsConsent": "false",
    }
  })

  await page.route("**/domain/sign", (route) => route.abort("connectionrefused"))

  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await page.getByRole("button", { name: /^Deposit/ }).click()
  await continuePastPhoneSteps(page)
  await passReadyCard(page)
  await expect(page.getByText("You're almost in")).toBeVisible({ timeout: 180_000 })
  expect(await pendingRecord(page)).toBeNull()

  await page.unroute("**/domain/sign")
  const claimRetry = page.getByRole("button", { name: "Claim @tag" })
  const deposit = page.getByTestId("activation-deposit")
  await expect(async () => {
    if (await claimRetry.isVisible()) await claimRetry.click()
    await expect(deposit).toBeVisible({ timeout: 30_000 })
  }).toPass({ timeout: 180_000 })
  await openActivationDeposit(page)
  await expect
    .poll(async () => (await pendingRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  const cp1 = (await pendingRecord(page))!
  expect(cp1.tag).toBe(handle)
  expect(cp1.phase).toBe("awaiting_deposit")
  expect(cp1.fundedAt).toBeUndefined()
  expect(cp1.sipaAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)

  await page.evaluate(() => window.__zkmWalletStorage?.flush())
  await page.goto("/")
  const reloaded = await pendingRecord(page)
  expect(reloaded?.sipaAddress).toBe(cp1.sipaAddress)
  expect(reloaded?.broadcast).toBe(true)

  await fundRegistrationDeposit(cp1.sipaAddress)
  await expect
    .poll(async () => {
      const rec = await pendingRecord(page)
      if (rec?.phase !== "confirmed") await mineBlocks(1)
      return rec?.phase === "funded" || rec?.fundedAt !== undefined || rec?.sweptAt !== undefined
        ? "custody"
        : rec?.phase
    }, CHAIN_POLL)
    .toMatch(/custody|confirmed/)
  await expect
    .poll(async () => {
      const phase = (await pendingRecord(page))?.phase
      if (phase !== "confirmed") await mineBlocks(1)
      return phase
    }, CHAIN_POLL)
    .toBe("confirmed")

  const home = homeScreen(page)
  const accountFound = page.getByTestId("confirm-tag").getByRole("textbox", { name: "Your tag" })
  const prompt = signInPrompt(page)
  await expect(home.or(accountFound).or(prompt).first()).toBeVisible({ timeout: 180_000 })
  if (await prompt.first().isVisible()) await continueSignIn(page)
  await expect(home.or(accountFound).first()).toBeVisible({ timeout: 180_000 })
  if (await accountFound.isVisible()) {
    await accountFound.fill(handle)
    await page.getByRole("button", { name: "Login" }).click()
  }
  await expect(homeScreen(page)).toBeVisible({ timeout: 180_000 })
  expect(await hasSettledIdentity(page, 300_000)).toBe(true)
  await expect(shownTag(page, handle)).toBeVisible()
})
