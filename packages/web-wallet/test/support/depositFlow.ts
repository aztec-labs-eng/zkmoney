import { act } from "react"

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)

const press = (id: string) =>
  act(async () => {
    const el = byTestId(id)
    if (!el) throw new Error(`no [data-testid='${id}']`)
    el.click()
  })

/** From the landing or the privacy step to the coin step; a step already passed is skipped. */
export async function toDepositCoinStep() {
  if (byTestId("deposit-show-address")) await press("deposit-show-address")
  if (byTestId("deposit-privacy-agree")) {
    await press("deposit-privacy-agree")
    await press("deposit-privacy-continue")
  }
}

/** Walks the deposit flow from wherever it stands to the address sheet for `symbol`. */
export async function openDepositSheet(symbol: string) {
  await toDepositCoinStep()
  await press("deposit-coin-select")
  await press(`picker-${symbol}`)
  await press("deposit-coin-continue")
}
