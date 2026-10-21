import { expect, test } from "@playwright/test"
import { FLOW_TIMEOUT } from "../support/browser"
import { mineBlocks } from "../support/chain"
import { walletBalance } from "../support/wallet"
import {
  ADD,
  CENT,
  CHAIN_SYNC,
  DELIVERY,
  PAY,
  dollarFigures,
  expectBell,
  expectNoBellFailure,
  expectPotAmount,
  expectSavingsOn,
  feeShown,
  logBellPanel,
  member,
  onboardBoth,
  openPots,
  pick,
  potFigure,
  savingLine,
  step,
} from "./support"

/**
 * Two members, two browsers, everything a group shares between them: the invite, a saving pot
 * started in the group, a contribution, a proposal paying B, its approval and the payment it runs,
 * and the bell on the member who did not act.
 *
 * Every hand-off rides XMTP (the profile's `xmtpEnv`) or a chain read on a slow poll, so the waits
 * are long and each step logs what both pages show and hold. Any step fails as soon as either page
 * shows the "Unexpected error" sheet.
 *
 * Needs a build with `VITE_ENABLE_SPLIT_LINKS=true`; `e2eBuildEnv` does not set it, and a stack
 * with Sky deployed, so new pots can save.
 */

test.describe("pots: two members stay in step", () => {
  test.describe.configure({ timeout: 6 * FLOW_TIMEOUT })

  test("a saving pot started in a group reaches the other member, with its money and a payment", async ({
    browser,
    baseURL,
  }) => {
    const a = await member(browser, baseURL, "pa")
    const b = await member(browser, baseURL, "pb")
    const both = [a, b]
    const group = `Trip ${a.tag.slice(-4)}`
    const potName = "Flights"
    await onboardBoth(a, b)

    let setupUrl = ""
    await step("A creates a group with B", both, async () => {
      await openPots(a)
      await a.page.getByRole("button", { name: "New group", exact: true }).click()
      await a.page.getByLabel("Name").fill(group)
      await a.page.getByRole("button", { name: "+ Add", exact: true }).click()
      await pick(a.page, "Search @tag to add", b.tag)
      await a.page.getByRole("button", { name: "Create and invite" }).click()
      await expect(a.page.getByText(/of 2 have joined/)).toBeVisible({ timeout: 120_000 })
      setupUrl = a.page.url()
    })

    await step("B sees the group invite and its bell", both, async () => {
      await openPots(b)
      const invite = b.page.getByText(`${group} · Invited`, { exact: true })
      await expect(invite).toBeVisible({ timeout: DELIVERY })
      await expectBell(b, /Group invite|invited you to/)
      await invite.click()
      await b.page.getByRole("button", { name: "Join with zk.money" }).click()
    })

    await step("A sees B join and the group opens", both, async () => {
      await expectBell(a, /Member joined|joined/)
      await a.page.goto(setupUrl)
      // Setup hands over to the group home once the last member has joined.
      await expect(a.page.getByText("Start a pot")).toBeVisible({ timeout: DELIVERY })
    })

    await step("B holds the group", both, async () => {
      await openPots(b)
      await b.page.getByText(group, { exact: true }).first().click({ timeout: DELIVERY })
      await expect(b.page.getByText("Start a pot")).toBeVisible({ timeout: DELIVERY })
    })

    await step("A starts a saving pot in the group", both, async () => {
      await a.page.getByText("Start a pot").click()
      await a.page.getByLabel("What it's for").fill(potName)
      await a.page.getByLabel("Goal").fill("100")
      await expectSavingsOn(a.page)
      const start = a.page.getByRole("button", { name: "Start the pot" })
      await expect(start).toBeEnabled({ timeout: DELIVERY })
      await start.click()
      await expect(a.page).toHaveURL(/\/pots\/pot#/, { timeout: CHAIN_SYNC })
      await expect(potFigure(a.page)).toBeVisible({ timeout: CHAIN_SYNC })
      await expect(savingLine(a.page), "the pot saves").toBeVisible({ timeout: CHAIN_SYNC })
    })
    const potUrl = a.page.url()

    await step("B sees the pot on the group home and its bell", both, async () => {
      // The group home is still open on B; the pot card replaces "Start a pot".
      await expect(b.page.getByText(`${potName} pot`).first()).toBeVisible({ timeout: DELIVERY })
      await expectBell(b, new RegExp(potName))
    })

    await step("B opens the pot screen and both see it open", both, async () => {
      await b.page.getByText(`${potName} pot`).first().click()
      await expect(potFigure(b.page)).toBeVisible({ timeout: CHAIN_SYNC })
      await expect(savingLine(b.page), "the pot saves").toBeVisible({ timeout: CHAIN_SYNC })
      for (const m of both) {
        await expect(m.page.getByText("Opens on its own when everyone has joined.")).toBeHidden({
          timeout: CHAIN_SYNC,
        })
      }
    })

    let held = 0
    await step("A adds money", both, async () => {
      await a.page.goto(potUrl)
      await a.page.getByRole("button", { name: "Add to the pot", exact: true }).click()
      await a.page.getByLabel("Amount", { exact: true }).fill(String(ADD))
      const fee = await feeShown(a.page.locator(".ww-pot-hint", { hasText: "Fee about" }))
      console.log(`[${a.label}] adding $${ADD}, fee about $${fee}`)
      const add = a.page.getByRole("button", { name: `Add $${ADD}` })
      await expect(add).toBeEnabled({ timeout: 60_000 })
      await add.click()
      // Fees can move while the add waits its turn; the composer then shows the new fee to tap again.
      const rose = a.page.locator(".ww-pot-hint", { hasText: "Fees went up" })
      const home = a.page.getByRole("button", { name: "Add to the pot", exact: true })
      for (let tap = 0; tap < 3; tap++) {
        await expect(rose.or(home).first()).toBeVisible({ timeout: CHAIN_SYNC })
        if (!(await rose.isVisible())) break
        console.log(`[${a.label}] ${await rose.innerText()}`)
        await add.click()
        await expect(rose)
          .toBeHidden({ timeout: 10_000 })
          .catch(() => undefined)
      }
      held = await expectPotAmount(a, ADD - 2 * fee, ADD)
    })

    await step("B sees the amount and its bell", both, async () => {
      await expectPotAmount(b, held, held + CENT)
      await expectBell(b, /Funds added|added \$/, CHAIN_SYNC)
    })

    let payFee = 0
    await step("A proposes paying B", both, async () => {
      await a.page.getByRole("button", { name: "Propose", exact: true }).click()
      await a.page.getByText(/^Pay someone/).click()
      await a.page
        .getByRole("button", { name: new RegExp(b.tag) })
        .first()
        .click()
      await a.page.getByLabel("Amount", { exact: true }).fill(String(PAY))
      await a.page.getByLabel("What for").fill("e2e booking")
      payFee = await feeShown(
        a.page.locator(".ww-pot-row").filter({ has: a.page.getByText("Fee", { exact: true }) }),
      )
      console.log(`[${a.label}] proposing $${PAY} to ${b.tag}, fee $${payFee}`)
      const propose = a.page.getByRole("button", { name: "Propose and approve" })
      // Held until A's own scan has seen the add the burn comes out of.
      await expect(propose).toBeEnabled({ timeout: CHAIN_SYNC })
      await propose.click()
      await expect(a.page.getByText("Waiting for approval")).toBeVisible({ timeout: CHAIN_SYNC })
    })

    let bBefore = 0
    await step("B sees the proposal with Approve and its bell", both, async () => {
      await expectBell(b, /Payment proposed|proposed a payment/)
      await b.page.goto("/")
      await expect(b.page.getByTestId("wallet-balance")).toBeVisible({ timeout: 60_000 })
      bBefore = await walletBalance(b.page)
      await b.page.goto(potUrl)
      const row = b.page.getByText("Waiting for approval")
      await expect(row).toBeVisible({ timeout: DELIVERY })
      await b.page
        .getByText(new RegExp(`Pay .*\\$${PAY}`))
        .first()
        .click()
      await expect(b.page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled({
        timeout: 60_000,
      })
    })

    // A pot that saves pays the amount asked and takes the fee on top. Approval quotes it afresh.
    const after = { min: held - PAY - Math.max(2 * payFee, 0.5), max: held - PAY }
    await step("B approves and the payment runs", both, async () => {
      await b.page.getByRole("button", { name: "Approve", exact: true }).click()
      await expect(b.page.getByText("Waiting for approval")).toBeHidden({ timeout: CHAIN_SYNC })
      held = await expectPotAmount(b, after.min, after.max)
    })

    await step("B gets the payment and its bell", both, async () => {
      await expectBell(b, new RegExp(`Payment received.*paid you \\$${PAY}`), CHAIN_SYNC)
      await expectNoBellFailure(b)
      await b.page.goto("/")
      await expect
        .configure({ soft: true })
        .poll(
          async () => {
            await mineBlocks(1).catch(() => undefined)
            if ((await b.page.getByTestId("wallet-balance").count()) === 0) return Number.NaN
            return walletBalance(b.page).then(
              (v) => v - bBefore,
              () => Number.NaN,
            )
          },
          { timeout: CHAIN_SYNC, intervals: [5_000], message: `${b.label} balance rise` },
        )
        .toBeCloseTo(PAY, 1)
    })

    await step("A sees the result and the bell", both, async () => {
      await a.page.goto(potUrl)
      await expectPotAmount(a, held, held + CENT)
      await expect(a.page.getByText("Waiting for approval")).toBeHidden({ timeout: CHAIN_SYNC })
      await expectNoBellFailure(a)
      await logBellPanel(a)
    })

    await step("both group rows show the pot's amount", both, async () => {
      for (const m of both) {
        await openPots(m)
        const row = m.page.locator(".ww-links__row, .ww-pot-strip").filter({ hasText: group })
        await expect
          .poll(
            async () => {
              const text = await row
                .first()
                .innerText({ timeout: 5_000 })
                .catch(() => "")
              return dollarFigures(text).some((v) => Math.abs(v - held) <= 0.05 + CENT)
                ? "shown"
                : text.replace(/\s+/g, " ")
            },
            { timeout: CHAIN_SYNC, intervals: [5_000], message: `${m.label} group row` },
          )
          .toBe("shown")
      }
    })
  })
})
