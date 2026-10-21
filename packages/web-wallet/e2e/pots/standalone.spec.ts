import { expect, test } from "@playwright/test"
import { FLOW_TIMEOUT, walletEntries } from "../support/browser"
import {
  CHAIN_SYNC,
  DELIVERY,
  expectBell,
  member,
  onboardBoth,
  openPots,
  pick,
  potFigure,
  savingLine,
  savingsOff,
  step,
} from "./support"

/**
 * A standalone DAI pot between two members. B has published its pot key, so A seats B from it and
 * starts the pot with no invite; the pot reaches B over XMTP and opens once B's wallet joins it.
 *
 * Needs a build with `VITE_ENABLE_SPLIT_LINKS=true` and an account-service serving `/domain/pot-key`.
 */

test.describe("pots: a standalone pot", () => {
  test.describe.configure({ timeout: 6 * FLOW_TIMEOUT })

  test("a standalone DAI pot seats a member from their published key and reaches them", async ({
    browser,
    baseURL,
  }) => {
    const a = await member(browser, baseURL, "sa")
    const b = await member(browser, baseURL, "sb")
    const both = [a, b]
    const potName = `Gift ${a.tag.slice(-4)}`
    await onboardBoth(a, b)

    await step("B has published its pot key", both, async () => {
      await expect
        .poll(
          async () =>
            Object.keys(await walletEntries(b.page)).some((k) => k.endsWith("potKey.published")),
          { timeout: DELIVERY, intervals: [2_000], message: "B's pot key published" },
        )
        .toBe(true)
    })

    await step("A starts a DAI pot with B, with no invite", both, async () => {
      await openPots(a)
      await a.page.getByRole("button", { name: "New pot", exact: true }).click()
      await a.page.getByLabel("What it's for").fill(potName)
      await a.page.getByText("Who can add", { exact: true }).click()
      await pick(a.page, "Search @tag to invite", b.tag)
      // The key lookup relabels the button; settle it before the form's rows move under a click.
      const create = a.page.getByRole("button", { name: "Create pot", exact: true })
      await expect(create, "B's published key seats B").toBeEnabled({ timeout: DELIVERY })
      await savingsOff(a.page)
      await create.click()
      const go = a.page.getByRole("button", { name: "Go to the pot" })
      await expect(go).toBeVisible({ timeout: CHAIN_SYNC })
      await go.click()
      await expect(potFigure(a.page)).toBeVisible({ timeout: CHAIN_SYNC })
    })

    await step("B sees the pot and its bell", both, async () => {
      await openPots(b)
      await expect(b.page.getByText(potName, { exact: true }).first()).toBeVisible({
        timeout: DELIVERY,
      })
      await expectBell(b, /Pot ready|created/)
      await b.page.getByText(potName, { exact: true }).first().click()
      await expect(potFigure(b.page)).toBeVisible({ timeout: CHAIN_SYNC })
    })

    await step("both see the pot open", both, async () => {
      for (const m of both) {
        await expect(m.page.getByText("Opens on its own when everyone has joined.")).toBeHidden({
          timeout: CHAIN_SYNC,
        })
        await expect(m.page.getByRole("button", { name: "Add to the pot" })).toBeEnabled({
          timeout: CHAIN_SYNC,
        })
        await expect(savingLine(m.page), "a DAI pot does not save").toBeHidden()
      }
    })
  })
})
