import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test"
import {
  addVirtualAuthenticator,
  bodyText,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountStorage,
  walletEntries,
} from "../support/browser"
import { mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, walletBalance } from "../support/wallet"

/**
 * Two members, two browsers, everything a pot or group shares between them: the invite, a saving
 * pot started in the group, a contribution, a proposal paying B, its approval and the payment it
 * runs, and the bell on the member who did not act. A standalone DAI pot then goes the same way
 * from its invite.
 *
 * Every hand-off rides XMTP (the profile's `xmtpEnv`) or a chain read on a slow poll, so the waits
 * are long and each step logs what both pages show and hold. Any step fails as soon as either page
 * shows the "Unexpected error" sheet.
 *
 * Needs a build with `VITE_ENABLE_SPLIT_LINKS=true`; `e2eBuildEnv` does not set it. The group test
 * needs a stack with Sky deployed, so new pots can save.
 */

const DEPOSIT_TOKENS = 40n
const ADD = 20
const PAY = 5
/** Slack on a figure read off the page: rounding and a few seconds of interest. */
const CENT = 0.02
/** XMTP delivery plus the receiver's drain. */
const DELIVERY = 240_000
/** A pot's status is read every POT_STATUS_POLL_MS (60s); a proposal runs a proof. */
const CHAIN_SYNC = 300_000

const NOTIFICATIONS_KEY = "@obsidion/app-notifications/records"
/** Wallet storage keys worth dumping when a step fails. */
const STORE_KEYS = /notif|pot|group|request|ledger|split|link|xmtp|contact/i
/** Bell entries that mean a payment went wrong. */
const BELL_FAILURES = /Payment failed|reverted/i

interface Member {
  label: string
  tag: string
  context: BrowserContext
  page: Page
  problems: string[]
}

async function member(browser: Browser, baseURL: string | undefined, label: string) {
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, label)
  const problems: string[] = []
  const keep = (line: string) => {
    problems.push(`${new Date().toISOString()} ${line.slice(0, 400)}`)
    if (problems.length > 200) problems.shift()
  }
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") keep(`[${msg.type()}] ${msg.text()}`)
  })
  page.on("pageerror", (err) => keep(`[pageerror] ${String(err)}`))
  page.on("requestfailed", (req) =>
    keep(`[requestfailed] ${req.method()} ${req.url()} ${req.failure()?.errorText ?? ""}`),
  )
  page.on("response", (res) => {
    if (res.status() >= 400) keep(`[http ${res.status()}] ${res.request().method()} ${res.url()}`)
  })
  return { label, tag: suiteHandle(label), context, page, problems } satisfies Member
}

/** What the page shows and holds, for the run log. */
async function report(m: Member, step: string) {
  const { page } = m
  const shown = await bodyText(page).catch((e: unknown) => `<unreadable: ${String(e)}>`)
  const sheets = await page
    .getByRole("alertdialog")
    .allInnerTexts()
    .catch(() => [])
  const held = await walletEntries(page)
    .then((entries) =>
      Object.fromEntries(
        Object.entries(entries)
          .filter(([k]) => STORE_KEYS.test(k))
          .map(([k, v]) => [k, v.length > 1500 ? `${v.slice(0, 1500)}…(${v.length})` : v]),
      ),
    )
    .catch((e: unknown) => ({ error: String(e) }))
  console.log(
    [
      `=== [${m.label}] ${step}`,
      `url: ${page.url()}`,
      `shows: ${shown.slice(0, 1500)}`,
      `error sheets: ${
        sheets.length ? sheets.map((s) => s.replace(/\s+/g, " ")).join(" | ") : "none"
      }`,
      `stores: ${JSON.stringify(held)}`,
      `problems (last 40):\n  ${m.problems.slice(-40).join("\n  ")}`,
    ].join("\n"),
  )
}

/** Throws when `m` shows the "Unexpected error" sheet. */
async function expectNoErrorSheet(m: Member) {
  const sheet = m.page.getByRole("alertdialog", { name: /Unexpected error/ })
  if (!(await sheet.isVisible().catch(() => false))) return
  const text = await sheet.innerText().catch(() => "<unreadable>")
  throw new Error(`[${m.label}] Unexpected error sheet: ${text.replace(/\s+/g, " ").slice(0, 800)}`)
}

/** Checks every member for the error sheet until `running` turns false. */
async function watchErrorSheet(members: Member[], running: () => boolean): Promise<never> {
  while (running()) {
    for (const m of members) await expectNoErrorSheet(m)
    await new Promise((r) => setTimeout(r, 2_000))
  }
  return new Promise<never>(() => undefined)
}

