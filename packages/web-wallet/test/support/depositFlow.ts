import { act } from "react"

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)

const press = (id: string) =>
  act(async () => {
    const el = byTestId(id)
    if (!el) throw new Error(`no [data-testid='${id}']`)
    el.click()
  })

/** The deposit flow's method row that leads to the address. */
const addressMethod = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.querySelector("b")?.textContent?.startsWith("Deposit address"),
  )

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
