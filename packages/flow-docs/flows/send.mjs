const spec = "packages/web-wallet/e2e/payments/send.spec.ts"
const takeover = "packages/web-wallet/e2e/payments/takeover.spec.ts"
const scan = "packages/front-core/test/e2e/webWalletTransferScan.e2e.ts"
const reorg = "packages/front-core/test/e2e/reorg.e2e.ts"
const operationsTest = "packages/front-core/test/engine/operations/operations.test.ts"
const payFlowTest = "packages/wallet-features/test/flows/contacts/contactPayFlow.test.ts"
const contacts = "packages/wallet-features/src/flows/contacts"
const engine = "packages/front-core/src/engine"

export default {
  key: "send",
  group: "Payments",
  order: 1,
  title: "Send to a name",
  summary:
    "The user sends funds from a private balance to a @tag. The wallet reads the name's account from the Registry, proves the transfer in the browser and submits it with the fee paid. The recipient's wallet finds the transfer on Aztec.",
  starts: "a user with a balance opens Send.",
  done: "the sender's Activity shows the payment and the recipient's wallet has filed it as received.",
  docs: ["packages/docs/content/send-and-receive.md", "packages/docs/content/limits.md"],

  // Colors: blue is a zk.money wallet, teal is an off-chain service, orange is Ethereum, purple is
  // Aztec.
  actors: [
    ["wallet", "Sender's wallet", "blue"],
    ["registry", "Registry", "orange"],
    ["enclave", "Oxide enclave", "teal"],
    ["l2", "Aztec", "purple"],
    ["recipient", "Recipient's wallet", "blue"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "search a @tag",
      screen: "pick",
      say: "The user opens Send and searches a @tag, or picks a contact.",
    },
    {
      from: "wallet",
      to: "registry",
      label: "look up the name",
      dash: true,
      say: "The Registry on Ethereum gives the name's Aztec account. The wallet reads it again when the user sends.",
      code: [`${contacts}/registryResolution.ts#resolveTagForCommit`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "enter the amount and a note",
      say: "The wallet checks the amount against the balance and the limit per send.",
      code: ["packages/wallet-features/src/limits/withdrawalLimit.ts#sendLimitError"],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "confirm with the passkey",
      say: "Send money opens the passkey prompt. The send has no separate review step.",
      code: [`${contacts}/contactPayFlow.ts#sendNow`],
    },
    {
      from: "wallet",
      to: "enclave",
      label: "get the spend signed",
      say: "An Oxide enclave attests the spend. The wallet puts the attestation in the transaction.",
      code: ["packages/sdk/src/services/token/TokenService.ts#sendTokenSponsored"],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "prove the transfer",
      say: "The browser builds the private proof. The sheet is closed by now, but the tab must stay open.",
      code: [`${contacts}/contactPay.ts#sendToContact`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "submit the sponsored transfer",
      say: "The wallet saves the transaction hash, then submits. A fee contract pays, so the user pays no gas.",
      code: [
        "packages/wallet-features/src/operations/operations.ts#runOperation",
        `${contacts}/contactPay.ts#sendToContact`,
      ],
    },
    {
      from: "l2",
      to: "wallet",
      label: "transfer included",
      dash: true,
      screen: "activity",
      say: "The balance goes down and Activity shows the payment.",
    },
    {
      from: "l2",
      to: "recipient",
      label: "private Transfer event",
      dash: true,
      say: "The recipient's wallet scans Aztec. The event carries the amount, the note and the sender's name.",
      code: [`${engine}/transfers/transferEvents.ts#transferEvents`],
    },
    {
      from: "recipient",
      to: "registry",
      label: "check the sender's name",
      dash: true,
      say: "The wallet shows the name only if the Registry gives it the account that sent the funds.",
      code: [`${engine}/transfers/transferEvents.ts#transferEvents`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it. `flowFixture` stays
  // on for later screens of the scenario, so the last one turns it off.
  screens: {
    pick: { path: "/send", scenario: "activity" },
    activity: {
      path: "/activity?flowFixture=off",
      scenario: "activity",
      steps: [
        { action: "click", selector: 'button:has-text("$15.50")', first: true },
        { action: "waitFor", role: "dialog" },
      ],
    },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "unknown_name",
      at: 2,
      when: "Nobody holds the @tag",
      then: "The wallet says no one was found. The user cannot continue.",
      tests: ["noOne"],
      code: [`${contacts}/contactPay.ts#resolveContact`],
    },
    {
      id: "not_upgraded",
      at: 2,
      when: "The recipient has not upgraded to this network version",
      then: "The wallet refuses the send, since the funds would not reach them. Nothing is sent.",
      tests: ["refusal"],
      code: [`${contacts}/contactPay.ts#resolveContact`],
    },
    {
      id: "low_balance",
      at: 3,
      when: "The amount is more than the balance",
      then: "The sheet asks for a lower amount and Send money stays disabled.",
      tests: ["balance"],
    },
    {
      id: "over_limit",
      at: 3,
      when: "The amount is over $5,000",
      then: "The sheet names the limit per send and Send money stays disabled.",
      tests: ["limit"],
      code: ["packages/wallet-features/src/limits/withdrawalLimit.ts#sendLimitError"],
    },
    {
      id: "passkey_closed",
      at: 4,
      when: "The user closes the passkey prompt",
      then: "Nothing is sent. The sheet goes back to the amount.",
      tests: ["passkeyClosed"],
    },
    {
      id: "no_allowance",
      at: 6,
      when: "The account has no sponsored payments left",
      then: "Nothing is sent. The wallet points to Settings, which shows when the allowance renews.",
      tests: ["allowance"],
      code: ["packages/sdk/src/obsidion/sponsorshipRefusal.ts"],
    },
    {
      id: "allowance_never_renews",
      at: 3,
      when: "The allowance is used up and never renews",
      then: "The sheet says so before the user sends. Send money stays disabled.",
      tests: ["allowanceBlock"],
      code: [`${engine}/sponsorship/allowanceBlock.ts#allowanceProvesBlock`],
    },
    {
      id: "tab_closed",
      at: 6,
      when: "The tab closes while the wallet proves",
      then: "The browser warns first. If it closes, the send fails and the amount stays in the balance.",
      tests: ["takeover", "sweep", "leaveGuard"],
      code: [`${engine}/operations/operations.ts#sweep`],
    },
    {
      id: "tab_closed_sent",
      at: 7,
      when: "The tab closes after the transfer was submitted",
      then: "The payment goes on. The wallet reads its result from Aztec the next time it opens.",
      tests: ["takeover", "resolveSent"],
      code: [`${engine}/operations/operations.ts#resolveSent`],
    },
    {
      id: "dropped",
      at: 7,
      when: "Aztec drops the transaction",
      then: "The wallet shows Send failed. The amount is still in the balance.",
      tests: ["resolveSent"],
      code: [`${engine}/operations/operations.ts#resolveSent`],
    },
    {
      id: "reorg_sender",
      at: 8,
      when: "A reorg removes the sent payment",
      then: "The send goes back to in progress. The wallet settles or fails it again from the chain.",
      tests: ["reopened"],
      code: [`${engine}/runtime/reorgPass.ts#reorgPass`],
    },
    {
      id: "reorg_recipient",
      at: 9,
      when: "A reorg removes the received payment",
      then: "The row reads pending. An alert shows only if the payment stays out past the grace time.",
      tests: ["receiveReorged", "receiveHeld"],
      code: [`${engine}/runtime/reorgPass.ts#REORG_GRACE_MS`],
    },
    {
      id: "forged_sender",
      at: 10,
      when: "The transfer names a sender who did not send it",
      then: "The recipient keeps the funds. The row shows the raw address and no contact is added.",
      tests: ["forged"],
      code: [`${engine}/transfers/transferEvents.ts#transferEvents`],
    },
  ],

  headless: {
    interface: "ready",
    calls: [
      "packages/wallet-features/src/flows/contacts/contactPayFlow.ts#openContactPayFlow",
      "packages/wallet-features/src/flows/contacts/contactPay.ts#sendToContact",
    ],
    inUi: ["Only the screens check the balance and the limit per send."],
    closest: {
      file: "packages/front-core/test/e2e/webWalletTransferScan.e2e.ts",
      title: "a stranger's send with tag + memo lands attributed on one scanner tick",
      misses: "The sender's side: the name lookup, the sponsored fee and the saved send.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already pays a tag, and another test covers what the recipient sees. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    allowance: {
      file: "packages/sdk/test/fpc/claimFpc/railConfig.sandbox.test.ts",
      title: "sponsor: an exhausted allowance refuses, then refills after the refill period",
      proves:
        "The sponsor refuses a payment once the allowance is spent, and pays again after it renews.",
    },
    balance: {
      file: "packages/front-core/test/engine/balances/balances.test.ts",
      title: "compares atomic units exactly against a live balance",
      proves: "An amount one unit over the balance is too much.",
    },
    limit: {
      file: "packages/web-wallet/test/features/limits/withdrawalLimit.test.ts",
      title: "admits ${LIMIT_USD} and refuses one atomic unit more",
      proves: "The limit per send holds to the last unit.",
    },
    happy: {
      file: spec,
      title: "send: a tag resolved from the registry is paid over the sponsored rail",
      proves:
        "A registered name is found and paid, the balance falls once, and Activity shows the row. It does not check the recipient's wallet.",
    },
    takeover: {
      file: takeover,
      title: "takeover: a sent link settles in the new tab, a proving one ends as failed",
      proves:
        "A second tab settles what was sent and fails what was still proving. It uses paylinks, which share the send's operation records.",
    },
    received: {
      file: scan,
      title: "a stranger's send with tag + memo lands attributed on one scanner tick",
      proves: "The recipient's scan files the payment with the sender's name and note.",
    },
    forged: {
      file: scan,
      title: "a forged sender tag shows the raw address and adds no contact",
      proves: "A false sender name is not shown.",
    },
    receiveReorged: {
      file: reorg,
      title: "received payment reorged: incoming row demotes the same way, no premature alert",
      proves: "A reorged receive goes back to pending without an alert.",
    },
    receiveHeld: {
      file: reorg,
      title: "received payment held past grace: same alert and corrective recovery path",
      proves:
        "The alert comes after the grace time, and a notice corrects it if the payment returns.",
    },
    sweep: {
      file: operationsTest,
      title: "sweeps what an earlier tab left before submit, and ended records past retention",
      proves: "A send cut off while proving ends as failed.",
    },
    resolveSent: {
      file: operationsTest,
      title: "settles unowned sent records from their receipts and leaves the rest",
      proves: "The receipt settles an included send, fails a dropped one and leaves a pending one.",
    },
    reopened: {
      file: "packages/front-core/test/engine/transfers/transferOperations.test.ts",
      title:
        "reopens a settled one the chain dropped and a failed one it includes, and marks a final one",
      proves: "The reorg pass reopens a settled send that the chain no longer includes.",
    },
    leaveGuard: {
      file: "packages/web-wallet/test/features/operations/leaveGuard.test.tsx",
      title: "drops the prompt once the flow's record holds the tx hash",
      proves: "The browser warns while a send proves, and stops once it is submitted.",
    },
    passkeyClosed: {
      file: payFlowTest,
      title: "sends straight from the amount, and returns there when nothing was sent",
      proves: "A closed passkey prompt returns to the amount.",
    },
    refusal: {
      file: payFlowTest,
      title: "shows the send-time refusal without reporting it",
      proves:
        "The sheet shows the refusal. The test injects it, so it does not prove the check itself.",
    },
    allowanceBlock: {
      file: "packages/front-core/test/engine/sponsorship/allowanceBlock.test.ts",
      title: "proves the block only on a fresh stored zero on a rail that never renews",
      proves: "Only a fresh zero that never renews blocks the send up front.",
    },
    noOne: {
      file: "packages/wallet-features/test/contacts/contactsView.test.ts",
      title: "says No one found once nothing matches and the registry has no one",
      proves: "The search ends on No one found for an unregistered name.",
    },
  },
}
