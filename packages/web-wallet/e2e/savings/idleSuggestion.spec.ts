import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountStorage,
  readWalletKey,
  unlockIfLocked,
  writeWalletKey,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * The opt-in to keep idle funds in Savings prices a real move in and back out before it turns on.
 * Once Main has stayed above the buffer for 7 days, Home suggests the move, and the user confirms
 * it in the move sheet. The 7 days pass by moving the watch's start back, not the clock.
 */
const DEPOSIT_TOKENS = 40n
const WATCH_KEY = "@obsidion/savings/idle-watch"
const MOVES_KEY = "@obsidion/savings/moves"
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_REQUOTES = 3

interface Watch {
  aboveSince?: number
  lowest?: string
}

test("savings: Home suggests moving idle Main funds once the user opts in", async ({
  context,
  page,
}) => {
  test.setTimeout(1_800_000)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("si"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)

  await navigateTo(page, "Savings")
  await page.getByRole("button", { name: /Keep idle funds in Savings/ }).click()
  const sheet = page.getByRole("dialog", { name: "Idle funds" })
  await sheet.getByRole("textbox", { name: "Keep in Main Account" }).fill("10")
  await expect(sheet).toContainText("Main Account holds over that, moved today:")
  // Both legs priced on L1: dollar figures, not placeholders.
  const fact = (text: RegExp) => sheet.locator(".ww-sheet__fact", { hasText: text })
  await expect(fact(/^Fee to move in\$\d/)).toBeVisible({ timeout: 120_000 })
  await expect(fact(/^Fee to move back out\$\d/)).toBeVisible({ timeout: 120_000 })
  await expect(fact(/^Net rate over 12 months−?\d+\.\d%$/)).toBeVisible()
  await expect(fact(/^Earns back both fees inAbout \d+ \w+$/)).toBeVisible()
  await sheet.getByRole("button", { name: "Turn on suggestions" }).click()
  await expect(sheet).toBeHidden()

  await navigateTo(page, "Home")
  const watch = () => readAccountStorage<Watch>(page, WATCH_KEY)
  await expect.poll(async () => (await watch())?.aboveSince, { timeout: 120_000 }).toBeDefined()
  const card = page.getByRole("region", { name: "Savings suggestion" })
  await expect(card).toBeHidden()

  // Seven days pass: the watch started eight days ago.
  const id = await readWalletKey(page, "webwallet.storageId")
  const started = (await watch())!
  await writeWalletKey(
    page,
    `obsidion.${id}.${WATCH_KEY}`,
    JSON.stringify({ ...started, aboveSince: started.aboveSince! - 8 * DAY_MS }),
  )
  await page.reload()
  await unlockIfLocked(page, page.getByText(/^(Balance|Main account)$/i), 180_000)
  await expect(card).toContainText("has stayed in Main Account for 7 days or more", {
    timeout: 180_000,
  })
  await expect(card).toContainText("to move in and back out")

  await card.getByRole("button", { name: "Review move" }).click()
  const move = page.getByRole("dialog", { name: "Move funds" })
  await expect(move.getByRole("textbox", { name: "Amount to move" })).not.toHaveValue("")
  await move.getByRole("button", { name: "Review" }).click()
  await move.getByLabel("Confirm you have read and accept the terms").check()
  const confirm = move.getByRole("button", { name: "Confirm move" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  const feesRose = page.getByRole("status").filter({ hasText: "Fees went up since your review" })
  for (let requotes = 0; ; requotes++) {
    await confirm.click()
    await expect(move.filter({ hasNot: feesRose })).toBeHidden({ timeout: 300_000 })
    if (!(await move.locator(feesRose).isVisible())) break
    expect(requotes, "the move's fees kept rising after each confirm").toBeLessThan(MAX_REQUOTES)
  }

  // The move takes Main down to about the buffer, which ends or restarts the watch.
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        const moves = await readAccountStorage<Record<string, { direction: string }>>(
          page,
          MOVES_KEY,
        )
        return Object.values(moves ?? {}).filter((m) => m.direction === "in").length
      },
      { timeout: 300_000 },
    )
    .toBe(1)
  await expect(card).toBeHidden({ timeout: 300_000 })
})
