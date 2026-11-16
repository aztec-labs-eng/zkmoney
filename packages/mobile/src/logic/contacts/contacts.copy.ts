/** How the contact screens name people and transfers, as the web wallet's do. `{tag}` is a tag. */
export const copy = {
  /** A contact the user has not renamed: their tag over the domain. */
  handle: "@{tag}",
  domain: "zk.money",
  dotDomain: ".zk.money",
  /** A renamed contact's tag, under their name. */
  fullTag: "@{tag}.zk.money",
  /** The user's own avatar in a chat, when their passkey carries no tag. */
  me: "me",
  chat: {
    sent: "Sent",
    received: "Received",
    pending: "Pending",
    failed: "Failed",
    open: "Transaction details",
  },
}
