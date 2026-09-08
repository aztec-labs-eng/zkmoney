import * as actual from "../../../src/features/withdraw/withdrawQuote"
import { fixtureState, pause } from "./control"
export * from "../../../src/features/withdraw/withdrawQuote"
const requestQuote: actual.RequestWithdrawalQuote = async (output, amount) => {
  const state = new URLSearchParams(location.search).get("quoteFixture") ?? "ready"
  if (!["ready", "loading", "unavailable"].includes(state)) throw new Error(`Unknown quote fixture: ${state}`)
  if (state === "loading") await new Promise<void>(() => {})
  await pause()
  if (state === "unavailable") throw new Error("Capture quote unavailable")
  return { amountOut: output === "ETH" ? amount / 2500n : amount / 10n ** 12n, decimals: output === "ETH" ? 18 : 6 }
}
export const useWithdrawalQuote: typeof actual.useWithdrawalQuote = (opts) =>
  actual.useWithdrawalQuote(fixtureState() ? { ...opts, requestQuote } : opts)
