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
  walletEntries,
} from "../support/browser"
import { mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet } from "../support/wallet"

/** Two members, two browsers: the helpers both pot specs drive them with. */

const DEPOSIT_TOKENS = 40n
export const ADD = 20
export const PAY = 5
/** Slack on a figure read off the page: rounding and a few seconds of interest. */
export const CENT = 0.02
/** XMTP delivery plus the receiver's drain. */
export const DELIVERY = 240_000
/** A pot's status is read every POT_STATUS_POLL_MS (60s); a proposal runs a proof. */
export const CHAIN_SYNC = 300_000

/** Wallet storage keys worth dumping when a step fails. */
const STORE_KEYS = /notif|pot|group|request|ledger|split|link|xmtp|contact/i
/** Bell entries that mean a payment went wrong. */
const BELL_FAILURES = /Payment failed|reverted/i

export interface Member {
  label: string
  tag: string
  context: BrowserContext
  page: Page
  problems: string[]
}

export async function member(browser: Browser, baseURL: string | undefined, label: string) {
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
export async function step(name: string, members: Member[], fn: () => Promise<void>) {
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
/** What the bell panel lists: the bell keeps no entries of its own, only what each one read. */
async function bellRecords(m: Member): Promise<string> {
  const bell = m.page.getByRole("button", { name: /^Notifications/ }).first()
  if (!(await bell.isVisible())) return ""
  await bell.click()
  const panel = m.page.getByRole("dialog", { name: "Notifications" })
  const text = await panel.innerText({ timeout: 10_000 }).catch(() => "")
  const close = m.page.getByRole("button", { name: "Close notifications" })
  if (await close.isVisible()) await close.click()
  else await m.page.keyboard.press("Escape")
  if (await panel.isVisible()) await bell.click()
  return text.replace(/\s+/g, " ")
}

/** The bell holds an entry matching `pattern`, read from the store and from the panel. */
export async function expectBell(m: Member, pattern: RegExp, timeout = DELIVERY) {
  await expect
    .configure({ soft: true })
    .poll(() => bellRecords(m), { timeout, intervals: [5_000], message: `${m.label} bell` })
    .toMatch(pattern)
  await logBellPanel(m)
}

/** The bell holds nothing saying a payment went wrong. */
export async function expectNoBellFailure(m: Member) {
  expect(await bellRecords(m), `${m.label} bell`).not.toMatch(BELL_FAILURES)
}

/** Open the bell, log what it lists, close it. */
export async function logBellPanel(m: Member) {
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

export async function openPots(m: Member) {
  await m.page.goto("/pots")
  await expect(m.page.getByRole("button", { name: "New group", exact: true })).toBeVisible({
    timeout: 60_000,
  })
}

/** Pick `tag` in a contact picker opened under `placeholder`. */
export async function pick(page: Page, placeholder: string, tag: string) {
  await page.getByPlaceholder(placeholder).fill(tag)
  await page.locator(".ww-picker__results .ww-picker__row").filter({ hasText: tag }).first().click({
    timeout: 60_000,
  })
}

/** The new-pot form's settings, which hold its Savings row. The nav has a "Savings" item too. */
const potSettings = (page: Page): Locator => page.locator(".ww-pot-settings")

/** Turn savings off where the form offers it, for a plain DAI pot. */
export async function savingsOff(page: Page) {
  const row = potSettings(page).getByRole("button", { name: /^Savings/ })
  if (!(await row.isVisible())) return
  await row.click()
  await potSettings(page).getByRole("button", { name: "Off", exact: true }).click()
  await expect(row).toContainText("Off")
}

/** The form offers savings and has it on, with the rate read. */
export async function expectSavingsOn(page: Page) {
  const row = potSettings(page).getByRole("button", { name: /^Savings/ })
  await expect(row, "this stack lets new pots save").toContainText(/On · .+/, { timeout: 60_000 })
}

/** The figure under "In the pot" on a pot screen. */
export const potFigure = (page: Page): Locator =>
  page
    .locator(".ww-pot-hero__label", { hasText: "In the pot" })
    .locator("xpath=..")
    .locator(".ww-pot-hero__amount")

/** The line under the figure that only a saving pot shows. */
export const savingLine = (page: Page): Locator =>
  page.locator(".ww-pot-hero__sub").filter({ hasText: /^(Earning .+|Savings) · \+/ })

/** Every dollar figure in `text`. */
export const dollarFigures = (text: string): number[] =>
  [...text.matchAll(/\$\s*([\d,]*\.?\d+)/g)].map((m) => Number(m[1]!.replace(/,/g, "")))

/** Poll a pot screen's figure until it sits in [min, max], mining so a block lands. */
export async function expectPotAmount(m: Member, min: number, max = min, timeout = CHAIN_SYNC) {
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
export async function feeShown(fee: Locator): Promise<number> {
  await expect(fee).toContainText("$", { timeout: 60_000 })
  const text = await fee.innerText()
  return dollarFigures(text.slice(text.indexOf("Fee")))[0] ?? 0
}

export async function onboardBoth(a: Member, b: Member) {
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
