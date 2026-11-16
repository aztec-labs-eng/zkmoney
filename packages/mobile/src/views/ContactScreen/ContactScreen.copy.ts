/** `{name}` is how the page names the contact, and `{tag}` their tag. */
export const copy = {
  back: "Back",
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
  /** The app can only send to a contact, so the web's "Send or request funds" names the one. */
  empty: { title: "No transactions yet", body: "Send funds" },
  renameForm: {
    name: "Name",
    placeholder: "Contact name",
    blankTag: "Leave blank to show @{tag} instead.",
    cancel: "Cancel",
    save: "Save",
    saving: "Saving…",
  },
  deleteConfirm: {
    title: "Delete {name}?",
    body: "This only removes them from your device.",
    keep: "Keep",
    delete: "Delete",
  },
}
