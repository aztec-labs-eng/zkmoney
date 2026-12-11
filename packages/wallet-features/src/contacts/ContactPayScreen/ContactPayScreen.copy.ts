export default {
  title: {
    pay: "Send",
    send: "Send",
    request: "Request",
  },
  requestSent: "Request sent",
  sendingRequest: "Sending request…",
  tag: "@{handle}.zk.money",
  notFound: "No one found with this @tag. Check the spelling, since a @tag must match exactly.",
  checking: "Checking @{handle}…",
  payTag: "Pay @{handle}",
  /** The title of a request's pay sheet: the payee's saved name, else their @tag. */
  payRequest: "Pay {name}",
  /** The passkey banner of a send: what the passkey approves. */
  passkeySend: "Confirm with your passkey to send {amount} to @{handle}.",
} as const
