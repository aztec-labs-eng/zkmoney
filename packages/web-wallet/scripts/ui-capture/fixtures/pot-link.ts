import * as actual from "../../../src/features/paylink/splitLink"
import { encodePaylinkInline } from "@obsidion/sdk"
import { executedHashes, potFixture, potFixtureByRoster, potsState, SAVINGS_TOKEN } from "./pots"
import { pause } from "./control"
export * from "../../../src/features/paylink/splitLink"

/** The seeded pot behind a fragment; a pots capture reads no chain. */
function seeded(fragment: string) {
  const pot = potFixture(fragment)
  if (!pot) throw new Error("Unmocked pot read in a UI capture")
  return pot
}

export const splitLinkStatus: typeof actual.splitLinkStatus = async (deps, fragment) => {
  if (!potsState()) return actual.splitLinkStatus(deps, fragment)
  const pot = seeded(fragment)
  return { params: pot.params, status: pot.status }
}
export const executedPotProposals: typeof actual.executedPotProposals = async (
  deps,
  fragment,
  hashes,
) => {
  if (!potsState()) return actual.executedPotProposals(deps, fragment, hashes)
  const run = executedHashes(seeded(fragment))
  return new Set(hashes.map((h) => h.toLowerCase()).filter((h) => run.has(h)))
}
export const potJoinedSlots: typeof actual.potJoinedSlots = async (fragment) => {
  if (!potsState()) return actual.potJoinedSlots(fragment)
  return seeded(fragment).params.members!.map((_, i) => i)
}
export const syncPotJoin: typeof actual.syncPotJoin = async (deps, fragment) => {
  if (!potsState()) return actual.syncPotJoin(deps, fragment)
}
export const ownPotKeyMatches: typeof actual.ownPotKeyMatches = async (params, memberIndex) => {
  if (!potsState()) return actual.ownPotKeyMatches(params, memberIndex)
  return memberIndex >= 0
}
export const potSavingsToken: typeof actual.potSavingsToken = async () => {
  if (!potsState()) return actual.potSavingsToken()
  return SAVINGS_TOKEN
}
/** Shares redeem one for one, so a pot's share count is its savings value. */
export const potSavingsValue: typeof actual.potSavingsValue = async (shares) => {
  if (!potsState()) return actual.potSavingsValue(shares)
  return { value: shares, apy: 0.045 }
}
/** Hands back the seeded pot with the same roster, as if it had just been minted. */
export const createSplitLink: typeof actual.createSplitLink = async (
  deps,
  roster,
  settings,
  onStage,
) => {
  if (!potsState()) return actual.createSplitLink(deps, roster, settings, onStage)
  onStage?.("building")
  await pause()
  const pot = potFixtureByRoster(roster.memberTags)
  if (!pot) throw new Error(`No seeded pot for ${roster.memberTags.join(", ")}`)
  onStage?.("submitting")
  const fragment = encodePaylinkInline(pot.params)
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: "0",
    status: "unclaimed",
    flavor: "split",
  }
}
