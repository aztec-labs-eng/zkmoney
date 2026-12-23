const spec = "packages/web-wallet/e2e/payments/request-short.spec.ts"
const visitorSpec = "packages/web-wallet/e2e/payments/request.spec.ts"
const meta = "packages/front-core/test/e2e/requestMetaFulfillment.e2e.ts"
const requestsTest = "packages/front-core/test/engine/messaging/requests.test.ts"
const flows = "packages/wallet-features/src/flows"
const requests = "packages/front-core/src/engine/messaging/requests.ts"

export default {
  key: "request",
  group: "Payments",
  order: 2,
  title: "Request a payment",
  summary:
    "The user asks for an amount with a short link, a QR code or a message to a contact. A payer with an account pays it from a private balance. The payment carries the request's ID, so the request turns paid when it lands.",
  starts: "a user opens Requests and selects New request.",
  done: "the requester's wallet shows the receipt and the request reads paid.",
  docs: ["packages/docs/content/send-and-receive.md", "internal-docs/messaging/xmtp.md"],

  // Colors: blue is a zk.money wallet, orange is Ethereum, purple is Aztec.
  actors: [
    ["requester", "Requester's wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["payer", "Payer's wallet", "blue"],
    ["registry", "Registry", "orange"],
  ],
  steps: [
    {
      from: "requester",
      to: "requester",
      label: "enter an amount and a note",
      screen: "form",
      say: "The code follows what the user types. An empty amount asks for any amount.",
      code: [`${flows}/receive/receiveFlow.ts#openReceiveFlow`],
    },
    {
      from: "requester",
      to: "payer",
      label: "share the short link",
      say: "Copy link hands out the short link at once. The QR code keeps the full link until the short one works.",
      code: [`${flows}/requests/shortRequestLink.ts#shortRequestView`],
    },
    {
      from: "requester",
      to: "l2",
      label: "publish the request",
      say: "A sponsored transaction publishes what the link stands for. It needs no passkey.",
      code: [
        `${flows}/requests/shortLinks.ts#shortLinks`,
        `${flows}/requests/shortRequest.ts#announceLink`,
      ],
    },
    {
      from: "payer",
      to: "l2",
      label: "look up the link",
      dash: true,
      say: "The payer opens the link. Their wallet reads the request that the link's own key signed.",
      code: [`${flows}/requests/shortRequest.ts#resolveShortRequest`],
    },
    {
      from: "payer",
      to: "payer",
      label: "show the pay sheet",
      say: "The wallet checks the link's expiry, network and token. The sheet shows the name and the amount.",
      code: [
        `${flows}/requests/requestLink.ts#validateRequestPacket`,
        `${flows}/requests/requestLandingFlow.ts#openSignedInRequestFlow`,
      ],
    },
    {
      from: "payer",
      to: "registry",
      label: "check the requester's name",
      dash: true,
      say: "The payer selects Pay. The name must still belong to the account in the link.",
      code: [`${flows}/contacts/contactPay.ts#requesterPin`],
    },
    {
      from: "payer",
      to: "l2",
      label: "pay with the request's ID",
      say: "This is a normal private send. The transfer also carries the request's ID.",
      code: [`${flows}/splits/sharePayFlow.ts#openSharePayFlow`],
    },
    {
      from: "l2",
      to: "requester",
      label: "private Transfer event",
      dash: true,
      say: "The requester's wallet finds the payment on Aztec and matches its request ID.",
      code: [`${requests}#resolveRequests`],
    },
    {
      from: "requester",
      to: "requester",
      label: "show the receipt",
      screen: "paid",
      say: "The request reads paid. The screen shows who paid and makes the next code.",
      code: [`${flows}/receive/watchRequestPayment.ts#watchRequestPayment`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it. `flowFixture` stays
  // on for later screens of the scenario, so the last one turns it off.
  screens: {
    form: {
      path: "/receive",
      scenario: "activity",
      steps: [
        { action: "fill", label: "Amount", value: "12.50" },
        { action: "fill", label: "Note", value: "Lunch" },
        { action: "wait", ms: 2000 },
      ],
    },
    paid: { path: "/receive?mock=paid&flowFixture=off", scenario: "activity" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "in_app",
      at: 2,
      when: "The user picks A contact instead of Anyone",
      then: "The request goes to the contact as an encrypted message. They pay it from their wallet.",
      tests: ["contactPaid", "contactSent"],
      code: [`${flows}/contacts/contactPay.ts#requestFromContact`],
    },
    {
      id: "contact_unreachable",
      at: 2,
      when: "The contact picked in New request can't get messages",
      then: "The wallet says this contact can't receive requests yet. It saves no request.",
      noTest: "Nothing is sent and no funds move. The user sees a message.",
      code: [`${flows}/contacts/contactPay.ts#requestFromContact`],
    },
    {
      id: "forged_requester",
      at: 2,
      when: "A message claims to come from someone else's name",
      then: "The payer's wallet ignores it. No request shows.",
      tests: ["forged"],
      code: ["packages/front-core/src/xmtp/RequestReceiver.ts#RequestReceiver"],
    },
    {
      id: "publish_fails",
      at: 3,
      when: "The publish fails or the tab closes before it is sent",
      then: "The shared link does not open. The wallet asks the user to share again for a new link.",
      tests: ["freshKey"],
      code: [`${flows}/requests/shortLinks.ts#shortLinks`],
    },
    {
      id: "not_ready",
      at: 4,
      when: "The payer opens the link before it is published",
      then: "The page says Almost ready and keeps looking. After a minute it suggests asking the sender.",
      tests: ["keepsLooking"],
      code: ["packages/web-wallet/src/ui/requests/LinkNotReady/LinkNotReady.tsx#LinkNotReady"],
    },
    {
      id: "invalid",
      at: 5,
      when: "The request expired, or is for another network or token",
      then: "The page gives the reason and offers no payment.",
      tests: ["invalid"],
      code: [`${flows}/requests/requestLink.ts#validateRequestPacket`],
    },
    {
      id: "unreadable",
      at: 5,
      when: "The link is damaged",
      then: "The page says this request link couldn't be read.",
      tests: ["visitor"],
    },
    {
      id: "any_amount",
      at: 5,
      when: "The request asks for any amount",
      then: "The Send screen opens for the requester, and the payer types the amount.",
      tests: ["anyAmount"],
      code: [`${flows}/requests/requestLandingFlow.ts#openSignedInRequestFlow`],
    },
    {
      id: "low_balance",
      at: 5,
      when: "The payer's balance is short",
      then: "The sheet offers Add money in place of Pay.",
      tests: ["addMoney"],
    },
    {
      id: "name_moved",
      at: 6,
      when: "The name now belongs to another account",
      then: "The wallet cancels the payment. Nothing is sent.",
      tests: ["pin"],
      code: [`${flows}/contacts/contactPay.ts#requesterPin`],
    },
    {
      id: "short_payment",
      at: 8,
      when: "The payment is too small or in another token",
      then: "The requester keeps the funds. The request stays unpaid.",
      tests: ["wholeAmount"],
      code: [`${requests}#resolveRequests`],
    },
    {
      id: "plain_send",
      at: 8,
      when: "Someone sends the same amount without using the request",
      then: "The funds arrive as a normal payment. The request stays unpaid.",
      tests: ["plainSend"],
    },
    {
      id: "paid_after_cancel",
      at: 8,
      when: "The request is paid after it was cancelled or declined",
      then: "The request reads paid, because the funds arrived.",
      tests: ["paidAfterCancel"],
      code: [`${requests}#resolveRequests`],
    },
  ],

  headless: {
    interface: "ready",
    calls: [
      "packages/wallet-features/src/flows/receive/receiveFlow.ts#openReceiveFlow",
      "packages/wallet-features/src/flows/requests/shortRequestLink.ts#shortRequestLink",
      "packages/wallet-features/src/flows/requests/requestLandingFlow.ts#openSignedInRequestFlow",
      "packages/wallet-features/src/flows/splits/sharePayFlow.ts#openSharePayFlow",
    ],
    inUi: ["Only the pay sheet checks the payer's balance and the limit per send."],
    closest: {
      file: "packages/front-core/test/e2e/webWalletTransferScan.e2e.ts",
      title: "flips B's link-request row from the scanned event's meta reference alone",
      misses: "The short link and the payer's flow. The test writes the request itself.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already pays a short link from a second wallet and sees the request turn paid. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    pin: {
      file: "packages/web-wallet/test/features/contacts/contactPayNote.test.ts",
      title:
        "refuses a send whose @tag no longer names the pinned account, before anything is written",
      proves: "A name that moved to another account cancels the payment before it is sent.",
    },
    happy: {
      file: spec,
      title:
        "short request link: published on Copy, paid by another wallet, the request turns paid",
      proves:
        "The whole path between two wallets: the short link, its publish, the pay sheet, the payment and the receipt.",
    },
    visitor: {
      file: visitorSpec,
      title: "request link: minted from Receive, read by a browser with no account",
      proves:
        "A browser with no account reads the request, and a damaged link says so. It pays nothing.",
    },
    linkPaid: {
      file: meta,
      title: "flips B's link-request row from any payer",
      proves: "Any payer's transfer with the request's ID marks a link request paid.",
    },
    contactPaid: {
      file: meta,
      title: "flips B's contact-request row when A pays with the id in meta",
      proves: "The contact's payment marks the contact request paid.",
    },
    plainSend: {
      file: meta,
      title: "a plain send of the same amount without a requestId leaves a pending row pending",
      proves: "Amounts alone never match a payment to a request.",
    },
    contactSent: {
      file: "packages/wallet-features/test/flows/contacts/contactPay.test.ts",
      title: "sends the request once the contact lookup answers, and keeps its row",
      proves: "The message goes to the contact's address and the request is saved as pending.",
    },
    forged: {
      file: "packages/front-core/test/xmtp/RequestReceiver.unit.test.ts",
      title: "skips a request whose claimed requesterTag is not bound to the DM peer",
      proves: "A request under a name the sender does not hold is dropped.",
    },
    freshKey: {
      file: "packages/wallet-features/test/flows/requests/shortLinks.test.ts",
      title: "a failed announce leaves a fresh key, which the next hand-out publishes",
      proves: "Sharing again after a failure publishes a new link.",
    },
    keepsLooking: {
      file: "packages/wallet-features/test/flows/shortLinkFlow.test.ts",
      title: "reads the link again on the page's pace until it lands, and opens it once",
      proves: "The page opens the request once its publish lands.",
    },
    invalid: {
      file: "packages/wallet-features/test/flows/requests/requestLink.test.ts",
      title: "flags expiry, wrong network, and wrong token",
      proves: "Each bad link gets its own reason.",
    },
    anyAmount: {
      file: "packages/wallet-features/test/flows/requests/requestLandingFlow.test.ts",
      title: "hands any amount that passes its checks to the send screen",
      proves: "A request with no amount opens the Send screen with the request attached.",
    },
    addMoney: {
      file: "packages/web-wallet/test/ui/splits/sharePaySheet.test.tsx",
      title: "offers Add money for the share in place of Pay while the balance is short of it",
      proves: "The pay sheet that requests and split shares use offers Add money.",
    },
    wholeAmount: {
      file: requestsTest,
      title: "needs the token and the whole amount, and a receive the network kept",
      proves: "A short, wrong or failed payment leaves the request pending.",
    },
    paidAfterCancel: {
      file: requestsTest,
      title: "reads a cancelled or declined outgoing request paid once a payment reaches it",
      proves: "The payment on chain wins over the cancel.",
    },
  },
}
