import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, signalledPolls, test, type Page } from "../support/test"
import { pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountRecords,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo, homeScreen } from "../support/wallet"

const DEPOSIT_TOKENS = 40n
const SAMPLE_MS = 100
const watchFor = (worldMs: number, liveMs: number) => (signalledPolls ? worldMs : liveMs)
const RECOVERY_WATCH_MS = Number(
  process.env.E2E_SAVINGS_RECOVERY_WATCH_MS ?? watchFor(5_000, 150_000),
)
const CLAIM_WATCH_MS = watchFor(3_000, 15_000)
const BEFORE_WIPE_WATCH_MS = watchFor(3_000, 20_000)
const UNTIL_CHECK_MS = signalledPolls ? 100 : 1_000
const CLAIM_TIMEOUT_MS = 900_000
const MAX_REQUOTES = 3

type Direction = "in" | "out"
type Role = "landing" | "leaving"

interface StoredMove {
  direction: Direction
  phase: string
}

interface Sample {
  at: number
  main: string | null
  savings: string | null
  earned: string | null
  busy: boolean
}

type Figure = "main" | "savings" | "earned"

type BootOrder = { figure?: { at: number; busy: boolean }; settled?: number }

test("savings: a recovered wallet climbs to its balances without jumping", async ({
  context,
  page,
}) => {
  test.setTimeout(1_800_000)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  const log = consoleLines(page)

  await onboard(page, suiteHandle("sv"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  await navigateTo(page, "Savings")
  const atClaims = [
    ...(await move(page, "in", "10", log)),
    ...(await move(page, "out", "4", log)),
    ...(await move(page, "in", "5", log)),
    ...(await move(page, "out", "2", log)),
  ]

  await navigateTo(page, "Accounts")
  const before = await watchFigures(page, BEFORE_WIPE_WATCH_MS)
  const mainBefore = last(before, "main")!
  const savingsBefore = last(before, "savings")!
  console.log(`--- before the wipe: main ${mainBefore} | savings ${savingsBefore}`)

  await wipeBrowserData(context, page)
  log.length = 0
  await page.addInitScript(recordBootOrder)
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)

  await navigateTo(page, "Accounts")
  const samples = await watchFigures(
    page,
    RECOVERY_WATCH_MS,
    signalledPolls
      ? async () =>
          (await page.evaluate(() => (window as { bootOrder?: BootOrder }).bootOrder?.settled)) !==
          undefined
      : undefined,
  )
  const boot = await page.evaluate(() => (window as { bootOrder?: BootOrder }).bootOrder)
  expect(boot?.figure?.busy, "the first figure did not show as syncing").toBe(true)
  expect(boot?.settled, "the balance never settled").toBeDefined()
  expect(boot!.figure!.at, "the figure waited for the balance to settle").toBeLessThan(
    boot!.settled!,
  )
  const found = [
    ...atClaims,
    ...report("Main after recovery", samples, "main", "landing", last(samples, "main")!, log),
    ...report("Savings after recovery", samples, "savings", "landing", savingsBefore, []),
    ...changedAfterSync(samples),
  ]
  expect(found).toEqual([])
  expect(last(samples, "main")).toBe(mainBefore)
  expect(amount(last(samples, "savings")!)).toBeGreaterThanOrEqual(amount(savingsBefore))
})

async function move(
  page: Page,
  direction: Direction,
  typed: string,
  log: string[],
): Promise<string[]> {
  const claimed = async () =>
    (await moves(page)).filter((m) => m.direction === direction && m.phase === "claimed").length
  const claimedBefore = await claimed()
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
  const requoted = sheet.locator(feesRose)
  for (let requotes = 0; ; requotes++) {
    await confirm.click()
    await expect(sheet.filter({ hasNot: feesRose })).toBeHidden({ timeout: 300_000 })
    if (!(await requoted.isVisible())) break
    expect(requotes, "the move's fees kept rising after each confirm").toBeLessThan(MAX_REQUOTES)
  }

  await navigateTo(page, "Accounts")
  const mine = pacedMiner()
  const samples = await watchFigures(page, CLAIM_WATCH_MS, async () => {
    await mine()
    return (await claimed()) > claimedBefore
  })
  await page.keyboard.press("Escape")
  const [to, from] =
    direction === "in" ? (["savings", "main"] as const) : (["main", "savings"] as const)
  const label = `the move ${direction} of ${typed}`
  const found = [
    ...report(`${to} through ${label}`, samples, to, "landing", last(samples, to)!, log),
    ...report(`${from} through ${label}`, samples, from, "leaving", last(samples, from)!, []),
  ]
  log.length = 0
  return found
}

const moves = (page: Page): Promise<StoredMove[]> => readAccountRecords<StoredMove>(page, "moves")

function readFigures(): Omit<Sample, "at"> {
  const text = (selector: string) =>
    document.querySelector<HTMLElement>(selector)?.innerText ?? null
  return {
    main: text('[data-testid="wallet-balance"]'),
    savings: text('[data-testid="savings-balance"]'),
    earned: null,
    busy: document.querySelector('[data-testid="portfolio-total"][aria-busy="true"]') !== null,
  }
}

async function watchFigures(
  page: Page,
  ms: number,
  until?: () => Promise<boolean>,
): Promise<Sample[]> {
  const samples: Sample[] = []
  const start = Date.now()
  let end = until ? Infinity : start + ms
  let checked = 0
  while (Date.now() < end) {
    if (Date.now() > start + CLAIM_TIMEOUT_MS) throw new Error("the move was never claimed")
    const figures = await page.evaluate(readFigures)
    samples.push({ at: Date.now() - start, ...figures })
    if (until && end === Infinity && Date.now() - checked >= UNTIL_CHECK_MS) {
      checked = Date.now()
      if (await until()) end = Date.now() + ms
    }
    await page.waitForTimeout(SAMPLE_MS)
  }
  return samples
}

function recordBootOrder() {
  const order: BootOrder = {}
  ;(window as { bootOrder?: BootOrder }).bootOrder = order
  const log = console.log
  console.log = (...args: unknown[]) => {
    if (order.settled === undefined && String(args[0]).includes("[boot] balance settled"))
      order.settled = performance.now()
    log(...args)
  }
  new MutationObserver((_, observer) => {
    const node = document.querySelector(
      '[data-testid="wallet-balance"], [data-testid="portfolio-total"]',
    )
    if (!node?.textContent || node.textContent === "--") return
    const busy = node.getAttribute("aria-busy") === "true"
    order.figure = { at: performance.now(), busy }
    observer.disconnect()
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
}

const last = (samples: Sample[], key: Figure) =>
  samples
    .map((s) => s[key])
    .filter((v): v is string => v !== null)
    .at(-1)

const amount = (figure: string) => Number.parseFloat(figure.replace(/[^0-9.-]/g, ""))

function problems(
  samples: Sample[],
  key: "main" | "savings",
  role: Role,
  ceiling: string,
): string[] {
  const out: string[] = []
  const max = Math.floor(amount(ceiling) * 100 + 1) / 100
  let prev: string | undefined
  for (const sample of samples) {
    const value = sample[key]
    if (value === null || value.includes("•")) continue
    if (prev !== undefined && role === "landing" && amount(value) < amount(prev))
      out.push(`${sample.at}ms ${key}: ${prev} -> ${value} (down)`)
    if (prev !== undefined && role === "leaving" && amount(value) > amount(prev))
      out.push(`${sample.at}ms ${key}: ${prev} -> ${value} (up)`)
    if (role === "landing" && amount(value) > max)
      out.push(`${sample.at}ms ${key}: ${value} above ${ceiling}`)
    prev = value
  }
  return out
}

function changedAfterSync(samples: Sample[]): string[] {
  const shown = (value: string | null) => value !== null && value !== "--" && !value.includes("•")
  const from = samples.findIndex((s) => !s.busy && shown(s.main) && shown(s.savings))
  if (from < 0) return ["the balance never stopped showing as syncing"]
  const cents = (figure: string | null) => figure?.replace(/(\.\d\d)\d+/, "$1") ?? null
  console.log(`--- syncing ended at ${samples[from].at}ms`)
  const out: string[] = []
  for (const key of ["main", "savings"] as const) {
    const settled = cents(samples[from][key])
    for (const sample of samples.slice(from + 1)) {
      const value = cents(sample[key])
      if (value !== null && value !== settled) {
        out.push(`${sample.at}ms ${key}: ${settled} -> ${value} after syncing ended`)
        break
      }
    }
  }
  return out
}

function changes(samples: Sample[], key: Figure): string[] {
  const out: string[] = []
  let prev: string | null | undefined
  for (const sample of samples) {
    const value = sample[key]
    if (prev !== undefined && value !== prev)
      out.push(`${sample.at}ms ${key}: ${prev ?? "hidden"} -> ${value ?? "hidden"}`)
    prev = value
  }
  return out
}

function consoleLines(page: Page): string[] {
  const lines: string[] = []
  const start = Date.now()
  page.on("console", (message) => {
    const line = message.text()
    if (
      /\[savings|\[runtime\]|\[transferEvents\]|\[boot\]|\[sipa/.test(
        line,
      )
    )
      lines.push(`${Date.now() - start}ms ${line}`)
  })
  return lines
}

function report(
  label: string,
  samples: Sample[],
  key: "main" | "savings",
  role: Role,
  ceiling: string,
  log: string[],
): string[] {
  const found = problems(samples, key, role, ceiling)
  console.log(`--- ${label} (held ${ceiling}): ${found.length} problems`)
  const cents = (figure: string | null) => figure?.replace(/(\.\d\d)\d+/, "$1") ?? null
  const shown = changes(
    samples.map((s) => ({ ...s, savings: cents(s.savings), earned: cents(s.earned) })),
    key,
  )
  for (const line of shown.slice(0, 80)) console.log(`  ${line}`)
  for (const line of changes(
    samples.map((s) => ({ ...s, earned: cents(s.earned) })),
    "earned",
  ).slice(0, 40))
    console.log(`  ${line}`)
  console.log(`--- console during ${label}`)
  for (const line of log) console.log(line)
  return found.map((problem) => `${label}: ${problem}`)
}
