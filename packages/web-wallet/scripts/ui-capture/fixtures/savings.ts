import * as actual from "../../../src/features/savings/savingsGateway"
import { SAVINGS_APY, savingsFixture } from "./savings-fixture"
export * from "../../../src/features/savings/savingsGateway"

/** The fixture's Savings is available without a sUSDS deployment in the capture profile. */
export const useSavingsAvailable: typeof actual.useSavingsAvailable = () =>
  actual.useSavingsAvailable() || savingsFixture()

/** The landing's rate without the L1 read the capture guard blocks. */
export const useLiveSavingsApy: typeof actual.useLiveSavingsApy = () =>
  // Latched for the page, so the hook order holds across renders.
  savingsFixture() ? { settled: true, apy: SAVINGS_APY } : actual.useLiveSavingsApy()
