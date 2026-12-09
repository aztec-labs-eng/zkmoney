/** `{tag}` is the contact's tag, and `{address}` the wallet's short address. */
export const copy = {
  /** The field's name, as VoiceOver and TalkBack read it. */
  name: "Name",
  save: "Save",
  saving: "Saving…",
  contact: {
    placeholder: "Contact name",
    blank: "Leave blank to show @{tag} instead.",
    errors: {
      address: "Use a name, not an address.",
      taken: "Another contact already has this name.",
    },
  },
  /** Proposed: a saved Ethereum wallet's, after the contact's words. */
  l1Wallet: {
    placeholder: "Wallet name",
    blank: "Leave blank to show {address} instead.",
  },
}
