// Subpath-import shim: every existing caller that imports from this exact
// path (notably the `vi.mock("@obsidion/front-core/.../TransactionService")`
// in `packages/front-core/test/hooks/useFaucet.test.ts:11`) keeps resolving.
// Deprecated; Phase N+2 removes this shim once those callers migrate to
// `TxLifecycleService`.
export { TxLifecycleService as TransactionService } from "./TxLifecycleService"
