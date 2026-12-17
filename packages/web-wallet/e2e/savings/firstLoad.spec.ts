import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import { pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountRecords,
  unlockIfLocked,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, homeScreen, navigateTo } from "../support/wallet"

test.use({ video: { mode: "on", size: { width: 1280, height: 800 } } })

const SAMPLE_MS = 100
const WATCH_MS = Number(process.env.E2E_FIRST_LOAD_WATCH_MS ?? 300_000)
/** An L1 as slow as a public RPC: each call to it waits this long first. */
const L1_DELAY_MS = Number(process.env.E2E_L1_DELAY_MS ?? 1_500)
const L1_RPC = "http://localhost:8545"

interface StoredMove {
  direction: "in" | "out"
  phase: string
}

interface Sample {
  at: number
  phases?: string
  /** The Savings Activity section's rows, one line each; null while its skeleton shows. */
  rows: string[] | null
}

test("savings: the Activity rows on Savings show where each move stands from the first frame", async ({
  context,
  page,
}) => {
  test.setTimeout(2_400_000)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("fl"), FLOW_TIMEOUT)
  await depositIntoWallet(page, 40n)
  await move(page, "in", "10")
  await move(page, "out", "4")
  await move(page, "in", "5")

  await navigateTo(page, "Savings")
  const settled = await watchRows(page, 15_000)
  console.log(`--- settled rows: ${JSON.stringify(settled.at(-1)?.rows)}`)

  // A reload: the moves are on this device already.
  await page.reload()
  void unlockIfLocked(page, page.getByTestId("savings"), 180_000).catch(() => {})
  const reloaded = await watchRows(page, 30_000)
  const reloadProblems = report("reload", reloaded)

  // A recovery: the moves are rebuilt from the chain.
  await wipeBrowserData(context, page)
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)
  // From here on the L1 answers as slowly as a public RPC: the replay reads it once per move.
  if (L1_DELAY_MS > 0)
    await context.route(
      (url) => url.href.startsWith(L1_RPC),
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, L1_DELAY_MS))
        await route.fallback()
      },
    )

  await navigateTo(page, "Savings")
  const recovered = await watchRows(page, WATCH_MS)
  const recoveryProblems = report("recovery", recovered)

  expect([...reloadProblems, ...recoveryProblems]).toEqual([])
})

async function move(page: Page, direction: "in" | "out", typed: string) {
  const claimed = async () =>
    (await readAccountRecords<StoredMove>(page, "moves")).filter(
      (m) => m.direction === direction && m.phase === "claimed",
    ).length
  const before = await claimed()
  await navigateTo(page, "Savings")
  await page
    .getByRole("button", { name: direction === "in" ? "Add to Savings" : "Move to Wallet" })
    .first()
    .click()
  const sheet = page.getByRole("dialog", { name: "Move money" })
  await sheet.getByRole("textbox", { name: "Amount to move" }).fill(typed)
  await sheet.getByRole("button", { name: "Review" }).click()
  const confirm = sheet.getByRole("button", { name: "Confirm move" })
  await expect(confirm).toBeVisible()
  const terms = sheet.getByLabel("Confirm you have read and accept the terms")
  if (direction === "in" && (await terms.isVisible())) await terms.check()
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  const feesRose = page.getByRole("status").filter({ hasText: "Fees went up since your review" })
  for (let i = 0; i < 3; i++) {
    await confirm.click()
    await expect(sheet.filter({ hasNot: feesRose })).toBeHidden({ timeout: 300_000 })
    if (!(await sheet.locator(feesRose).isVisible())) break
  }
  const mine = pacedMiner()
  const start = Date.now()
  while ((await claimed()) <= before) {
    if (Date.now() - start > 900_000) throw new Error(`the move ${direction} was never claimed`)
    await mine()
    await page.waitForTimeout(1_000)
  }
  await page.keyboard.press("Escape")
}

/** Runs in the page: the Savings page's Activity rows, or null while it shows its skeleton. */
function readRows(): string[] | null | undefined {
  const savings = document.querySelector('[data-testid="savings"]')
  if (!savings) return undefined
  const section = [...savings.querySelectorAll("section")].find((s) =>
    (s.textContent ?? "").trimStart().startsWith("Activity"),
  )
  if (!section) return []
  const rows = [...section.querySelectorAll<HTMLElement>("button, [role=button], a")].filter(
    (el) => !/View all/.test(el.innerText),
  )
  if (rows.length === 0) return null
  return rows.map((el) => el.innerText.replace(/\s+/g, " ").trim())
}

async function watchRows(page: Page, ms: number): Promise<Sample[]> {
  const samples: Sample[] = []
  const start = Date.now()
  while (Date.now() - start < ms) {
    const rows = await page.evaluate(readRows).catch(() => undefined)
    const phases = await readAccountRecords<StoredMove>(page, "moves")
      .then((moves) => moves.map((m) => `${m.direction}:${m.phase}`).join(","))
      .catch(() => "?")
    if (rows !== undefined) samples.push({ at: Date.now() - start, rows, phases })
    await page.waitForTimeout(SAMPLE_MS)
  }
  return samples
}

/** Prints every change of the rows; returns a problem for a moving row or a change once shown. */
function report(label: string, samples: Sample[]): string[] {
  const out: string[] = []
  let prev: string | undefined
  let firstShown: string | undefined
  console.log(`--- ${label}`)
  for (const sample of samples) {
    const now = JSON.stringify(sample.rows)
    const line = `${now} moves[${sample.phases}]`
    if (line !== prev) console.log(`  ${sample.at}ms ${line}`)
    prev = line
    if (sample.rows === null) continue
    if (sample.rows.some((row) => /Moving/.test(row)))
      out.push(`${label} ${sample.at}ms: a finished move shows as moving: ${now}`)
    // A row's time may still move to its burn's end once the rebuilt burn is read; its order,
    // words and amount may not.
    const shape = now.replace(/ · \d\d:\d\d/g, "")
    firstShown ??= shape
    if (shape !== firstShown) out.push(`${label} ${sample.at}ms: rows changed from ${firstShown} to ${shape}`)
  }
  return [...new Set(out.map((p) => p.replace(/^\S+ \d+ms: /, `${label}: `)))].slice(0, 10)
}
