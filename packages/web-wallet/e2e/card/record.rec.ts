/**
 * The card recordings: one test for each flow of the inventory (sequences.ts), at phone size with a video. Each test
 * prepares a cardholder (the prelude), calls `clock.begin()`, marks each sequence step with `clock.step()`, and
 * `clock.save()` writes `<flow>.webm` and `<flow>.json` for the compositor (compose.ts). README.md has the commands.
 *
 * The card screens are not on this branch yet. Each flow is a pending test that names what it waits for; the harness
 * test checks the prelude and the reach of the card services today.
 */
import type { BrowserContext, Page } from "@playwright/test"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { expectCardSandbox } from "./sandbox"
import { FLOWS } from "./sequences"

/** The primary balance of each cardholder: 300 tokens of the fee token. */
const PRIMARY = 300n * 10n ** 18n

/** What each flow waits for, besides the card screens of david/card-ui (route /card, behind VITE_CARD_ENABLED). */
const WAITS_FOR: Record<string, string> = {
  "eligibility": "the country check, its two answers and the waitlist form",
  "apply":
    "the apply steps and the details form; the identity step with the false KYC proof; 'Application pending'",
  "setup":
    "the setup steps and the vault calls of david/card-vault (derived keys, SponsoredFPC fee, enclave signature)",
  "add-funds": "'Add funds to your card' and the vault deposit of david/card-vault",
  "transactions": "the card view, its transaction list and the details sheet",
  "lock": "the lock switch; the false Reap server must also decline a purchase on a frozen card",
  "replace":
    "'Replace your card?', 'Your new card is ready', and the withdrawal and deposit of david/card-vault",
}

/**
 * A new person with a wallet and a funded primary balance, at the wallet home. The card flows start from here. The
 * person's account address is the cardholder ID of the sandbox caller.
 */
async function newCardholder(context: BrowserContext, page: Page): Promise<string> {
  await expectCardSandbox()
  // The recorder is a phone (playwright.card.config.ts): the passkey lives on the phone's own manager.
  await addVirtualAuthenticator(context, page, "phone")
  forwardBrowserProblems(page)
  const address = await onboard(page, suiteHandle("card"), FLOW_TIMEOUT, { posture: "phone" })
  await fundWalletBalance(page, address, PRIMARY)
  return address
}

test("harness: a funded cardholder at phone size reaches the card services", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const address = await newCardholder(context, page)

  // The page calls the cardholder API on its own origin, as the Card section will.
  const answers = await page.evaluate(async (caller) => {
    const headers = { Authorization: `Sandbox ${caller}` }
    const read = async (path: string) => (await fetch(path, { headers })).status
    return {
      eligibility: await (await fetch("/svc/card/eligibility?country=MX")).json(),
      cards: await read("/svc/card/cards"),
    }
  }, address)
  expect(answers.eligibility).toEqual({ supported: true })
  // No application yet, so no card account.
  expect(answers.cards).toBe(403)
  expect(page.viewportSize()).toEqual({ width: 402, height: 879 })
  expect(
    await page.evaluate(() => navigator.maxTouchPoints > 0 && /Mobile/.test(navigator.userAgent)),
  ).toBe(true)
})

for (const flow of FLOWS) {
  test.fixme(
    `${flow.key}: ${flow.title}`,
    { annotation: { type: "waits for", description: WAITS_FOR[flow.key] ?? "the card screens" } },
    () => {},
  )
}
