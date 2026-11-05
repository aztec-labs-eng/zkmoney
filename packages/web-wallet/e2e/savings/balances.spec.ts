import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { claimedMoves, sendMove } from "../support/savings"
import type { Direction } from "../support/savings"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * Savings moves never make a balance jump. A claimed move's funds show in its destination as it
 * leaves the funds on their way, so neither figure dips. A wallet with history on both accounts,
 * recovered in a browser with no storage, climbs to its balances and stays there: replayed deposits
 * and rebuilt moves may raise a figure while the balance shows as syncing, but neither figure may
 * drop or overshoot where it settles, nor change once the syncing ends. The moves go through the
 * sheet's default position.
 */
const DEPOSIT_TOKENS = 40n
const SAMPLE_MS = 100
const RECOVERY_WATCH_MS = Number(process.env.E2E_SAVINGS_RECOVERY_WATCH_MS ?? 150_000)
const CLAIM_WATCH_MS = 15_000
const CLAIM_TIMEOUT_MS = 900_000
/** What a figure is doing in a watch: funds landing in it, or leaving it. */
type Role = "landing" | "leaving"

interface Sample {
  at: number
  main: string | null
  savings: string | null
  /** The balance shows as syncing. */
  busy: boolean
}

type Figure = "main" | "savings"

/** Page-clock times: Home's first figure of Main, whether it showed as syncing, and the settle. */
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

  await page.getByRole("button", { name: "Select account" }).click()
  const before = await watchFigures(page, 20_000)
  const mainBefore = last(before, "main")!
  const savingsBefore = last(before, "savings")!
  console.log(`--- before the wipe: main ${mainBefore} | savings ${savingsBefore}`)

  await wipeBrowserData(context, page)
  log.length = 0
  await page.addInitScript(recordBootOrder)
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, page.getByText(/^(Balance|Main account)$/i), 180_000)

  // The account menu lists both balances; it stays open until something outside it is pressed.
  await page.getByRole("button", { name: "Select account" }).click()
  const samples = await watchFigures(page, RECOVERY_WATCH_MS)
  // Balance first: the figure shows from the first notes read, as syncing, before the balance settles.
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
  // Savings comes back whole; its shares may only have earned since.
  expect(amount(last(samples, "savings")!)).toBeGreaterThanOrEqual(amount(savingsBefore))
})

/**
 * Runs a move from the Savings view's sheet and watches both balances from the burn until a while
 * after its deposit is claimed: the source only falls, the funds' destination only climbs, to where
 * it settles. Returns what broke that.
 */
async function move(
  page: Page,
  direction: Direction,
  typed: string,
  log: string[],
): Promise<string[]> {
  const claimed = async () => (await claimedMoves(page, direction)).length
  const claimedBefore = await claimed()
  await sendMove(page, direction, typed)

  // The relayer releases the burn and runs the route; the settle pass claims the deposit.
  await page.getByRole("button", { name: "Select account" }).click()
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

const text = async (page: Page, selector: string): Promise<string | null> => {
  const node = page.locator(selector).first()
  return (await node.count()) ? await node.innerText().catch(() => null) : null
}

/**
 * What Home shows, every {@link SAMPLE_MS}, for `ms`; with `until`, from now until `ms` after it
 * holds, checked about once a second. A figure not on screen reads null.
 */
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
    const menu = page.getByRole("listbox", { name: "Accounts" })
    const [main, savings] = (await menu.count())
      ? await Promise.all([
          text(page, '[role="option"]:has-text("Main Account") strong'),
          text(page, '[role="option"]:has-text("Savings") strong'),
        ])
      : await Promise.all([
          text(page, '[data-testid="wallet-balance"]'),
          text(page, '[data-testid="savings-balance"]'),
        ])
    const busy = (await page.locator('.ww-home__balance-value[aria-busy="true"]').count()) > 0
    samples.push({ at: Date.now() - start, main, savings, busy })
    if (until && end === Infinity && Date.now() - checked >= 1_000) {
      checked = Date.now()
      if (await until()) end = Date.now() + ms
    }
    await page.waitForTimeout(SAMPLE_MS)
  }
  return samples
}

/** Runs in the page: stamps the first DOM change that shows Main's figure, and the settle log. */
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
    const node = document.querySelector('[data-testid="wallet-balance"]')
    if (!node?.textContent || node.textContent === "—") return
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

/** The figure as a number: its cents and the ticking digits after them are one decimal. */
const amount = (figure: string) => Number.parseFloat(figure.replace(/[^0-9.-]/g, ""))
const wholeCents = (figure: string) => Math.floor(amount(figure) * 100 + 1e-6)

/**
 * Where `key` breaks its role: funds `landing` may only climb, to `ceiling` at most; funds `leaving`
 * may only fall. A whole cent either way allows the yield, which a re-priced share rounds to a cent.
 */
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
    if (prev !== undefined && role === "leaving" && wholeCents(value) > wholeCents(prev) + 1)
      out.push(`${sample.at}ms ${key}: ${prev} -> ${value} (up)`)
    if (role === "landing" && amount(value) > max)
      out.push(`${sample.at}ms ${key}: ${value} above ${ceiling}`)
    prev = value
  }
  return out
}

/**
 * Where a figure changed once the balance stopped showing as syncing, from the first sample with
 * both figures shown; "—" is a figure Home holds back until it is known. Savings is compared in
 * whole cents, past its ticking digits.
 */
function changedAfterSync(samples: Sample[]): string[] {
  const shown = (value: string | null) => value !== null && value !== "—" && !value.includes("•")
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

/** Every change of a figure, for the log. */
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
      /\[savings|\[holdings|\[WalletSyncCoordinator\]|\[runtime\]|\[TransferEventScanner\]|\[boot\]|\[sipa/.test(
        line,
      )
    )
      lines.push(`${Date.now() - start}ms ${line}`)
  })
  return lines
}

/** Prints what the watch saw; returns the problems, each prefixed with the watch's label. */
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
  // Ticking digits change every sample; only whole-cent changes are worth printing.
  const cents = (figure: string | null) => figure?.replace(/(\.\d\d)\d+/, "$1") ?? null
  const shown = changes(
    samples.map((s) => ({ ...s, savings: cents(s.savings) })),
    key,
  )
  for (const line of shown.slice(0, 80)) console.log(`  ${line}`)
  console.log(`--- console during ${label}`)
  for (const line of log) console.log(line)
  return found.map((problem) => `${label}: ${problem}`)
}
