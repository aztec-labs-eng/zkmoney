import { normalizeTag } from "@obsidion/front-core"
import type { NameAvailability } from "../../registration/nameAvailability"

/** The name typed in place of `tag`: its folded form, and whether it is another name. */
export function nameChoice(typed: string, tag: string) {
  const name = normalizeTag(typed)
  return { name, fresh: name !== null && name !== tag }
}

/** Another name the availability check settled as free. */
export function nameClaimable(
  fresh: boolean,
  check: { status: NameAvailability; checking: boolean },
): boolean {
  return fresh && !check.checking && check.status === "available"
}

/** Home keeps a paid tag at the pick, open to the past-user claim, until it is registered. */
export function confirmsAtPick(route: "invite" | "past-user" | "pay", pathname: string): boolean {
  return route === "pay" && pathname === "/deposit"
}
