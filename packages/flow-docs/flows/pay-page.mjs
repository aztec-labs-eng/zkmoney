const accountless = "packages/web-wallet/test/features/requests/accountlessRequest.test.ts"
const limits = "packages/web-wallet/test/features/deposit/externalWalletPayLimits.test.tsx"
const flows = "packages/wallet-features/src/flows"
const resolve = `${flows}/requests/accountlessRequest.ts#resolveAccountlessRequest`
const modal = "packages/web-wallet/src/ui/requests/ExternalWalletPayModal.tsx"
const modalCopy =
  "packages/wallet-features/src/requests/ExternalWalletPayModal/ExternalWalletPayModal.copy.ts"

export default {
  key: "pay-page",
  group: "Payments",
  order: 3,
  title: "Pay someone from outside zk.money",
  summary:
    "A payer with no account opens a request link or a name such as `alice.zk.money`, and pays from an Ethereum wallet. The funds go to a one-time deposit address, and the requester claims them as a private balance.",
  starts: "a payer with no account opens a request link.",
  done: "the requester's balance includes the funds.",
  docs: [
    "packages/docs/content/send-and-receive.md",
    "internal-docs/architecture/runtime-flows.md",
  ],

  // Colors: blue is zk.money's web app, gray is a person, teal is an off-chain service, orange is
  // Ethereum, purple is Aztec.
  actors: [
    ["payer", "Payer", "gray"],
    ["page", "Pay page", "blue"],
    ["resolver", "Oxide resolver", "teal"],
    ["ethereum", "Ethereum", "orange"],
    ["aztec", "Aztec", "purple"],
    ["requester", "Requester's wallet", "blue"],
  ],
  steps: [
    {
      from: "payer",
      to: "page",
      label: "open the link",
      say: "The page shows who asks, how much and the note. It needs no account.",
      code: [`${flows}/requests/requestLandingFlow.ts#landingPacket`],
    },
    {
      from: "page",
      to: "ethereum",
      label: "check the requester's name",
      dash: true,
      say: "The page asks the Registry if the name still belongs to the account in the link.",
      code: [resolve],
    },
    {
      from: "page",
      to: "resolver",
      label: "get a deposit address",
      dash: true,
      say: "The page uses the address in the link while it is unpaid. If not, the resolver gives a fresh one.",
      code: [resolve],
    },
    {
      from: "page",
      to: "payer",
      label: "show the amount and the fee",
      screen: "sheet",
      say: "Pay with a wallet opens the sheet. A fixed amount includes the deposit fee.",
      code: [modal],
    },
    {
      from: "payer",
      to: "page",
      label: "pick a wallet or the address",
      screen: "method",
      say: "The payer connects an Ethereum wallet, or copies the address and pays from anywhere.",
      code: [`${flows}/requests/payFlow.ts#pay`],
    },
    {
      from: "payer",
      to: "ethereum",
      label: "send the tokens",
      say: "A plain token transfer goes to the deposit address. This payment is public on Ethereum.",
    },
    {
      from: "requester",
      to: "ethereum",
      label: "find the payment",
      dash: true,
      say: "The requester's wallet derives the same address and reads its balance.",
      code: ["packages/front-core/src/oxide/resolverPayments.ts"],
    },
    {
      from: "requester",
      to: "aztec",
      label: "publish the sweep",
      say: "The resolver does not publish its addresses, so the requester's wallet does. A link's own address is published already.",
      code: ["packages/front-core/src/engine/deposits/sipaBroadcasts.ts#sipaBroadcasts"],
    },
    {
      from: "ethereum",
      to: "aztec",
      label: "sweep into the bridge",
      say: "An Oxide relayer sweeps the address into the bridge, as in a deposit.",
    },
    {
      from: "requester",
      to: "aztec",
      label: "claim the funds",
      say: "The funds become a private balance. If the link held the address, the request turns paid.",
      code: ["packages/front-core/src/engine/messaging/requests.ts#resolveRequests"],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    sheet: { path: "/dev/mock/pay/pay-sheet" },
    method: {
      path: "/dev/mock/pay/pay-sheet",
      steps: [{ action: "click", testId: "deposit-select-continue" }],
    },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "tag_link",
      at: 1,
      when: "The payer opens alice.zk.money",
      then: "The site redirects to that name's pay page. The payer types any amount.",
      tests: ["standing"],
      code: [
        "iac/modules/app-tier/function/tag-redirect.js.tftpl",
        `${flows}/requests/requestLandingFlow.ts#landingPacket`,
      ],
    },
    {
      id: "split",
      at: 1,
      when: "The payer opens the link of a split bill",
      then: "They pick their share first. The requester's wallet learns which address pays that share.",
      tests: ["splitAddress"],
      code: [`${flows}/splits/splitLandingFlow.ts#openSplitLandingFlow`],
    },
    {
      id: "expired",
      at: 1,
      when: "The request expired or is for another network",
      then: "The page gives the reason and offers no payment.",
      tests: ["invalid"],
      code: [`${flows}/requests/requestLandingFlow.ts#resolvePanel`],
    },
    {
      id: "unknown_name",
      at: 2,
      when: "Nobody holds the name in a tag link",
      then: "The page says there's no zk.money account with this name. It offers no payment.",
      tests: ["unregistered"],
      code: [`${flows}/requests/requestLandingFlow.ts#standingProblem`],
    },
    {
      id: "name_moved",
      at: 2,
      when: "The name now belongs to another account",
      then: "The page refuses the link and offers no payment.",
      tests: ["moved"],
      code: [resolve],
    },
    {
      id: "name_unchecked",
      at: 2,
      when: "The name cannot be looked up, but the link has an address",
      then: "The page warns the payer to check with the requester. They can still pay.",
      tests: ["unchecked"],
      code: [resolve],
    },
    {
      id: "used_address",
      at: 3,
      when: "The link's address was already paid",
      then: "The page asks the resolver for a fresh address.",
      tests: ["used", "fresh"],
      code: [resolve],
    },
    {
      id: "no_address",
      at: 3,
      when: "The resolver does not answer",
      then: "The page says it couldn't prepare a payment address and offers Try again.",
      tests: ["resolverDown"],
      code: [resolve],
    },
    {
      id: "over_limit",
      at: 4,
      when: "The amount is over the deposit limit",
      then: "The sheet holds Copy and Show, and tells the payer to ask for a smaller request.",
      tests: ["overLimit"],
      code: [modal],
    },
    {
      id: "has_account",
      at: 4,
      when: "The payer picks Pay with zk.money",
      then: "They log in or create an account, then pay from a private balance with no fee.",
      tests: ["landing"],
    },
    {
      id: "other_way",
      at: 4,
      when: "The payer uses the requester's bank or payment app",
      then: "They tell the requester they paid. The request turns paid once the requester confirms it.",
      tests: ["otherWay"],
      code: [`${flows}/requests/requestLandingFlow.ts#openAccountlessRequestFlow`],
    },
    {
      id: "other_chain",
      at: 5,
      when: "The payer's funds are on another chain",
      then: "They can bridge them in if the link asks for any amount. A fixed amount needs Ethereum.",
      tests: ["openAmount", "refunded"],
      code: [`${modal}#routes`],
    },
    {
      id: "pays_twice",
      at: 6,
      when: "The payer opens the link again after they paid",
      then: "The sheet warns that a payment may be on its way. They must select Pay again to go on.",
      tests: ["warnsTwice"],
      code: [`${flows}/requests/unresolvedPayment.ts#holdPayment`],
    },
    {
      id: "below_fee",
      at: 6,
      when: "The payer sends no more than the deposit fee",
      then: "No sweep can move the payment. The sheet states the minimum before they pay.",
      tests: ["belowFee"],
      code: [`${modalCopy}#minimum`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/requests/requestLandingFlow.ts#openAccountlessRequestFlow",
      "packages/wallet-features/src/flows/requests/payFlow.ts#openPayFlow",
      "packages/wallet-features/src/flows/deposit/fundFromWalletFlow.ts#openFundFlow",
    ],
    inUi: [
      "The pay sheet decides when to block a second payment.",
      "The pay sheet checks the amount, the fee and the limit.",
    ],
    closest: {
      file: "packages/app-e2e/src/resolver_service.test.ts",
      title:
        "resolves a name to a fresh SIPA for each lookup, and the recipient derives each one from its own key",
      misses: "The payment, the sweep and the claim.",
    },
    verdict: "add",
    why: "The resolver, not the requester's wallet, picks the address that this page shows. No test pays such an address and checks that the wallet finds the payment. If it did not, the funds would wait at an address that nobody watches.",
    next: "Open a tag's pay page, send DAI from an Ethereum key to the address it shows, and expect the requester's balance to go up.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    unregistered: {
      file: "packages/front-core/test/services/RegistryTagResolver.test.ts",
      title: "returns notFound for an unregistered name",
      proves: "A name that nobody holds resolves to no account.",
    },
    resolverDown: {
      file: "packages/wallet-features/test/flows/requests/requestLandingFlow.test.ts",
      row: "any other failure",
      proves: "A failed lookup shows an error with no payment, and the payer can try again.",
    },
    belowFee: {
      file: "packages/web-wallet/test/features/deposit/sipa/sipaFundingTx.test.ts",
      title: "refuses a send at or below the quoted fee, naming the fee in the sent token",
      proves: "The wallet refuses to send an amount that the fee takes whole.",
    },
    landing: {
      file: "packages/web-wallet/e2e/payments/request.spec.ts",
      title: "request link: minted from Receive, read by a browser with no account",
      proves:
        "A visitor sees the request, both ways to pay are ready, and Create account starts a signup. It stops before any payment.",
    },
    proof: {
      file: "packages/app-e2e/src/name_resolution.test.ts",
      title:
        "resolves a registered name with the real SIPA registry stack and resolver circuit proof",
      proves: "A registered name resolves on Ethereum to a proven deposit address.",
    },
    fresh: {
      file: "packages/app-e2e/src/resolver_service.test.ts",
      title:
        "resolves a name to a fresh SIPA for each lookup, and the recipient derives each one from its own key",
      proves: "The real resolver gives a new address each time, and the recipient can find it.",
    },
    standing: {
      file: "packages/wallet-features/test/flows/requests/requestLandingFlow.test.ts",
      title: "stands a bare pay page for any amount to its tag",
      proves: "A pay page with no request asks for any amount. It does not cover the redirect.",
    },
    otherWay: {
      file: "packages/wallet-features/test/flows/requests/requestLandingFlow.test.ts",
      title: "tells the requester the link's request and the way, then shows it paid",
      proves: "The requester hears which request was paid and how.",
    },
    splitAddress: {
      file: "packages/wallet-features/test/flows/splits/splitLandingFlow.test.ts",
      title: "tells the requester of a named share's fresh address before it shows",
      proves: "The payer sees no address that the requester was not told of.",
    },
    invalid: {
      file: "packages/wallet-features/test/flows/requests/requestLink.test.ts",
      title: "flags expiry, wrong network, and wrong token",
      proves: "Each bad link gets its own reason.",
    },
    moved: {
      file: accountless,
      title: "refuses as another owner's when the pinned address is not in its history",
      proves: "A name that changed hands gets no payment.",
    },
    unchecked: {
      file: accountless,
      title: "keeps the QR when the @tag cannot be checked, and says so",
      proves: "The link's address stays usable, with a warning.",
    },
    used: {
      file: accountless,
      title: "asks the resolver when the embedded SIPA holds another accepted token",
      proves: "An address that holds funds is not offered again.",
    },
    overLimit: {
      file: limits,
      title: "holds copy and scan for a request over the limit, and keeps its address and amount",
      proves: "A request over the limit cannot be copied or scanned.",
    },
    openAmount: {
      file: limits,
      title: "lets an open request pick them",
      proves: "Only a request for any amount lets the payer pick the network and coin.",
    },
    warnsTwice: {
      file: limits,
      title: "sends a fixed request from the connected wallet to the payee's address",
      proves:
        "The wallet pays the right address, and the reopened link asks before a second payment.",
    },
    refunded: {
      file: "packages/front-core/test/engine/deposits/bridgeInTracker.test.ts",
      title: "reads an expired record until the provider reports its refund",
      proves: "A bridge that never fills is followed until its refund on the first chain.",
    },
  },
}
