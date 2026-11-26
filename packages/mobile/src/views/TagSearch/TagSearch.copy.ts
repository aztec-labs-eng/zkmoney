/** `{tag}` is a tag without its @. */
export const copy = {
  label: "Search @tag",
  placeholder: "Search",
  /** Contacts' own field. */
  placeholderAlone: "Search @tag",
  lookingUp: "Looking up…",
  found: { subtitle: "zk.money", aside: "Not a contact", open: "Open @{tag}" },
  notFound: { title: "User not found", lead: "To find a user type full @tag" },
  // Proposed copy, pending review: the web wallet's words for a payee who has not upgraded.
  notUpgraded: {
    title: "@{tag} hasn't upgraded yet",
    lead: "You can send or request funds once they upgrade.",
  },
  all: { title: "See all contacts", subtitle: "Your contacts list" },
}
