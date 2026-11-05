import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"
import { readAccountRecords } from "./browser"

export type Direction = "in" | "out"

/** Where a kind of holding is moved: Savings holds yield holdings, Invest spot ones. */
export interface MoveSurface {
  tab: string
  add: string
  withdraw: string
  selector: string
  /** The list of what each holding holds. */
  holdings: string
}

export const SURFACES = {
  yield: {
    tab: "Savings",
    add: "Add to Savings",
    withdraw: "Move to Main Account",
    selector: "Savings vault",
    holdings: "Savings by position",
  },
  spot: {
    tab: "Invest",
    add: "Invest funds",
    withdraw: "Withdraw",
    selector: "Asset",
    holdings: "Your assets",
  },
} as const satisfies Record<string, MoveSurface>

/** The fields a spec reads off a stored move (`acct/moves`). */
export interface StoredMove {
  id: string
  featureId: string
  direction: Direction
  phase: string
  failure?: unknown
}

export const storedMoves = (page: Page) => readAccountRecords<StoredMove>(page, "moves")

/** The account's claimed moves in `direction`; throws on a failed move, with its failure. */
export async function claimedMoves(page: Page, direction: Direction) {
  const moves = await storedMoves(page)
  const failed = moves.find((m) => m.phase === "failed")
  if (failed) throw new Error(`move ${failed.id} failed: ${JSON.stringify(failed.failure)}`)
  return moves.filter((m) => m.direction === direction && m.phase === "claimed")
}

/**
 * Opens the move sheet from the screen's own button: the nav has items of the same name, such as
 * "Withdraw", outside `main`.
 */
async function openSheet(page: Page, direction: Direction, surface: MoveSurface) {
  const name = direction === "in" ? surface.add : surface.withdraw
  await page.getByRole("main").getByRole("button", { name }).first().click()
}

/**
 * Sends a move from the Savings view's sheet, into or out of `vault` (a selector option's name;
 * the sheet's default without one). Returns the holding the sheet moved, or null when it listed
 * only one and showed no selector.
 */
export async function sendMove(
  page: Page,
  direction: Direction,
  typed: string,
  vault?: string,
  surface: MoveSurface = SURFACES.yield,
): Promise<string | null> {
  await openSheet(page, direction, surface)
  const sheet = page.getByRole("dialog", { name: "Move funds" })
  const selector = sheet.getByLabel(surface.selector)
  if (vault) await selector.selectOption({ label: vault })
  const picked = (await selector.count())
    ? await selector.evaluate((s: HTMLSelectElement) => s.selectedOptions[0]?.text ?? null)
    : null
  await sheet.getByRole("textbox", { name: "Amount to move" }).fill(typed)
  await sheet.getByRole("button", { name: "Review" }).click()
  if (direction === "in")
    await sheet.getByLabel("Confirm you have read and accept the terms").check()
  const confirm = sheet.getByRole("button", { name: "Confirm move" })
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()
  // An error modal leaves the sheet open but inert, which reads as hidden.
  await expect(sheet).toBeHidden({ timeout: 300_000 })
  const error = page.getByRole("alertdialog")
  if (await error.isVisible()) throw new Error(`the move failed: ${await error.innerText()}`)
  return picked
}

/** The options the sheet's selector lists for `direction`, the sheet closed again. */
export async function listedVaults(
  page: Page,
  direction: Direction,
  surface: MoveSurface = SURFACES.yield,
): Promise<string[]> {
  await openSheet(page, direction, surface)
  const sheet = page.getByRole("dialog", { name: "Move funds" })
  await expect(sheet).toBeVisible()
  const selector = sheet.getByLabel(surface.selector)
  const names = (await selector.count()) ? await selector.locator("option").allInnerTexts() : []
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toBeHidden()
  return names
}
