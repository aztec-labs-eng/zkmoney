import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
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

type Direction = "in" | "out"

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

  await navigateTo(page, "Home")
  const mainBefore = last(await watchFigures(page, 20_000), "main")!
  console.log(`--- before the wipe: main ${mainBefore}`)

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
    ...report("Main after recovery", samples, "main", last(samples, "main")!, log),
    ...report("Savings after recovery", samples, "savings", last(samples, "savings")!, []),
  ]
  expect(found).toEqual([])
  expect(last(samples, "main")).toBe(mainBefore)
})

/**
 * Runs a move from the Savings view's sheet, waits until its deposit is claimed, and watches both
 * balances through the claim. Returns what dropped.
 */
async function move(
  page: Page,
  direction: Direction,
  amount: string,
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
  await sheet.getByRole("textbox", { name: "Amount to move" }).fill(amount)
  await sheet.getByRole("button", { name: "Review" }).click()
  if (direction === "in")
    await sheet.getByLabel("Confirm you have read and accept the terms").check()
  const confirm = sheet.getByRole("button", { name: "Confirm move" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  await expect(sheet).toBeHidden({ timeout: 300_000 })

  // The relayer releases the burn and runs the escrow; the settle pass claims the deposit.
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        return claimed()
      },
      { ...CHAIN_READ_POLL, timeout: 900_000 },
    )
    .toBeGreaterThan(claimedBefore)

  const menu = page.getByRole("button", { name: "Select account" })
  await menu.click()
  const samples = await watchFigures(page, CLAIM_WATCH_MS)
  await page.keyboard.press("Escape")
  const label = `the move ${direction} of ${amount}`
  const found = [
    ...report(`Main through ${label}`, samples, "main", last(samples, "main")!, log),
    ...report(`Savings through ${label}`, samples, "savings", last(samples, "savings")!, []),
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

/** What Home shows, every {@link SAMPLE_MS}; a figure not on screen reads null. */
async function watchFigures(page: Page, ms: number): Promise<Sample[]> {
  const samples: Sample[] = []
  const start = Date.now()
  while (Date.now() - start < ms) {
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

/** Each drop of `key`, and each figure above `ceiling`. A whole-cent ceiling allows the ticking digits. */
function problems(samples: Sample[], key: "main" | "savings", ceiling: string): string[] {
  const out: string[] = []
  const max = Math.floor(amount(ceiling) * 100 + 1) / 100
  let prev: string | undefined
  for (const sample of samples) {
    const value = sample[key]
    if (value === null || value.includes("•")) continue
    if (prev !== undefined && amount(value) < amount(prev))
      out.push(`${sample.at}ms ${key}: ${prev} -> ${value} (down)`)
    if (amount(value) > max) out.push(`${sample.at}ms ${key}: ${value} above ${ceiling}`)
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
  ceiling: string,
  log: string[],
): string[] {
  const found = problems(samples, key, ceiling)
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
