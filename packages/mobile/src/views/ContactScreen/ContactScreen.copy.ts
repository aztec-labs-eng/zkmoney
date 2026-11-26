/** `{name}` is how the page names the contact, `{tag}` their tag, and `{amount}` dollars. */
export const copy = {
  back: "Back",
  rename: "Rename contact",
  remove: "Delete contact",
  send: "Send",
  request: "Request",
  unsaved: { title: "Not in your contacts", add: "Add contact", adding: "Adding…" },
  errors: {
    changed: "This tag's details changed. Search for it again to add it.",
    addFailed: "Couldn't add this contact. Try again.",
    aliasIsAddress: "Use a name, not an address.",
    aliasTaken: "Another contact already has this name.",
    declineFailed: "Couldn't decline this request. Try again.",
    cancelFailed: "Couldn't cancel this request. Try again.",
  },
  /** The Alert before an open request is cancelled, under the web's "Cancel request?". */
  cancelConfirm: { keep: "Keep" },
  empty: { title: "No transactions yet", body: "Send or request money" },
  requestForm: {
    title: "Request from @{tag}",
    amount: "Amount",
    note: "Message",
    notePlaceholder: "Add a message (optional)",
    currency: "USD",
    cancel: "Cancel",
    sending: "Sending…",
    /** Once the contact has the request: what was asked, and of whom. */
    sent: "Requested {amount} from @{tag}.",
    amountProblem: { number: "Enter a number", places: "Use up to 2 decimal places" },
    /** Under a disabled Request, as Receive says it. */
    noTag: "Requests need a @tag, and this passkey carries none.",
  },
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
