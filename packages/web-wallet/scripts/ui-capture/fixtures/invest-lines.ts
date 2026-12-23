import * as actual from "../../../../wallet-features/src/flows/withdraw/useInvestLines"
import { investFixture, investLine } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/withdraw/useInvestLines"

/** The From picker's investing assets under the invest fixture, with no deployment to read. */
export const useInvestLines: typeof actual.useInvestLines = (session) => {
  const read = actual.useInvestLines(session)
  const kind = investFixture()
  return kind ? investLine(kind).lines : read
}
