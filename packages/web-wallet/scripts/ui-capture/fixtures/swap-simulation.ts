import { memoryStore, type QueryState } from "@obsidion/front-core"
import { DEMO_WITHDRAWAL_FEE, DEMO_WITHDRAWAL_FEE_BENEFICIARY } from "../../../src/dev/fakeL1Rpc"
import type { ExecutorTerms } from "../../../src/features/withdraw/routeQuote"
import * as actual from "../../../src/features/withdraw/withdrawQuote"
import { fixtureState } from "./control"
export * from "../../../src/features/withdraw/withdrawQuote"
const executor = memoryStore<QueryState<ExecutorTerms>>({
  status: "ready",
  value: { fee: DEMO_WITHDRAWAL_FEE, beneficiary: DEMO_WITHDRAWAL_FEE_BENEFICIARY },
  refreshing: false,
}).readonly
// Priced on the demo's active deployment, so a capture reads no paylink's token.
export const useSwapSimulation: typeof actual.useSwapSimulation = (opts) =>
  actual.useSwapSimulation(fixtureState() ? { ...opts, sourceKey: "active", executor } : opts)
