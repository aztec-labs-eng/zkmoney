import { shortAddr } from "../../../src/ui/format"
import type * as actual from "../../../src/features/pots/usePotName"

export * from "../../../src/features/pots/usePotName"

/** Captures have no Registry to check a tag against: every claimed tag shows. */
export const usePotName: typeof actual.usePotName = (account, me, tag) =>
  me && account.toLowerCase() === me.toLowerCase() ? "You" : tag ? `@${tag}` : shortAddr(account)
