import { memoryStore, type QueryState, type ExecutorTerms } from "@obsidion/front-core"
import * as actual from "../../../src/ui/withdraw/withdrawQuote"
import { fixtureState } from "./control"
import { EXECUTOR } from "./data"
export * from "../../../src/ui/withdraw/withdrawQuote"
const executor = memoryStore<QueryState<ExecutorTerms>>({
  status: "ready",
  value: EXECUTOR,
  refreshing: false,
}).readonly
// Priced on the demo's active deployment, so a capture reads no paylink's token.
export const useSwapSimulation: typeof actual.useSwapSimulation = (opts) =>
  actual.useSwapSimulation(fixtureState() ? { ...opts, sourceKey: "active", executor } : opts)
