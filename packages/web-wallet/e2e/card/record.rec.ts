/**
 * The card recordings: one test for each flow of the inventory (sequences.ts), at phone size with a video. Each test
 * prepares a cardholder (the prelude), calls `clock.begin()`, marks each sequence step with `clock.step()`, and
 * `clock.save()` writes `<flow>.webm` and `<flow>.json` for the compositor (compose.ts). README.md has the commands.
 *
 * A step that the wallet cannot see (work inside a service) gets a short beat, so its frame shows for a moment. A
 * step that the wallet sees waits for its request, its answer or its screen.
 */
import type { BrowserContext, Locator, Page, Request } from "@playwright/test"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { mineBlocks } from "../support/chain"
import { fundSipaAddress, signedRegistrationFloor } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"
import { authorize, chainTimeMs, decide, expectCardSandbox, refund, settle } from "./sandbox"
import { stepClock } from "./steps"

/** The primary balance of each cardholder, besides the registration: 300 tokens (300 dollars). */
const PRIMARY = 300n * 10n ** 18n
/** What the vault flows put in the vault. */
const VAULT_DOLLARS = "200"
/** The time of a step that the wallet cannot see. */
const BEAT_MS = 1500
/** The poll of the card reads (CARD_ACTIVITY_POLL_MS) and the setup's chain work. */
const CARD_WAIT = { timeout: 180_000 }

test.setTimeout(30 * 60_000)

const beat = (page: Page, ms = BEAT_MS) => page.waitForTimeout(ms)

/** The first request whose URL matches, from now on. */
const nextRequest = (page: Page, pattern: RegExp, method = "POST"): Promise<Request> =>
  page.waitForRequest((r) => pattern.test(r.url()) && r.method() === method, CARD_WAIT)

/**
 * A new person with a wallet, at the wallet home. The registration deposit holds the signed floor plus PRIMARY, so the
 * relayer's sweep leaves PRIMARY in the primary balance. The account address is the cardholder ID of the sandbox.
 */
async function newCardholder(context: BrowserContext, page: Page): Promise<string> {
  await expectCardSandbox()
  // The recorder is a phone (playwright.card.config.ts): the passkey lives on the phone's own manager.
  await addVirtualAuthenticator(context, page, "phone")
  forwardBrowserProblems(page)
  return onboard(page, suiteHandle("card"), FLOW_TIMEOUT, {
    posture: "phone",
    fund: async (sipa) =>
      fundSipaAddress(sipa, signedRegistrationFloor(await storedRegistrationTerms(page)) + PRIMARY),
  })
}

/** Client-side navigation, as the menu does it. A reload would ask for the passkey again. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    window.history.pushState({}, "", to)
    window.dispatchEvent(new PopStateEvent("popstate"))
  }, path)
}

async function openCard(page: Page) {
  await go(page, "/")
  await go(page, "/card")
  await expect(page.getByTestId("card-screen")).toBeVisible(CARD_WAIT)
}

const screen = (page: Page, kind: string) =>
  expect(page.getByTestId("card-screen")).toHaveAttribute("data-screen", kind, CARD_WAIT)

async function checkCountry(page: Page, country: string) {
  await page.getByTestId("card-country-picker").click()
  await page.getByTestId(`picker-${country}`).click()
  await page.getByTestId("card-check").click()
}

/** The cards of the cardholder, from the cardholder API as the sandbox caller. */
async function cards(page: Page, cardholder: string) {
  return page.evaluate(async (caller) => {
    const response = await fetch("/svc/card/cards", {
      headers: { Authorization: `Sandbox ${caller}` },
    })
    return ((await response.json()) as { cards: { cardId: string; status: string }[] }).cards
  }, cardholder)
}

async function activeCardId(page: Page, cardholder: string): Promise<string> {
  const card = (await cards(page, cardholder)).find((c) => c.status === "active")
  if (!card) throw new Error("The cardholder has no active card.")
  return card.cardId
}

/** The application details. The provider takes one card account for each phone number and each email. */
async function fillDetails(page: Page) {
  const digits = String(Math.floor(Math.random() * 1e8)).padStart(8, "0")
  await page.getByPlaceholder("Street and number").fill("Avenida Juárez 12")
  await page.getByPlaceholder("City").fill("Ciudad de México")
  await page.getByPlaceholder("Postal code").fill("06050")
  await page.getByLabel("Email").fill(`cardholder${digits}@example.com`)
  await page.getByLabel("Phone").fill(`+52 55 ${digits.slice(0, 4)} ${digits.slice(4)}`)
}

