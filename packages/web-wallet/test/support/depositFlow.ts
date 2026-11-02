import { act } from "react"

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)

const press = (id: string) =>
  act(async () => {
    const el = byTestId(id)
    if (!el) throw new Error(`no [data-testid='${id}']`)
    el.click()
  })

/** A button inside the deposit flow's dialog, not on the landing under it. */
const flowButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>(".ww-deposit-sheet button"),
]

/** The deposit flow's method row that leads to the address. */
const addressMethod = () =>
  flowButtons().find((b) => b.querySelector("b")?.textContent?.startsWith("Deposit address"))

/** The method step's row that sends from a wallet. */
export const walletMethod = () =>
  flowButtons().find((b) => b.querySelector("b")?.textContent === "Connect wallet")

/**
 * Walks the deposit flow from wherever it stands to the method step and returns its wallet row:
 * on from the first step, back from the privacy step or a ready address sheet, and a waiting
 * sheet closed and the flow started again.
 */
export async function toWalletMethod() {
  for (let i = 0; i < 6 && !walletMethod(); i++) {
    // The landing stays under the flow's dialog; it starts the flow only when none is open.
    if (byTestId("deposit-new-address") && !document.querySelector(".ww-deposit-sheet")) {
      await press("deposit-new-address")
      continue
    }
    const sheet = depositAddressSheet()
    if (sheet && !sheet.querySelector("[aria-label='Back']")) {
      await act(async () => sheet.querySelector<HTMLElement>("[aria-label='Close']")!.click())
      continue
    }
    if (byTestId("deposit-select-continue")) {
      await press("deposit-select-continue")
      continue
    }
    const back = [...document.querySelectorAll<HTMLElement>("[aria-label='Back']")].at(-1)
    if (!back) break
    await act(async () => back.click())
  }
  return walletMethod()
}

/**
 * From the landing to the coin pick: the page's deposit flow at its first step, or the coin
 * step over Home past its privacy step. A step already passed is skipped.
 */
export async function toDepositCoinStep() {
  if (byTestId("deposit-new-address")) await press("deposit-new-address")
  if (!byTestId("deposit-coin-select") && byTestId("deposit-privacy-continue"))
    await press("deposit-privacy-continue")
}

/** Walks the deposit flow from wherever it stands to the address sheet for `symbol`. */
export async function openDepositSheet(symbol: string) {
  // From the method step the coin is already picked.
  const method = addressMethod()
  if (method) {
    await act(async () => method.click())
    return press("deposit-privacy-continue")
  }
  if (byTestId("deposit-new-address")) await press("deposit-new-address")
  if (!byTestId("deposit-coin-select") && byTestId("deposit-privacy-continue")) {
    await press("deposit-privacy-continue")
    // The page flow's privacy step is its last before the address.
    if (!byTestId("deposit-coin-select")) return
  }
  await press("deposit-coin-select")
  await press(`picker-${symbol}`)
  if (byTestId("deposit-coin-continue")) return press("deposit-coin-continue")
  // A pick in the flow's picker moves on to the method.
  if (!addressMethod()) await press("deposit-select-continue")
  await act(async () => {
    const row = addressMethod()
    if (!row) throw new Error("no deposit address method")
    row.click()
  })
  await press("deposit-privacy-continue")
}

const ADDRESS_TITLE =
  /^(Creating your address\.\.\.|Send \S+ to this address|Waiting for your \S+|.+ spotted)/

/** The address sheet: its own dialog over Home, or the deposit flow's current step on the page. */
export function depositAddressSheet(): HTMLElement | null {
  const own = document.querySelector<HTMLElement>("dialog[aria-label='Deposit address']")
  if (own) return own
  const steps = document.querySelectorAll<HTMLElement>(
    ".ww-modal.ww-deposit-sheet:not(.ww-bridge-sheet)",
  )
  return (
    [...steps].find((card) =>
      ADDRESS_TITLE.test(card.querySelector(".ww-deposit-sheet__head")?.textContent ?? ""),
    ) ?? null
  )
}
