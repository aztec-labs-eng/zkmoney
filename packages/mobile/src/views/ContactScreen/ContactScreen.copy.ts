/** `{name}` is how the page names the contact, and `{tag}` their tag. */
export const copy = {
  back: "Back",
  /** The ⋯ that opens Rename contact and Delete contact, as VoiceOver and TalkBack name it. */
  actions: "Contact options",
  rename: "Rename contact",
  remove: "Delete contact",
  send: "Send",
  unsaved: { title: "Not in your contacts", add: "Add contact", adding: "Adding…" },
  errors: {
    changed: "This tag's details changed. Search for it again to add it.",
    addFailed: "Couldn't add this contact. Try again.",
    aliasIsAddress: "Use a name, not an address.",
    aliasTaken: "Another contact already has this name.",
  },
  renameForm: {
    placeholder: "Contact name",
    blankTag: "Leave blank to show @{tag} instead.",
  },
  deleteConfirm: {
    title: "Delete {name}?",
    body: "This only removes them from your device.",
    keep: "Keep",
    delete: "Delete",
  },
}
