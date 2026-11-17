import { memoryStore } from "@obsidion/front-core"
import type * as actual from "@obsidion/front-core"
import { useSession } from "../../../src/session/session"
import * as contexts from "./contexts"
import { fixtureState } from "./control"
import { ROLLUP } from "./data"
export * from "./contexts"

const rollup = memoryStore<string | undefined>(ROLLUP).readonly
/**
 * The contexts, with the page's rollup read as the built wallet's: demo mode builds no wallet, so
 * the page's own store never names one. Only the paylink hooks read through this.
 */
export const useStore = ((
  store: actual.ReadonlyStore<unknown>,
  select?: (v: unknown) => unknown,
) => {
  const { networkId } = useSession().page
  const read = fixtureState() && store === networkId ? rollup : store
  return select ? contexts.useStore(read, select) : contexts.useStore(read)
}) as typeof actual.useStore
