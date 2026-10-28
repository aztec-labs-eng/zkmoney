import * as actual from "../../../src/features/savings/savingsGateway"
import { potsState } from "./pots"
export * from "../../../src/features/savings/savingsGateway"

/** A pots capture shows a fixed savings rate; the real one is an L1 read. */
export const useLiveSavingsApy: typeof actual.useLiveSavingsApy = () =>
  potsState() ? { settled: true, apy: 0.045 } : actual.useLiveSavingsApy()
export const prefetchLiveSavingsApy: typeof actual.prefetchLiveSavingsApy = () => {
  if (!potsState()) actual.prefetchLiveSavingsApy()
}
