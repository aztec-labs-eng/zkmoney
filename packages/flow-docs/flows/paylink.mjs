const spec = "packages/web-wallet/e2e/payments/paylink.spec.ts"
const takeover = "packages/web-wallet/e2e/payments/takeover.spec.ts"
const sandbox = "packages/sdk/test/paylink"
const direct = `${sandbox}/direct/happy-path.sandbox.test.ts`
const web = "packages/web-wallet/test/features/paylink"
const ui = "packages/web-wallet/src/ui/paylink"
const flows = "packages/wallet-features/src/flows/paylink"
const service = "packages/sdk/src/services/paylink/PaylinkService.ts"
const core = "packages/front-core/src/core/services/paylink"

export default {
  key: "paylink",
  group: "Payments",
  order: 4,
  title: "Create and claim a paylink",
  summary:
    "An account holder locks funds in a new escrow on Aztec and shares a link to it. Whoever holds the link can claim the funds. The creator can take them back while nobody has.",
  starts: "an account holder opens Send via paylink.",
  done: "the recipient's balance includes the funds and the creator's link reads `Claimed`.",
  docs: [
    "internal-docs/paylink/paylinks.md",
    "internal-docs/paylink/paylink-contracts.md",
    "packages/docs/content/send-and-receive.md",
  ],

  // Colors: blue is a wallet, teal is an off-chain service, purple is Aztec.
  actors: [
    ["creator", "Creator's wallet", "blue"],
    ["enclave", "Oxide enclave", "teal"],
    ["escrow", "Paylink escrow", "purple"],
    ["recipient", "Recipient's wallet", "blue"],
  ],
  steps: [
    {
      from: "creator",
      to: "creator",
      label: "enter an amount and a note",
      screen: "amount",
      say: "The creator can add a note, pick an expiry and show their tag. The default expiry is 30 days.",
      code: [`${ui}/NewLinkScreen/NewLinkScreen.tsx#NewLinkScreen`],
    },
    {
      from: "creator",
      to: "creator",
      label: "save the link, then sign",
      screen: "review",
      say: "The wallet saves the link before the passkey prompt, so a reload still finds it.",
      code: [`${flows}/sponsoredPaylink.ts#savePreparedLink`],
    },
    {
      from: "creator",
      to: "enclave",
      label: "ask for a co-signature",
      say: "The Oxide enclave co-signs every payment. The creator pays no fee.",
      code: [`${service}#createSponsoredPaylink`],
    },
    {
      from: "creator",
      to: "escrow",
      label: "fund a new escrow",
      say: "One sponsored transaction moves the funds into an escrow made for this link.",
      code: [
        `${flows}/sponsoredPaylink.ts#createSponsoredLink`,
        "packages/contracts/contracts/paylink/paylink_direct/src/main.nr#deposit",
      ],
    },
    {
      from: "creator",
      to: "recipient",
      label: "share the link",
      screen: "list",
      say: "The creator copies the link and sends it in any app. Anyone who holds it can claim the funds.",
    },
    {
      from: "recipient",
      to: "escrow",
      label: "read the amount and the note",
      dash: true,
      say: "The link holds the keys that read the escrow. A browser with an account opens the claim on Home.",
      code: [`${flows}/sponsoredPaylink.ts#viewLink`, `${flows}/linkPageFlow.ts#openLinkPageFlow`],
    },
    {
      from: "recipient",
      to: "enclave",
      label: "accept and sign",
      say: "The recipient taps Accept and signs. The enclave co-signs the claim.",
      code: [`${flows}/claimFlow.ts#openClaimFlow`],
    },
    {
      from: "recipient",
      to: "escrow",
      label: "claim the link",
      say: "A sponsored transaction spends the escrow's only note, so the link pays out once.",
      code: [`${flows}/sponsoredPaylink.ts#claimSponsoredLink`],
    },
    {
      from: "escrow",
      to: "recipient",
      label: "pay the recipient",
      say: "The whole amount lands in the recipient's private balance.",
    },
    {
      from: "creator",
      to: "escrow",
      label: "check the sent links",
      dash: true,
      say: "The creator's wallet checks its open links every minute, and marks this one Claimed.",
      code: [
        `${flows}/paylinkTasks.ts#paylinkSweep`,
        `${core}/PaylinkClaimReconciler.ts#sweepLinks`,
      ],
    },
  ],
  screens: {
    amount: {
      scenario: "activity",
      path: "/links/new?flowFixture=success",
      ready: "[role=dialog]",
    },
    review: {
      scenario: "activity",
      path: "/links/new?flowFixture=success",
      ready: "[role=dialog]",
      steps: [
        { action: "fill", label: "Amount", value: "24" },
        { action: "fill", label: "Add note (optional)", value: "Dinner" },
        { action: "click", role: "button", name: "Next", exact: true },
        { action: "click", role: "button", name: "Review", exact: true },
        { action: "waitFor", role: "button", name: "Create paylink", exact: true },
      ],
    },
    list: {
      scenario: "activity",
      path: "/paylinks?flowFixture=success",
      ready: "[data-testid=paylinks]",
    },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "passkey_cancelled",
      at: 2,
      when: "The creator closes the passkey prompt",
      then: "The review comes back and the unsent link is dropped. The funds stay in the balance.",
      tests: ["dropsUnsent"],
      code: [`${flows}/sponsoredPaylink.ts#paylinkFailure`],
    },
    {
      id: "tab_closed_proving",
      at: 3,
      when: "The tab closes or loses the wallet while it proves",
      then: "The link ends as failed. Nothing was sent, so the funds stay in the balance.",
      tests: ["takeover"],
    },
    {
      id: "tab_closed_sent",
      at: 4,
      when: "The tab closes after the transaction is sent",
      then: "The next open tab follows it to its end. The funds reach the escrow.",
      tests: ["takeover"],
      code: [`${flows}/sponsoredPaylink.ts#saveLinkTxHash`],
    },
    {
      id: "cancelled",
      at: 5,
      when: "The creator taps Cancel link before anyone claims",
      then: "The funds return to the creator's balance. The link can never be claimed.",
      tests: ["create", "refundFirst"],
      code: [`${flows}/sponsoredPaylink.ts#recoverSponsoredLink`],
    },
    {
      id: "cancel_margin",
      at: 5,
      when: "The link expires in 30 seconds or less",
      then: "Cancel link is gone, because it could not land in time. The funds stay in the link.",
      tests: ["margin"],
      code: [`${core}/creatorLinkAction.ts#canCancelAt`],
    },
    {
      id: "reclaimed",
      at: 5,
      when: "The link expires and nobody claimed it",
      then: "The creator taps Reclaim money, and the funds return to the creator's balance.",
      tests: ["expiredRefund"],
      code: [`${flows}/sponsoredPaylink.ts#recoverSponsoredLink`],
    },
    {
      id: "fresh_device",
      at: 5,
      when: "The creator signs in on a new device",
      then: "The wallet rebuilds the sent links from its own transfers. The funds stay in the links.",
      tests: ["rescan"],
      code: [`${core}/paylinkRescan.ts#rebuildPaylinks`],
    },
    {
      id: "too_early",
      at: 6,
      when: "The recipient opens the link right after it is made",
      then: "A countdown replaces Accept. The creator gets this time to cancel a mistake.",
      tests: ["create"],
      code: [
        "packages/core/src/constants/index.ts#PAYLINK_GRACE_PERIOD_SECONDS",
        "packages/wallet-features/src/paylink/claimWindow.ts#claimWaitSeconds",
      ],
    },
    {
      id: "already_spent",
      at: 6,
      when: "The link was already claimed or cancelled",
      then: "The wallet says the link is no longer available. It offers nothing to claim.",
      noTest:
        "The contract refuses a second claim, and a test proves that. Only the message is untested.",
      code: ["packages/wallet-features/src/paylink/claimWindow.copy.ts#claimed"],
    },
    {
      id: "expired",
      at: 6,
      when: "The recipient opens the link after it expires",
      then: "The wallet says the link has expired. Only the creator can take the funds back.",
      tests: ["expiredClaim"],
      code: ["packages/wallet-features/src/paylink/claimWindow.ts#withExpiry"],
    },
    {
      id: "unverified_tag",
      at: 6,
      when: "The sender's tag cannot be confirmed",
      then: "The wallet hides the tag and still shows the note. The funds can be claimed.",
      tests: ["tagUnanswered"],
      code: [`${flows}/sponsoredPaylink.ts#verifiedSenderTag`],
    },
    {
      id: "claim_timeout",
      at: 7,
      when: "The claim takes too long to prepare",
      then: "The wallet says nothing was sent. The funds stay in the link for another try.",
      tests: ["claimTimeout"],
    },
    {
      id: "race",
      at: 8,
      when: "The creator cancels while the recipient claims",
      then: "The first transaction to land gets the funds. The other one fails and moves nothing.",
      tests: ["claimFirst", "refundFirst"],
      code: ["packages/contracts/contracts/libs/paylink_note/src/lib.nr#_get_note"],
    },
    {
      id: "no_name_yet",
      at: 8,
      when: "The recipient's name is not registered yet",
      then: "The link pays for its own claim if the creator's allowance covered a voucher.",
      tests: ["voucherClaim"],
      code: [`${flows}/sponsoredPaylink.ts#claimRail`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/paylink/sponsoredPaylink.ts#createSponsoredLink",
      "packages/wallet-features/src/flows/paylink/sponsoredPaylink.ts#claimSponsoredLink",
      "packages/wallet-features/src/flows/paylink/paylinkTasks.ts#paylinkSweep",
    ],
    inUi: ["The create screen checks the balance and handles a cancelled or unfinished create."],
    closest: {
      file: "packages/sdk/test/paylink/direct/happy-path.sandbox.test.ts",
      title: "deposit -> claim (direct, no proof)",
      misses: "The sponsored fee, the saved link and the creator's view of the claim.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already creates, cancels and claims links between two accounts. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if a rename breaks the match.
  tests: {
    create: {
      file: spec,
      title: "paylink: sponsored create → sponsored claim",
      proves:
        "A creator cancels one link in time. A second link shows a countdown, then a second account claims it.",
    },
    takeover: {
      file: takeover,
      title: "takeover: a sent link settles in the new tab, a proving one ends as failed",
      proves:
        "A second tab takes over during a create. A sent link settles there, and an unsent one ends as failed. The first tab stays open.",
    },
    claim: {
      file: direct,
      title: "deposit -> claim (direct, no proof)",
      proves:
        "The claimer reads the note and the creator's tag from the escrow, then receives the funds.",
    },
    refundFirst: {
      file: direct,
      title: "deposit -> refund in window while claimable, then claim reverts",
      proves: "The creator takes the funds back while the link is claimable. A later claim fails.",
    },
    claimFirst: {
      file: direct,
      title: "deposit -> claim while refundable, then refund fails",
      proves: "Once the link is claimed, the creator's refund fails.",
    },
    expiredRefund: {
      file: direct,
      title: "deposit -> refund after the claim window expired",
      proves: "The creator's balance grows after a refund of an expired link.",
    },
    expiredClaim: {
      file: `${sandbox}/direct/l1-claim.sandbox.test.ts`,
      title: "rejects a claim after the window closes and leaves the expired refund open",
      proves:
        "The contract refuses a claim after expiry, and the creator still gets the funds back. It does not check the wallet's message.",
    },
    voucherClaim: {
      file: "packages/sdk/test/fpc/claimFpcPaylinkExit.sandbox.test.ts",
      title: "pays an L2 claim into a fresh, unregistered account with the link's voucher",
      proves: "An account with no name claims a link, and the link's voucher pays.",
    },
    dropsUnsent: {
      file: `${web}/paylinkActivityRows.test.ts`,
      title: "drops the unsent link when the passkey closes before submit",
      proves: "No link and no row remain after a cancelled passkey prompt.",
    },
    margin: {
      file: `${web}/creatorLinkActions.test.ts`,
      title: "withholds cancel inside the proving margin before refundableUntil",
      proves: "Cancel is offered at 31 seconds and withheld at 30.",
    },
    rescan: {
      file: "packages/front-core/test/services/paylinkRescan.test.ts",
      title:
        "writes one PAY row per unknown, unspent funding transfer of the account, oldest first",
      proves: "The rebuild files each missing link with its URL, window and note.",
    },
    tagUnanswered: {
      file: `${web}/viewLinkSenderTag.test.ts`,
      title: "drops a tag whose check never answers",
      proves: "The link keeps its note and loses its tag when the registry does not answer.",
    },
    claimTimeout: {
      file: `${web}/claim/claimLinkToL1.test.ts`,
      title: "gives up once its budget runs out, before anything is sent",
      proves: "A claim into the account stops at its time limit and sends nothing.",
    },
  },
}
