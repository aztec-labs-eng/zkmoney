/** `{name}` is how the page names the contact. */
export const copy = {
  back: "Back",
  /** The ⋯ that opens Rename contact and Delete contact, as VoiceOver and TalkBack name it. */
  actions: "Contact options",
  rename: "Rename contact",
  remove: "Delete contact",
  send: "Send",
  ask: "Ask",
  unsaved: { title: "Not in your contacts", add: "Add contact", adding: "Adding…" },
  errors: {
    changed: "This tag's details changed. Search for it again to add it.",
    addFailed: "Couldn't add this contact. Try again.",
  },
  empty: { title: "No transactions yet", body: "Send or ask for money" },
  /** Under a disabled Ask. */
  noTag: "Asking needs a @tag, and this passkey carries none.",
  /** Over the chat once an ask reached them. `{tag}` is their tag, and `{amount}` dollars. */
  asked: "Asked @{tag} for {amount}",
  deleteConfirm: {
    title: "Delete {name}?",
    body: "This only removes them from your device.",
    keep: "Keep",
    delete: "Delete",
  },
}
