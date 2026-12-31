// Proposed copy for the dapp connection screen: not yet vetted.
export default {
  /** Ends the connection from the wallet's side. */
  disconnect: "Disconnect",
  grantTitle: "Let this site read without asking",
  grantBody:
    "Until {origin} disconnects, these reads run without a prompt. Approving asks for your passkey once.",
  remember: "Let this site repeat this read without asking until it disconnects",
  grantsHeading: "Reads this site may repeat without asking",
  revokeGrants: "Revoke",
  scopeFunction: "{fn} on {contract}",
  scopeAnyFunction: "any named function on {contract}",
  scopeEvents: "private events of {contract}",
  scopeSimulate: "simulate",
  scopeUtility: "read",
} as const
