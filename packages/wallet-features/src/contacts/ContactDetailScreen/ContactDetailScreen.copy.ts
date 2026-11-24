export default {
  errors: {
    changed: "This tag's details changed. Search for it again to add it.",
    addFailed: "Couldn't add this contact. Try again.",
    aliasIsAddress: "Use a name, not an address.",
    aliasTaken: "Another contact already has this name.",
    lookupFailed: "Couldn't look up this contact. Check your connection and try again.",
    notFound: "Contact not found.",
  },
  actions: {
    decline: "Decline",
    pay: "Pay {amount}",
    send: "Send",
    cancel: "Cancel",
    request: "Request",
    requesting: "Requesting…",
    deposit: "Deposit",
    withdraw: "Withdraw",
    withdrawTo: "Withdraw to {name}",
  },
  back: "Back",
  contact: "Contact",
  rename: "Edit name",
  menu: {
    more: "More options",
    editName: "Edit name",
    delete: "Delete contact",
  },
  kind: { friend: "zk.money friend", wallet: "External wallet", app: "App" },
  kindShort: { friend: "Friend", wallet: "External", app: "App" },
  privacy: "{level}. {rated}",
  // Proposed copy, pending review.
  privacyFriend: "Paid privately on zk.money: no sender, recipient or amount is public.",
  unsaved: {
    title: "Not in your contacts",
    adding: "Adding…",
    add: "Add contact",
  },
  catchingUp: "Catching up on messages…",
  empty: {
    title: "No transactions yet",
    payable: "Send or request funds",
    l1: "Deposit or withdraw funds",
    none: "No activity yet",
    // Proposed copy, pending review.
    added: "You added @{handle}",
    // Proposed copy, pending review.
    addedBody: "Send or request funds to start.",
  },
  requestForm: {
    amount: "Request amount",
    note: "Add note (optional)",
    noteLabel: "Request note",
  },
  renameForm: {
    name: "Name",
    placeholder: "Contact name",
    blankAddress: "Leave blank to show the address instead.",
    blankTag: "Leave blank to show @{handle} instead.",
    saving: "Saving…",
    save: "Save",
  },
  deleteConfirm: {
    title: "Delete {name}?",
    body: "This only removes them from your device.",
    keep: "Keep",
    delete: "Delete",
  },
} as const
