import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountStorage,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * Savings moves never make a balance jump. A claimed move's funds show in its destination as it
 * leaves the funds on their way, so neither figure dips. A wallet with history on both accounts,
 * recovered in a browser with no storage, climbs to its balances and stays there: replayed deposits
 * and rebuilt moves may raise a figure while the fresh device catches up, but neither figure may
 * drop or overshoot where it settles.
 */
const DEPOSIT_TOKENS = 40n
const MOVES_KEY = "@obsidion/savings/moves"
const SAMPLE_MS = 100
const RECOVERY_WATCH_MS = Number(process.env.E2E_SAVINGS_RECOVERY_WATCH_MS ?? 150_000)
const CLAIM_WATCH_MS = 15_000
const CLAIM_TIMEOUT_MS = 900_000

type Direction = "in" | "out"
/** What a figure is doing in a watch: funds landing in it, or leaving it. */
type Role = "landing" | "leaving"

interface StoredMove {
  direction: Direction
  deposit?: { claimed: boolean }
}

interface Sample {
  at: number
  main: string | null
  savings: string | null
  earned: string | null
}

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
    // The move out burned the first move's deposited shares, so its deposit is spent on L2.
    ...(await move(page, "in", "5", log)),
  ]

  await page.getByRole("button", { name: "Select account" }).click()
  const before = await watchFigures(page, 20_000)
  const mainBefore = last(before, "main")!
  const savingsBefore = last(before, "savings")!
  console.log(`--- before the wipe: main ${mainBefore} | savings ${savingsBefore}`)

  await wipeBrowserData(context, page)
  log.length = 0
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, page.getByText(/^(Balance|Main account)$/i), 180_000)

  // The account menu lists both balances; it stays open until something outside it is pressed.
  await page.getByRole("button", { name: "Select account" }).click()
  const samples = await watchFigures(page, RECOVERY_WATCH_MS)
  const found = [
    ...atClaims,
    ...report("Main after recovery", samples, "main", "landing", last(samples, "main")!, log),
    ...report("Savings after recovery", samples, "savings", "landing", savingsBefore, []),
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
  const claimed = async () =>
    (await moves(page)).filter((m) => m.direction === direction && m.deposit?.claimed).length
  const claimedBefore = await claimed()
  await page
    .getByRole("button", { name: direction === "in" ? "Add to Savings" : "Move to Main Account" })
    .first()
    .click()
  const sheet = page.getByRole("dialog", { name: "Move funds" })
  await sheet.getByRole("textbox", { name: "Amount to move" }).fill(typed)
  await sheet.getByRole("button", { name: "Review" }).click()
  if (direction === "in")
    await sheet.getByLabel("Confirm you have read and accept the terms").check()
  const confirm = sheet.getByRole("button", { name: "Confirm move" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  // A fee that rises between review and send stops the move and shows the new fee; a person
  // confirms again. The sandbox's L1 gas moves enough for that to happen.
  const requoted = sheet.getByText(/^Fees went up since your review/)
  const outcome = await Promise.race(
    [
      sheet.waitFor({ state: "hidden", timeout: 300_000 }).then(() => "sent" as const),
      requoted.waitFor({ state: "visible", timeout: 300_000 }).then(() => "requoted" as const),
    ].map((p) => p.catch(() => "timeout" as const)),
  )
  if (outcome === "requoted") {
    await expect(confirm).toBeEnabled({ timeout: 120_000 })
    await confirm.click()
    await expect(sheet).toBeHidden({ timeout: 300_000 })
  } else {
    expect(outcome, "the move was neither sent nor re-quoted").toBe("sent")
  }

  // The relayer releases the burn and runs the escrow; the settle pass claims the deposit.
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

const moves = async (page: Page): Promise<StoredMove[]> =>
  Object.values((await readAccountStorage<Record<string, StoredMove>>(page, MOVES_KEY)) ?? {})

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
    const [main, savings, earned] = (await menu.count())
      ? await Promise.all([
          text(page, '[role="option"]:has-text("Main Account") strong'),
          text(page, '[role="option"]:has-text("Savings") strong'),
          text(page, ".ww-home__earned b"),
        ])
      : await Promise.all([
          text(page, '[data-testid="wallet-balance"]'),
          text(page, '[data-testid="savings-balance"]'),
          text(page, ".ww-home__earned b"),
        ])
    samples.push({ at: Date.now() - start, main, savings, earned })
    if (until && end === Infinity && Date.now() - checked >= 1_000) {
      checked = Date.now()
      if (await until()) end = Date.now() + ms
    }
    await page.waitForTimeout(SAMPLE_MS)
  }
  return samples
}

const last = (samples: Sample[], key: keyof Omit<Sample, "at">) =>
  samples
    .map((s) => s[key])
    .filter((v): v is string => v !== null)
    .at(-1)

/** The figure as a number: its cents and the ticking digits after them are one decimal. */
const amount = (figure: string) => Number.parseFloat(figure.replace(/[^0-9.-]/g, ""))

/**
 * Where `key` breaks its role: funds `landing` may only climb, to `ceiling` at most (a whole cent
 * above it allows the ticking digits); funds `leaving` may only fall.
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
    if (prev !== undefined && role === "leaving" && amount(value) > amount(prev))
      out.push(`${sample.at}ms ${key}: ${prev} -> ${value} (up)`)
    if (role === "landing" && amount(value) > max)
      out.push(`${sample.at}ms ${key}: ${value} above ${ceiling}`)
    prev = value
  }
  return out
}

/** Every change of a figure, for the log. */
function changes(samples: Sample[], key: keyof Omit<Sample, "at">): string[] {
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
      /\[savings|\[WalletSyncCoordinator\]|\[TransferScannerMount\]|\[TransferEventScanner\]|\[bootPriority\]|\[sipa/.test(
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
