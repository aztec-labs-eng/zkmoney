export default {
  label: "Add contact",
  choose: {
    title: "Add contact",
    // Proposed copy, pending review.
    lead: "Who do you want to add?",
    // Proposed copy, pending review.
    friend: "zk.money friend",
    // Proposed copy, pending review.
    friendHint: "Search by @tag",
    // Proposed copy, pending review.
    wallet: "External wallet",
    // Proposed copy, pending review.
    walletHint: "Paste a wallet address",
  },
  friend: {
    // Proposed copy, pending review.
    title: "Add a zk.money friend",
    // Proposed copy, pending review.
    lead: "Search for their @tag and pick the right person.",
    field: "@tag",
    suffix: ".zk.money",
    results: "Search results",
    lookingUp: "Looking up…",
    network: "zk.money",
    notFound: "No one found",
    notFoundHint: "Type their full @tag to find them",
    // Proposed copy, pending review.
    saved: "Already in your contacts",
    reserved: "@{tag} is reserved",
    reservedHint: "Not active yet, so it can't receive payments",
  },
  wallet: {
    // Proposed copy, pending review.
    title: "Add an external wallet",
    // Proposed copy, pending review.
    lead: "Paste the address and give it a name.",
    // Proposed copy, pending review.
    field: "Paste the address",
    // Proposed copy, pending review.
    invalid: "This isn't a valid Ethereum address.",
    // Proposed copy, pending review.
    valid: "Valid address",
    // Proposed copy, pending review.
    validBody: "This is a valid Ethereum address. Give it a name to save it.",
    // Proposed copy, pending review.
    etherfi: "ether.fi address",
    // Proposed copy, pending review.
    etherfiBody: "This looks like an ether.fi card. We will save it as {name} for next time.",
    name: "Name",
    // Proposed copy, pending review.
    namePlaceholder: "Ledger",
    add: "Add contact",
    // Proposed copy, pending review.
    failed: "Couldn't save this wallet. Try again.",
  },
  added: {
    // Proposed copy, pending review.
    title: "Contact added",
    // Proposed copy, pending review.
    lead: "{name} is now in your contacts.",
  },
} as const
