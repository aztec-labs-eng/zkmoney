export default {
  apiKeyLabel: "Aztec node API key",
  apiKeyPlaceholder: "Leave blank if your node needs no key",
  apiKeyWithheld: "The saved key was for the previous node, so it is not sent to this one.",
  apiKeyNote: "Only needed if the node above asks for one.",
  chainLabel: "{chain} RPC URL",
  /** The word after "Custom" in the Home pill and the Settings row. */
  chainShort: "{chain} RPC",
  showChains: "Show RPC URLs for other chains",
  hideChains: "Hide RPC URLs for other chains",
  wrongChain: "This URL answers for chain {found}, not {chain} ({expected}).",
  unreachable: "Couldn't reach this URL. Check it and try again.",
  checkFailed: "Couldn't save. Check the RPC URLs marked above.",
} as const