/** Prelude: from the wallet home to an approved application (the setup screen). */
async function applyAndApprove(page: Page, cardholder: string) {
  await openCard(page)
  await checkCountry(page, "MX")
  await page.getByTestId("card-start").click()
  await page.getByTestId("card-verify").click()
  await expect(page.getByTestId("card-details")).toBeVisible(CARD_WAIT)
  await fillDetails(page)
  await page.getByTestId("card-submit").click()
  await screen(page, "pending")
  await decide(cardholder, true)
  await screen(page, "setup")
}

/**
 * Prelude: from the setup screen to the card view with a vault. The card view shows once the vault is deployed, but
 * the setup command ends only when the card service answers the registration, and the flow drops other commands
 * until then. The card service can take minutes to answer while it reads its other vaults.
 */
async function setUpCard(page: Page) {
  await page.getByTestId("card-setup-action").click()
  await expect(page.getByTestId("card-setup")).toHaveAttribute("data-step", "3", CARD_WAIT)
  const registered = page.waitForResponse(/\/svc\/card-vaults\/vaults/, { timeout: 600_000 })
  await page.getByTestId("card-setup-action").click()
  await screen(page, "card")
  await registered
}

/** Opens Add funds and types the amount. The button waits for the primary balance to hold it. */
async function openAddFunds(page: Page, dollars: string) {
  await page.getByRole("button", { name: "Add funds" }).click()
  const sheet = page.getByTestId("card-funds")
  await expect(sheet).toBeVisible()
  await sheet.getByRole("textbox").first().fill(dollars)
  await expect(sheet.getByTestId("card-funds-submit")).toBeEnabled(CARD_WAIT)
}

async function addFunds(page: Page, dollars: string, total = dollars) {
  await openAddFunds(page, dollars)
  await page.getByTestId("card-funds-submit").click()
  await expect(page.getByTestId("card-funds")).toBeHidden(CARD_WAIT)
  await expect(page.getByTestId("card-balance")).toContainText(`$${total}.00`, CARD_WAIT)
}

/**
 * The card service declines a purchase until it has read a new deposit. It reads each of its vaults in turn every
 * 10 s, so a sandbox that serves many vaults (one for each recording) takes longer.
 */
const serviceRead = (page: Page) => page.waitForTimeout(90_000)

/**
 * Clicks `target` until the page sends a request that matches. The card flow runs one command at a time and drops a
 * click that comes while another command is out.
 */
async function clickUntilSent(page: Page, target: Locator, pattern: RegExp) {
  for (let attempt = 1; ; attempt++) {
    const sent = page
      .waitForRequest((r) => pattern.test(r.url()) && r.method() === "POST", { timeout: 10_000 })
      .catch(() => undefined)
    await target.click()
    if (await sent) return
    if (attempt === 6) throw new Error(`No request matched ${pattern} after ${attempt} clicks.`)
  }
}

/** A purchase in the prelude, tried again until the card service has read the deposit. */
async function authorizeWhenRead(page: Page, cardId: string, cents: number) {
  for (let attempt = 1; ; attempt++) {
    const simulation = await authorize(cardId, cents)
    if (simulation.outcome === "authorized" || attempt === 10) return simulation
    await page.waitForTimeout(20_000)
  }
}

/** The rows of the transaction list. */
const rows = (page: Page) => page.getByTestId("card-transactions").getByRole("button")

test("eligibility", async ({ context, page }) => {
  const clock = stepClock(page, "eligibility")
  await newCardholder(context, page)
  await openCard(page)
  await screen(page, "apply")
  clock.begin()
  await clock.step("ask-mx", async () => {
    await beat(page)
    await checkCountry(page, "MX")
  })
  await clock.step("compare", () => beat(page))
  await clock.step("supported", async () => {
    await expect(page.getByTestId("card-supported")).toBeVisible()
    await beat(page, 3000)
  })
  await clock.step("ask-us", async () => {
    await openCard(page)
    await checkCountry(page, "US")
  })
  await clock.step("unsupported", async () => {
    await expect(page.getByTestId("card-unsupported")).toBeVisible()
    await beat(page, 2000)
    await page.getByLabel("Email").fill("waiting@example.com")
  })
  await clock.step("join", async () => {
    await page.getByTestId("card-join").click()
    await beat(page)
  })
  await clock.step("joined", async () => {
    await expect(page.getByTestId("card-joined")).toBeVisible()
    await beat(page, 3000)
  })
  await clock.save()
})

