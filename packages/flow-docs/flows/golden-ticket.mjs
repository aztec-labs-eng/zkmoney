const spec = "packages/web-wallet/e2e/paylink-swap/ticket-signup.spec.ts"
const backup = "packages/web-wallet/e2e/paylink-swap/ticket-backup-signup.spec.ts"
const web = "packages/web-wallet/test/features"
const screen = `${web}/paylink/visitor/paylinkVisitorScreen.test.tsx`
const redeem = `${web}/onboarding/goldenTicketRedeem.test.ts`
const ticketClaim = `${web}/paylink/claim/ticketClaim.test.ts`
const activation = `${web}/paylink/ticket/ticketActivation.test.ts`
const flows = "packages/wallet-features/src/flows"
const service = "packages/backend/account-service/src"

export default {
  key: "golden-ticket",
  group: "Accounts",
  order: 4,
  title: "Sign up from a paylink (golden ticket)",
  summary:
    "A paylink that holds enough can pay for its recipient's name. The new user makes a passkey, and the wallet claims the link and registers the name with part of its funds.",
  starts: "a visitor with no account opens a paylink and taps Receive to zk.money.",
  done: "the name is registered and the rest of the payment is in the new account's balance.",
  docs: ["internal-docs/paylink/golden-ticket.md", "internal-docs/paylink/paylinks.md"],

  // Colors: blue is the wallet, teal is an off-chain service, orange is Ethereum, purple is Aztec.
  actors: [
    ["wallet", "New user's wallet", "blue"],
    ["service", "Account service", "teal"],
    ["escrow", "Paylink escrow", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["address", "Registration address", "orange"],
    ["registry", "Name registry", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "service",
      label: "read the ticket offer",
      dash: true,
      say: "The page asks for the minimum link amount and the reduced price that a ticket buys.",
      code: [
        "packages/front-core/src/engine/paylinks/ticketOffer.ts#fetchGoldenTicketOffer",
        `${service}/services/domain/router.ts#goldenTicket`,
      ],
    },
    {
      from: "wallet",
      to: "escrow",
      label: "read the amount and the voucher",
      dash: true,
      say: "The link must hold the minimum and an unspent voucher. Then the visitor can tap Receive to zk.money.",
      code: [
        "packages/wallet-features/src/paylink/visitorChoice.ts#visitorChoice",
        "packages/wallet-features/src/paylink/ticketThreshold.ts#linkTicketEligibility",
      ],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "pick a tag and make a passkey",
      say: "The page shows Free with ticket, the network fee and the balance after. The user then makes a passkey.",
      code: [
        `${flows}/onboarding/signupFlow.ts#openSignupFlow`,
        "packages/web-wallet/src/ui/onboarding/steps/PaylinkSignupRows/PaylinkSignupRows.tsx#PaylinkSignupRows",
      ],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "prove that the link qualifies",
      say: "The wallet proves that an unspent link holds enough. The proof does not say which link.",
      code: [
        `${flows}/onboarding/goldenTicket.ts#redeemGoldenTicketForLink`,
        "packages/sdk/src/services/paylink/goldenTicket.ts#finishGoldenTicketWitness",
      ],
    },
    {
      from: "wallet",
      to: "service",
      label: "redeem the ticket",
      say: "The service checks the proof and spends the ticket for this user only.",
      code: [`${service}/stores/PgGoldenTicketStore.ts#PgGoldenTicketStore`],
    },
    {
      from: "service",
      to: "wallet",
      label: "sign the reduced terms",
      screen: "home",
      say: "The wallet gets signed terms for the tag and opens Home. It asks for no deposit.",
      code: [`${flows}/onboarding/tagClaim.ts`],
    },
    {
      from: "wallet",
      to: "escrow",
      label: "claim the link",
      say: "Home claims without a tap. One transaction takes the funds and burns the part that pays for the name.",
      code: [
        `${flows}/paylink/ticketClaim.ts#ticketClaim`,
        `${flows}/paylink/sponsoredPaylink.ts#registrationSlice`,
      ],
    },
    {
      from: "relayer",
      to: "address",
      label: "release the burned part",
      say: "Once Ethereum can verify the burn, the relayer sends that part to the registration address.",
    },
    {
      from: "relayer",
      to: "registry",
      label: "sweep and register",
      say: "The relayer sweeps the address, and the name is registered on Ethereum.",
    },
    {
      from: "wallet",
      to: "registry",
      label: "see the name registered",
      dash: true,
      say: "The bell says that the tag is registered. The rest of the payment is in the private balance.",
    },
  ],
  screens: {
    home: { path: "/dev/mock/home/ticket-sent" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "offer_unread",
      at: 1,
      when: "The ticket offer cannot be read",
      then: "The option offers another try and starts no sign-up. The funds stay in the link.",
      tests: ["offerUnread"],
    },
    {
      id: "no_offer",
      at: 1,
      when: "The network offers no tickets",
      then: "The ordinary sign-up opens. The link stays saved in the tab, and Home offers it after.",
      tests: ["offerUnread"],
      code: [`${flows}/paylink/visitorFlow.ts#openVisitorFlow`],
    },
    {
      id: "below_minimum",
      at: 2,
      when: "The link holds less than the minimum",
      then: "The option names the minimum and stays disabled. An Ethereum wallet can still take the funds.",
      tests: ["proof", "belowMinimum"],
    },
    {
      id: "no_voucher",
      at: 2,
      when: "The link has no unspent voucher",
      then: "The ordinary sign-up opens, because nothing can pay for the ticket's claim.",
      tests: ["noVoucher"],
    },
    {
      id: "backup_passkey",
      at: 3,
      when: "The user adds a backup passkey at sign-up",
      then: "The ticket still pays. The registered account holds both passkeys.",
      tests: ["backup"],
    },
    {
      id: "reload",
      at: 3,
      when: "The page reloads after the account is saved",
      then: "The same link opens the same sign-up and account. The funds stay in the link.",
      tests: ["resumes"],
      code: [`${flows}/paylink/ticketContinuation.ts#ticketSignupResumable`],
    },
    {
      id: "link_spent",
      at: 4,
      when: "The link is claimed or cancelled during the proof",
      then: "The wallet says the link can't pay for the tag. No ticket is spent.",
      tests: ["linkSpent"],
      code: [`${flows}/onboarding/goldenTicket.ts#redeemGoldenTicketForLink`],
    },
    {
      id: "ticket_spent",
      at: 5,
      when: "Another user already spent this link's ticket",
      then: "The service refuses it. This browser then offers the ordinary sign-up for the link.",
      tests: ["ticketSpent"],
      code: [`${flows}/paylink/ticketSpent.ts#rememberTicketSpent`],
    },
    {
      id: "paused",
      at: 5,
      when: "Tickets are paused before the wallet redeems",
      then: "The sign-up goes on at the usual price. The funds stay in the link for Home to claim.",
      tests: ["paused"],
    },
    {
      id: "too_early",
      at: 7,
      when: "The link is not claimable yet",
      then: "Home waits, then claims on its own once the window opens.",
      tests: ["waits"],
      code: [`${flows}/paylink/ticketClaim.ts#ticketClaimGate`],
    },
    {
      id: "claim_retry",
      at: 7,
      when: "The automatic claim fails for a passing reason",
      then: "The wallet waits longer after each failure and tries again. The funds stay in the link.",
      tests: ["backsOff"],
    },
    {
      id: "terms_lapsed",
      at: 7,
      when: "The reserved terms expire before the claim",
      then: "Nothing is burned. The review asks the user to refresh the reservation first.",
      tests: ["termsLapsed"],
      code: ["packages/wallet-features/src/paylink/ticketHold.ts#ticketHoldNotice"],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/paylink/visitorFlow.ts#openVisitorFlow",
      "packages/wallet-features/src/flows/onboarding/signupFlow.ts#openSignupFlow",
      "packages/wallet-features/src/flows/paylink/ticketClaim.ts#ticketClaim",
    ],
    inUi: [
      "The sign-up screen decides whether the link can pay for the name.",
      "The passkey service that sign-up runs on is part of the web app.",
    ],
    closest: {
      file: "packages/sdk/test/oxide/goldenTicketRegistration.sandbox.test.ts",
      title:
        "ticket → reduced terms → voucher claim burns the floor to the SIPA → finalize → sweep → registered",
      misses:
        "The visitor's choice, the wallet's own claim and the real relayer. The test does the relayer's work itself.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already signs a visitor up from a funded link, with and without a backup passkey. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if a rename breaks the match.
  tests: {
    signup: {
      file: spec,
      title:
        "golden ticket: the visitor enters on the passkey and the wallet claims and registers in the background",
      proves:
        "A visitor signs up from a $20 link. The wallet claims with no tap, the relayer registers the name, and over $15 stays.",
    },
    backup: {
      file: backup,
      title: "golden ticket: a backup passkey at sign-up rides the ticket's registration",
      proves: "The name is registered and the account on Ethereum holds two passkeys.",
    },
    protocol: {
      file: "packages/sdk/test/oxide/goldenTicketRegistration.sandbox.test.ts",
      title:
        "ticket → reduced terms → voucher claim burns the floor to the SIPA → finalize → sweep → registered",
      proves:
        "The whole path works against real contracts and a real account service. The test does the relayer's work itself.",
    },
    proof: {
      file: "packages/sdk/test/paylink/golden-ticket.sandbox.test.ts",
      title: "proves and verifies; the public inputs are the vector the server rebuilds",
      proves: "The proof fails for another owner and for a link below the minimum.",
    },
    offerUnread: {
      file: screen,
      title: "a failed offer read offers retry, and never starts the paid signup on a guess",
      proves:
        "A failed read starts nothing and can be tried again. A confirmed lack of tickets opens the ordinary sign-up.",
    },
    belowMinimum: {
      file: screen,
      title: "a note below the threshold keeps the ticket signup shut and names the minimum",
      proves: "The account option is disabled and the Ethereum option still opens.",
    },
    noVoucher: {
      file: screen,
      title: "a spent voucher opens the ordinary signup even with a ticket on offer",
      proves: "The ticket sign-up never starts without a voucher.",
    },
    resumes: {
      file: activation,
      title: "resumes an open registration or a saved account, never a link it cannot read",
      proves:
        "A saved account or an open registration marks the link's sign-up as resumable. It does not open the sign-up.",
    },
    linkSpent: {
      file: redeem,
      title: "spends no ticket on a link spent while its proof ran",
      proves: "The wallet reads the link again after the proof and never calls the service.",
    },
    ticketSpent: {
      file: redeem,
      title: "remembers a ticket the service refused as spent, and still surfaces the refusal",
      proves: "The refusal reaches the user, and the browser remembers it.",
    },
    paused: {
      file: redeem,
      title: "reads a redeem the service paused meanwhile as unavailable, keeping the amount",
      proves: "A pause during the redeem is not an error.",
    },
    waits: {
      file: ticketClaim,
      title:
        "holds while the window is shut, then claims once it opens and the link stays running till it ends",
      proves: "No claim starts before the window opens, and one starts after.",
    },
    backsOff: {
      file: ticketClaim,
      title:
        "backs off after a failure a later try may get past, kept across a restart, and tries again",
      proves: "A second claim starts after the delay.",
    },
    termsLapsed: {
      file: `${web}/paylink/claim/claimFlow.test.ts`,
      title: "re-reads the signup at the tap: terms that lapsed claim nothing",
      proves: "A tap after the terms expire starts no claim.",
    },
  },
}
