/** `{name}` is how the page names the contact. */
export const copy = {
  back: "Back",
  /** The ⋯ that opens Rename contact and Delete contact, as VoiceOver and TalkBack name it. */
  actions: "Contact options",
  rename: "Rename contact",
  remove: "Delete contact",
  send: "Send",
  request: "Request",
  unsaved: { title: "Not in your contacts", add: "Add contact", adding: "Adding…" },
  errors: {
    changed: "This tag's details changed. Search for it again to add it.",
    addFailed: "Couldn't add this contact. Try again.",
  },
  empty: { title: "No transactions yet", body: "Send or request money" },
  /** Under a disabled Request, as Receive says it. */
  noTag: "Requests need a @tag, and this passkey carries none.",
  /** Over the chat once a request reached them. `{tag}` is their tag, and `{amount}` dollars. */
  requested: "Requested {amount} from @{tag}",
  deleteConfirm: {
    title: "Delete {name}?",
    body: "This only removes them from your device.",
    keep: "Keep",
    delete: "Delete",
  },
}