test("apply", async ({ context, page }) => {
  const clock = stepClock(page, "apply")
  const cardholder = await newCardholder(context, page)
  await openCard(page)
  await checkCountry(page, "MX")
  await page.getByTestId("card-start").click()
  await expect(page.getByTestId("card-steps")).toBeVisible()
  clock.begin()
  await clock.step("proof", async () => {
    await beat(page)
    await page.getByTestId("card-verify").click()
    await expect(page.getByTestId("card-details")).toBeVisible(CARD_WAIT)
    await fillDetails(page)
  })
  const sent = nextRequest(page, /\/svc\/card\/applications/)
  await clock.step("submit", async () => {
    await page.getByTestId("card-submit").click()
    await sent
  })
  await clock.step("verify", () => beat(page))
  await clock.step("identity", () => beat(page))
  await clock.step("create", () => screen(page, "pending"))
  await clock.step("pending", () => beat(page, 3000))
  await clock.step("review", async () => {
    await decide(cardholder, true)
    await beat(page)
  })
  await clock.step("poll", () => beat(page))
  await clock.step("status", () => screen(page, "setup"))
  await clock.step("approved", () => beat(page, 3000))
  await clock.save()
})

test("setup", async ({ context, page }) => {
  const clock = stepClock(page, "setup")
  const cardholder = await newCardholder(context, page)
  await applyAndApprove(page, cardholder)
  clock.begin()
  await clock.step("issue", async () => {
    await beat(page)
    await page.getByTestId("card-setup-action").click()
  })
  await clock.step("reap-issue", () =>
    expect(page.getByTestId("card-setup")).toHaveAttribute("data-step", "3", CARD_WAIT),
  )
  await clock.step("card", () => beat(page, 3000))
  const grant = nextRequest(page, /\/svc\/card\/cards\/[^/]+\/vault-grant/)
  await clock.step("keys", async () => {
    await page.getByTestId("card-setup-action").click()
    await beat(page)
  })
  await clock.step("deploy", () => grant)
  const register = nextRequest(page, /\/svc\/card-vaults\/vaults/)
  await clock.step("grant", async () => (await grant).response())
  await clock.step("granted", () => register)
  await clock.step("register", () => beat(page))
  await clock.step("read-config", async () => (await register).response())
  await clock.step("added", async () => {
    await screen(page, "card")
    await beat(page, 3000)
  })
  await clock.save()
})

test("add-funds", async ({ context, page }) => {
  const clock = stepClock(page, "add-funds")
  const cardholder = await newCardholder(context, page)
  await applyAndApprove(page, cardholder)
  await setUpCard(page)
  clock.begin()
  const sign = nextRequest(page, /\/svc\/enclave/)
  await clock.step("amount", async () => {
    await beat(page)
    await openAddFunds(page, VAULT_DOLLARS)
    await beat(page)
    await page.getByTestId("card-funds-submit").click()
  })
  await clock.step("sign", async () => (await sign).response())
  await clock.step("signed", () => beat(page))
  await clock.step("deposit", () => expect(page.getByTestId("card-funds")).toBeHidden(CARD_WAIT))
  await clock.step("read", () =>
    expect(page.getByTestId("card-balance")).toContainText(`$${VAULT_DOLLARS}.00`, CARD_WAIT),
  )
  await clock.step("funded", () => beat(page, 3000))
  await clock.save()
})

test("transactions", async ({ context, page }) => {
  const clock = stepClock(page, "transactions")
  const cardholder = await newCardholder(context, page)
  await applyAndApprove(page, cardholder)
  await setUpCard(page)
  await addFunds(page, VAULT_DOLLARS)
  await serviceRead(page)
  const cardId = await activeCardId(page, cardholder)
  await expect(page.getByTestId("card-empty")).toBeVisible(CARD_WAIT)
  clock.begin()
  let purchase = ""
  await clock.step("authorize", async () => {
    await beat(page)
    const simulation = await authorize(cardId, 4000)
    expect(simulation.outcome).toBe("authorized")
    purchase = simulation.transactionId
  })
  await clock.step("ask", () => beat(page))
  await clock.step("approve", () => beat(page))
  await clock.step("hold", () => beat(page))
  await clock.step("list", async () => {
    await expect(rows(page)).toHaveCount(1, CARD_WAIT)
    await beat(page, 2000)
  })
  await clock.step("settle", async () => {
    await settle(purchase, 4000)
    await beat(page)
  })
  await clock.step("pay", () => beat(page, 16_000))
  await clock.step("refund", async () => {
    await refund(purchase, 1000)
    await beat(page)
  })
  await clock.step("credit", async () => {
    // The purchase's row shows the refund.
    await expect(rows(page).first()).toContainText("Refund", CARD_WAIT)
    await beat(page, 2000)
  })
  await clock.step("details", () => rows(page).first().click())
  await clock.step("shown", async () => {
    await expect(page.getByTestId("card-transaction")).toContainText("False Merchant", CARD_WAIT)
    await beat(page, 4000)
  })
  await clock.save()
})

