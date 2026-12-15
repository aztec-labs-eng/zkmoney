/** `{tag}` is a tag without its @. */
export const copy = {
  label: "Search @tag",
  placeholder: "Search @tag",
  lookingUp: "Looking up…",
  found: { subtitle: "zk.money", aside: "Not a contact", open: "Open @{tag}" },
  notFound: {
    title: "No one found with @{tag}",
    lead: "Check the spelling, since a @tag must match exactly.",
  },
  // Proposed copy, pending review: the web wallet's words for a payee who has not upgraded.
  notUpgraded: {
    title: "@{tag} hasn't upgraded yet",
    lead: "You can send or request funds once they upgrade.",
  },
}
