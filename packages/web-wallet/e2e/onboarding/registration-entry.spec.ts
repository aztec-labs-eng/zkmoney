import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  recordShown,
} from "../support/browser"
import { signUpToBroadcast } from "../support/onboarding"
import { continueToAddress, navigateTo } from "../support/wallet"

const SKIPPED = ["choose-tag-field", "invite-tag-field", "claim-tag-modal", "registration-sheet"]

const ENTRIES: [string, string, (page: Page) => Promise<void>][] = [
  ["Home's Deposit", "ren", (page) => navigateTo(page, "Deposit")],
  ["the home card", "reh", (page) => page.getByTestId("activation-deposit").click()],
  ["/deposit by URL", "rdu", (page) => page.goto("/deposit").then(() => undefined)],
]

for (const [entry, caseId, enter] of ENTRIES) {
  test(`${entry} opens Home's deposit sheet for the unfunded registration`, async ({
    context,
    page,
  }) => {
    test.setTimeout(FLOW_TIMEOUT)
    await addVirtualAuthenticator(context, page)
    forwardBrowserProblems(page, "sign-up device")
    const record = await signUpToBroadcast(page, suiteHandle(caseId))

    const sheet = page.getByRole("dialog")
    if ((await sheet.count()) > 0) {
      await sheet.getByRole("button", { name: "Close" }).first().click()
      await expect(sheet).toHaveCount(0)
    }
    const shown = await recordShown(page, SKIPPED)
    await enter(page)

    const coinStep = page
      .getByRole("dialog")
      .filter({ has: page.getByTestId("deposit-coin-continue") })
    await expect(coinStep).toBeVisible({ timeout: 60_000 })
    expect(new URL(page.url()).pathname).toBe("/")
    await continueToAddress(page, coinStep)
    const address = page.getByTestId("deposit-address")
    await expect(address).toBeVisible({ timeout: 60_000 })
    expect((await address.getAttribute("title"))!.toLowerCase()).toBe(
      record.sipaAddress.toLowerCase(),
    )
    expect([...shown], `${entry} showed a step of a new sign-up`).toEqual([])
  })
}