/** Runs a step, failing fast on an error sheet; on failure logs both members before rethrowing. */
async function step(name: string, members: Member[], fn: () => Promise<void>) {
  await test.step(name, async () => {
    let running = true
    try {
      await Promise.race([
        fn().finally(() => {
          running = false
        }),
        watchErrorSheet(members, () => running),
      ])
      for (const m of members) await expectNoErrorSheet(m)
      for (const m of members) await report(m, `${name}: passed`)
    } catch (e) {
      console.log(`!!! step failed: ${name}: ${String(e).slice(0, 800)}`)
      for (const m of members) await report(m, `${name}: FAILED`)
      throw e
    }
  })
}

/** Every notification the bell holds, as text. */
async function bellRecords(m: Member): Promise<string> {
  const records = await readAccountStorage<unknown>(m.page, NOTIFICATIONS_KEY)
  return JSON.stringify(records ?? [])
}

/** The bell holds an entry matching `pattern`, read from the store and from the panel. */
async function expectBell(m: Member, pattern: RegExp, timeout = DELIVERY) {
  await expect
    .configure({ soft: true })
    .poll(() => bellRecords(m), { timeout, intervals: [5_000], message: `${m.label} bell` })
    .toMatch(pattern)
  await logBellPanel(m)
}

/** The bell holds nothing saying a payment went wrong. */
async function expectNoBellFailure(m: Member) {
  expect(await bellRecords(m), `${m.label} bell`).not.toMatch(BELL_FAILURES)
}

/** Open the bell, log what it lists, close it. */
async function logBellPanel(m: Member) {
  const bell = m.page.getByRole("button", { name: /^Notifications/ }).first()
  if (await bell.isVisible()) {
    await bell.click()
    const panel = m.page.getByRole("dialog", { name: "Notifications" })
    const text = await panel.innerText({ timeout: 10_000 }).catch(() => "<no panel>")
    console.log(`[${m.label}] bell panel: ${text.replace(/\s+/g, " ").slice(0, 800)}`)
    const close = m.page.getByRole("button", { name: "Close notifications" })
    if (await close.isVisible()) await close.click()
    else await m.page.keyboard.press("Escape")
    if (await panel.isVisible()) await bell.click()
  }
}

/** Search a tag from the top bar and open it, which saves the contact. */
async function addContact(m: Member, tag: string) {
  await m.page.getByPlaceholder("Search @tag").fill(tag)
  await m.page
    .getByRole("region", { name: "Contact search results" })
    .getByText(`@${tag}`, { exact: true })
    .click({ timeout: 60_000 })
  await expect(m.page.getByText(`@${tag}`).first()).toBeVisible({ timeout: 30_000 })
}

async function openPots(m: Member) {
  await m.page.goto("/pots")
  await expect(m.page.getByRole("button", { name: "New group", exact: true })).toBeVisible({
    timeout: 60_000,
  })
}

/** Pick `tag` in a contact picker opened under `placeholder`. */
async function pick(page: Page, placeholder: string, tag: string) {
  await page.getByPlaceholder(placeholder).fill(tag)
  await page.locator(".ww-picker__results .ww-picker__row").filter({ hasText: tag }).first().click({
    timeout: 60_000,
  })
}

/** The new-pot form's settings, which hold its Savings row. The nav has a "Savings" item too. */
const potSettings = (page: Page): Locator => page.locator(".ww-pot-settings")

/** Turn savings off where the form offers it, for a plain DAI pot. */
async function savingsOff(page: Page) {
  const row = potSettings(page).getByRole("button", { name: /^Savings/ })
  if (!(await row.isVisible())) return
  await row.click()
  await potSettings(page).getByRole("button", { name: "Off", exact: true }).click()
  await expect(row).toContainText("Off")
}

/** The form offers savings and has it on, with the rate read. */
async function expectSavingsOn(page: Page) {
  const row = potSettings(page).getByRole("button", { name: /^Savings/ })
  await expect(row, "this stack lets new pots save").toContainText(/On · .+/, { timeout: 60_000 })
}

/** The figure under "In the pot" on a pot screen. */
const potFigure = (page: Page): Locator =>
  page
    .locator(".ww-pot-hero__label", { hasText: "In the pot" })
    .locator("xpath=..")
    .locator(".ww-pot-hero__amount")