test("lock", async ({ context, page }) => {
  const clock = stepClock(page, "lock")
  const cardholder = await newCardholder(context, page)
  await applyAndApprove(page, cardholder)
  await setUpCard(page)
  const cardId = await activeCardId(page, cardholder)
  const lock = page.getByTestId("card-lock")
  clock.begin()
  await clock.step("lock", async () => {
    await beat(page)
    await clickUntilSent(page, lock.getByRole("switch"), /\/svc\/card\/cards\/[^/]+\/lock$/)
  })
  await clock.step("freeze", () => expect(lock).toHaveAttribute("data-locked", "true", CARD_WAIT))
  await clock.step("locked", () => beat(page, 2500))
  let outcome = ""
  await clock.step("try", async () => {
    outcome = (await authorize(cardId, 1000)).outcome
  })
  await clock.step("declined", async () => {
    expect(outcome).toBe("declined")
    await beat(page, 3000)
  })
  await clock.step("unlock", () =>
    clickUntilSent(page, lock.getByRole("switch"), /\/svc\/card\/cards\/[^/]+\/unlock$/),
  )
  await clock.step("unfreeze", () =>
    expect(lock).toHaveAttribute("data-locked", "false", CARD_WAIT),
  )
  await clock.step("unlocked", () => beat(page, 3000))
  await clock.save()
})

test("replace", async ({ context, page }) => {
  const clock = stepClock(page, "replace")
  const cardholder = await newCardholder(context, page)
  await applyAndApprove(page, cardholder)
  await setUpCard(page)
  await addFunds(page, VAULT_DOLLARS)
  await serviceRead(page)
  // A settled purchase of the old card, which the merchant refunds after the replacement.
  const oldCardId = await activeCardId(page, cardholder)
  const purchase = await authorizeWhenRead(page, oldCardId, 3000)
  expect(purchase.outcome).toBe("authorized")
  await settle(purchase.transactionId, 3000)
  await expect(rows(page).first()).toBeVisible(CARD_WAIT)
  clock.begin()
  await clock.step("replace", async () => {
    await beat(page)
    await page.getByRole("button", { name: "Replace" }).click()
    await expect(page.getByTestId("card-replace")).toBeVisible()
    await beat(page, 2500)
    await page.getByTestId("card-replace-confirm").click()
  })
  await clock.step("cancel", () => beat(page))
  await clock.step("reissue", () =>
    expect(page.getByTestId("card-replace-progress")).toBeVisible(CARD_WAIT),
  )
  await clock.step("new-card", () => beat(page, 2500))
  const move = page.getByTestId("card-move-old")
  await clock.step("register", () => clock.cut(() => expect(move).toBeVisible(CARD_WAIT)))
  await clock.step("request", async () => {
    await beat(page)
    await move.click()
    await expect(page.getByTestId("card-withdrawal")).toBeVisible(CARD_WAIT)
  })
  const finish = page.getByTestId("card-withdrawal-finish")
  await clock.step("delay", async () => {
    await beat(page, 3000)
    await clock.cut(async () => {
      // The vault counts the delay in chain time: the time of the latest L2 block. Empty blocks move it a slot each.
      await mineBlocks(8)
      // The sandbox runs the chain clock ahead of the wall clock, but the screen shows the move by the browser's
      // clock. The browser clock jumps past the delay in chain time.
      await page.clock.install({ time: (await chainTimeMs()) + 10 * 60_000 })
      await expect(finish).toBeVisible({ timeout: 15 * 60_000 })
    })
  })
  await clock.step("withdraw", async () => {
    await finish.click()
    await expect(page.getByTestId("card-withdrawal")).toBeHidden(CARD_WAIT)
    await beat(page, 2000)
    // The replacement's progress ends with Close; the card view has no such button.
    const done = page.getByRole("button", { name: "Close" })
    if (await done.isVisible()) await done.click()
    await screen(page, "card")
  })
  await clock.step("deposit", () => addFunds(page, "150"))
  await clock.step("refund", async () => {
    await refund(purchase.transactionId, 1000)
    await beat(page)
  })
  await clock.step("credit", async () => {
    // The credit is a transaction of the card service. It can reach the old vault after minutes in the sandbox, so
    // the recording shows the card view either way.
    const shown = await clock.cut(() =>
      expect(page.getByTestId("card-old-vault"))
        .toBeVisible(CARD_WAIT)
        .then(() => true)
        .catch(() => false),
    )
    console.log(
      `[card-recordings] replace: the old vault's credit ${shown ? "shows" : "does not show yet"}`,
    )
    await beat(page, 4000)
  })
  await clock.save()
})
