import type { ChainIdentity } from "@obsidion/core/types"
import * as actual from "../../../src/session/chainIdentity"
import { fixtureState, pause } from "./control"
import { ROLLUP } from "./data"
export * from "../../../src/session/chainIdentity"
export const identityReads: typeof actual.identityReads = (...args) =>
  fixtureState()
    ? (new Promise(() => {}) as ReturnType<typeof actual.identityReads>)
    : actual.identityReads(...args)
export const verifiedIdentity: typeof actual.verifiedIdentity = async (...args) => {
  if (!fixtureState()) return actual.verifiedIdentity(...args)
  if (fixtureState() === "loading") await new Promise(() => {})
  await pause(300)
  if (new URLSearchParams(location.search).get("networkFixture") === "unavailable")
    throw new Error("Capture network lookup is unavailable")
  return { rollupAddress: ROLLUP } as ChainIdentity
}