/** The line under the figure that only a saving pot shows. */
const savingLine = (page: Page): Locator =>
  page.locator(".ww-pot-hero__sub").filter({ hasText: /^(Earning .+|Savings) · \+/ })

/** Every dollar figure in `text`. */
const dollarFigures = (text: string): number[] =>
  [...text.matchAll(/\$\s*([\d,]*\.?\d+)/g)].map((m) => Number(m[1]!.replace(/,/g, "")))

/** Poll a pot screen's figure until it sits in [min, max], mining so a block lands. */
async function expectPotAmount(m: Member, min: number, max = min, timeout = CHAIN_SYNC) {
  let seen = 0
  await expect
    .poll(
      async () => {
        await mineBlocks(1).catch(() => undefined)
        const text = await potFigure(m.page)
          .innerText({ timeout: 5_000 })
          .catch(() => "")
        seen = Number.parseFloat(text.replace(/[^0-9.]/g, "")) || 0
        return seen >= min - CENT && seen <= max + CENT ? "in range" : `$${seen}`
      },
      { timeout, intervals: [5_000], message: `${m.label} pot amount in [${min}, ${max}]` },
    )
    .toBe("in range")
  console.log(`[${m.label}] pot shows $${seen}`)
  return seen
}

/** A fee a composer shows, in dollars. */
async function feeShown(fee: Locator): Promise<number> {
  await expect(fee).toContainText("$", { timeout: 60_000 })
  const text = await fee.innerText()
  return dollarFigures(text.slice(text.indexOf("Fee")))[0] ?? 0
}

async function onboardBoth(a: Member, b: Member) {
  await step("A and B onboard", [a, b], async () => {
    await onboard(b.page, b.tag, FLOW_TIMEOUT)
    await onboard(a.page, a.tag, FLOW_TIMEOUT)
    await depositIntoWallet(a.page, DEPOSIT_TOKENS)
  })
  await step("split links are on in this build", [a], async () => {
    await openPots(a)
  })
  await step("A and B become contacts", [a, b], async () => {
    await addContact(a, b.tag)
    await addContact(b, a.tag)
  })
}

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
      await expect(propose).toBeEnabled({ timeout: 60_000 })
      await propose.click()
      await expect(a.page.getByText("Waiting for approval")).toBeVisible({ timeout: CHAIN_SYNC })
    })

    await step("B sees the proposal with Approve and its bell", both, async () => {
      await expectBell(b, /Payment proposed|proposed a payment/)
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
      await expectBell(b, new RegExp(`Transfer received|\\+\\$${PAY}`), CHAIN_SYNC)
      await expectNoBellFailure(b)
      await b.page.goto("/")
      await expect
        .configure({ soft: true })
        .poll(
          async () => {
            await mineBlocks(1).catch(() => undefined)
            if ((await b.page.getByTestId("wallet-balance").count()) === 0) return Number.NaN
            return walletBalance(b.page).catch(() => Number.NaN)
          },
          { timeout: CHAIN_SYNC, intervals: [5_000], message: `${b.label} balance` },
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

  test("a standalone DAI pot reaches the member it invites", async ({ browser, baseURL }) => {
    const a = await member(browser, baseURL, "sa")
    const b = await member(browser, baseURL, "sb")
    const both = [a, b]
    const potName = `Gift ${a.tag.slice(-4)}`
    await onboardBoth(a, b)

    await step("A creates a DAI pot inviting B", both, async () => {
      await openPots(a)
      await a.page.getByRole("button", { name: "New pot", exact: true }).click()
      await a.page.getByLabel("What it's for").fill(potName)
      await a.page.getByText("Who can add", { exact: true }).click()
      await pick(a.page, "Search @tag to invite", b.tag)
      await savingsOff(a.page)
      await a.page.getByRole("button", { name: /^(Send invites|Create pot)$/ }).click()
    })

    await step("B sees the invite and its bell, and joins", both, async () => {
      await openPots(b)
      const invite = b.page.getByText(`${potName} · Invited`, { exact: true })
      await expect(invite).toBeVisible({ timeout: DELIVERY })
      await expectBell(b, /Pot invite|invited you to/)
      await invite.click()
      await b.page.getByRole("button", { name: "Join with zk.money" }).click()
    })

    await step("A sees B join and creates the pot", both, async () => {
      await expectBell(a, /Member joined|joined/)
      await openPots(a)
      await a.page.getByText(potName, { exact: true }).first().click()
      const create = a.page.getByRole("button", { name: "Create pot", exact: true })
      await expect(create).toBeVisible({ timeout: DELIVERY })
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
