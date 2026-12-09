import { copy as contactCopy } from "../ContactScreen/ContactScreen.copy"
import { copy as sendCopy } from "../SendScreen/SendScreen.copy"

export const copy = {
  title: "Ask for money",
  back: "Back",
  search: sendCopy.search,
  clear: sendCopy.clear,
  recent: "Recent",
  empty: sendCopy.empty,
  /** In place of the search, for an account whose passkey carries no @tag. */
  noTag: contactCopy.noTag,
  /** The row at the foot, for someone without a @tag. */
  notOn: { title: "Not on zk.money?", line: "Share a request link instead" },
}
