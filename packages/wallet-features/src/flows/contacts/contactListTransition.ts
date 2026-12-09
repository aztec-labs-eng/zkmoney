/** The contacts list's state: the tags among its L2 contacts still on a retired rollup. */

export interface ContactListState {
  notUpgraded: ReadonlySet<string>
}

export type ContactListEvent = { type: "read"; notUpgraded: readonly string[] }

export function contactListTransition(s: ContactListState, e: ContactListEvent): ContactListState {
  switch (e.type) {
    case "read":
      return { ...s, notUpgraded: new Set(e.notUpgraded) }
  }
}
