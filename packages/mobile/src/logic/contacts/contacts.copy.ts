/** How the contact and wallet screens name people and payments, as the web wallet's do. `{tag}` is a tag. */
export const copy = {
  /** A contact the user has not renamed: their tag over the domain. */
  handle: "@{tag}",
  domain: "zk.money",
  dotDomain: ".zk.money",
  /** A renamed contact's tag, under their name. */
  fullTag: "@{tag}.zk.money",
  /** The user's own avatar in a chat, when their passkey carries no tag. */
  me: "me",
  /**
   * Who sent the requests from people who aren't contacts, under the entry to them, in the web's
   * words. `{first}` and `{second}` are @tags, `{more}` how many others.
   */
  requesters: {
    one: "{first} asked you for money.",
    two: "{first} and {second} asked you for money.",
    more: "{first}, {second} and {more} more asked you for money.",
  },
  /** The pill on an open request someone sent the user, where the page's words say "You owe". */
  requested: "Requested",
  /** A wallet page's payments. A contact's chat takes the web's words from the page. */
  chat: {
    sent: "Sent",
    received: "Received",
    pending: "Pending",
    failed: "Failed",
    open: "Transaction details",
  },
}
