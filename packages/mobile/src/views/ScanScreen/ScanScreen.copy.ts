export const copy = {
  title: "Scan QR code",
  close: "Close scanner",
  hint: "Point your camera at a zk.money QR code.",
  asking: "Allow camera access to scan a code, or paste one below.",
  off: {
    title: "Camera access is off",
    allow: "Allow camera access to scan a code. You can also paste one below.",
    allowButton: "Allow camera",
    settings:
      "Turn on Camera for zk.money in Settings to scan a code. You can also paste one below.",
    settingsButton: "Open Settings",
  },
  none: "This phone has no camera the app can use. Paste a link or @tag below.",
  reading: "Checking your code…",
  again: "Scan again",
  /** Why the wallet doesn't take the code, by the reader's reason. */
  problem: {
    empty: "Scan a zk.money QR code, or paste a link or @tag.",
    ownCode: "This is your own code.",
    ownTag: "This is your own @tag.",
    ownAddress: "This is your own address.",
    badConnect: "This connect code is invalid. Try another code.",
    badPay: "This pay link is invalid. Use the complete pay link.",
    badAddress: "This address is invalid. Use a wallet link or a registered @tag.",
    notContact:
      "This address isn't a saved contact. Scan a wallet link or a registered @tag instead.",
    unsupported: "This code isn't supported. Use a wallet link or a registered @tag.",
    failed: "Couldn't read this code. Try again, or paste another code.",
  },
  missing: {
    title: "Not in the app yet",
    paylink:
      "Claiming a paylink isn't in the app yet. Open the link in a browser to claim it on zk.money.",
    request:
      "Paying a request isn't in the app yet. Open the link in a browser to pay it on zk.money.",
    connect:
      "Adding a contact from a connect code isn't in the app yet. Search for their @tag instead.",
    untagged: "Contacts without a @tag aren't in the app yet. Scan their pay code instead.",
  },
  paste: {
    label: "Paste a link or @tag",
    placeholder: "Link or @tag",
    submit: "Continue",
  },
}
