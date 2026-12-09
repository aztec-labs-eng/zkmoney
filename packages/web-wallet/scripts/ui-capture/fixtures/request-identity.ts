import type { ChainIdentity } from "@obsidion/core/types"
import * as actual from "../../../src/session/chainIdentity"
import { fixtureState, pause } from "./control"
import { ROLLUP } from "./data"
export * from "../../../src/session/chainIdentity"
/** No node or L1 read while a fixture is active: the fixture answers the identity itself. */
export const identityReads: typeof actual.identityReads = (...args) =>
  fixtureState()
    ? (new Promise(() => {}) as ReturnType<typeof actual.identityReads>)
    : actual.identityReads(...args)
/** The real identity read, with only the pay page's rollup answered while a fixture is active. */
export const verifiedIdentity: typeof actual.verifiedIdentity = async (...args) => {
  if (!fixtureState()) return actual.verifiedIdentity(...args)
  if (fixtureState() === "loading") await new Promise(() => {})
  await pause(300)
  if (new URLSearchParams(location.search).get("networkFixture") === "unavailable")
    throw new Error("Capture network lookup is unavailable")
  return { rollupAddress: ROLLUP } as ChainIdentity
}
