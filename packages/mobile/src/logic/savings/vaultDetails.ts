import type { EngineSavingsLine } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"
import { copy } from "./vaultDetails.copy.ts"

/** A line of a vault's details: what it says, and the profile's words for it. */
export interface VaultFact {
  label: string
  value: string
}

/**
 * What the web's Vault details says of a vault, in its order: where its yield comes from, when
 * money can move back, followed by how long a move takes once `moveEta` is read, and its risk. None
 * without the profile's words.
 */
export function vaultFacts(
  { yieldFrom, moveBack, risk }: Pick<EngineSavingsLine, "yieldFrom" | "moveBack" | "risk">,
  moveEta: string | undefined,
): VaultFact[] {
  if (yieldFrom === undefined || moveBack === undefined || risk === undefined) return []
  return [
    { label: copy.fact.yieldFrom, value: yieldFrom },
    {
      label: copy.fact.moveBack,
      value: moveEta ? fill(copy.moveBack, { when: moveBack, eta: moveEta }) : moveBack,
    },
    { label: copy.fact.risk, value: risk },
  ]
}
