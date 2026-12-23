const e2e = "packages/web-wallet/e2e/onboarding"
const relayer = "packages/app-e2e/src/e2e_registration_relayer_submission.light.test.ts"
const unit = "packages/web-wallet/test/features/registration"
const flows = "packages/wallet-features/src/flows"
const front = "packages/front-core/src"

export default {
  key: "signup",
  group: "Accounts",
  order: 1,
  title: "Create an account and claim a name",
  summary:
    "A visitor gets a tag, creates a passkey and sends one small deposit. That deposit pays a relayer to register the tag and deploy the account on Ethereum. The rest becomes the opening balance.",
  starts: "a visitor with no account opens zk.money or a claim link.",
  done: "the Name Registry on Ethereum names the account as the tag's owner, and Home is open.",
  docs: [
    "packages/docs/content/get-started.md",
    "internal-docs/account/README.md",
    "internal-docs/architecture/runtime-flows.md",
    "packages/backend/account-service/README.md",
  ],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["user", "User", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["service", "Account service", "teal"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["l1", "Ethereum", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "service",
      label: "draw a random tag",
      screen: "landing",
      say: "Create account draws a random tag. The user can shuffle it or choose their own.",
      code: [`${flows}/onboarding/signupFlow.ts#createDrawnWallet`],
    },
    {
      from: "user",
      to: "wallet",
      label: "create a passkey",
      screen: "passkey",
      say: "One passkey prompt gives the wallet the secret that all of the account's keys come from.",
      code: [`${flows}/onboarding/signupFlow.ts#createAccountStep`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "rate the passkey",
      screen: "ready",
      say: "The wallet shows how well the passkey protects the account. A backup passkey is free here and optional.",
      code: ["packages/wallet-features/src/identity/protectionLevel.ts#protectionLevel"],
    },
    {
      from: "wallet",
      to: "service",
      label: "claim the tag",
      screen: "activate",
      say: "The account service signs that this account may register the tag, and at what fee.",
      code: [
        `${flows}/onboarding/signupFlow.ts#acquireAndClaim`,
        `${flows}/onboarding/tagClaim.ts#claimWith`,
      ],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "derive a one-time deposit address",
      say: "The address commits to the tag, the account and the fee. The wallet saves the registration, so a reload keeps it.",
      code: [`${front}/oxide/oxideRegistration.ts#deriveRegistrationAddress`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "broadcast the registration",
      screen: "deposit",
      say: "Opening the deposit sheet fixes the tag. A sponsored transaction then tells the relayers about the address.",
      code: [
        `${flows}/onboarding/activationHomeFlow.ts#openActivationHomeFlow`,
        `${front}/engine/registration/registrationBroadcast.ts#createRegistrationBroadcaster`,
      ],
    },
    {
      from: "user",
      to: "l1",
      label: "send the activation deposit",
      say: "The sheet asks for $1 for a random tag, or $5 for a chosen one. The user sends it on Ethereum.",
      code: ["packages/core/src/constants/registration.ts#REGISTRATION_ASK_DEPOSIT_TOTAL"],
    },
    {
      from: "wallet",
      to: "l1",
      label: "read the deposit",
      dash: true,
      screen: "funded",
      say: "Once the deposit covers the signed price, the wallet opens. The tag is still being registered.",
      code: [`${flows}/registration/registrationTasks.ts#registrationIdentity`],
    },
    {
      from: "l2",
      to: "relayer",
      label: "registration operation",
      dash: true,
      say: "Any Oxide relayer can pick up the operation.",
    },
    {
      from: "relayer",
      to: "l1",
      label: "deploy, register, install the key",
      say: "One sweep deploys the Ethereum account, registers the tag and installs the passkey's key. The deposit pays the fee.",
    },
    {
      from: "l1",
      to: "l2",
      label: "bridge the opening balance",
      say: "The rest of the deposit enters the portal for the new account.",
    },
    {
      from: "wallet",
      to: "l1",
      label: "read the Name Registry",
      dash: true,
      screen: "home",
      say: "The Registry names this account as the tag's owner, so the wallet marks the tag as active.",
      code: [`${front}/oxide/oxideRegistration.ts#resumeOxideRegistration`],
    },
  ],

  // The sign-up mocks and the capture server's registration fixtures. scripts/screens.mjs captures
  // them.
  screens: {
    landing: { path: "/claim", scenario: "onboarding", ready: "[data-testid=create-wallet]" },
    passkey: {
      path: "/claim?mock=creating&handle=demo",
      scenario: "onboarding",
      ready: ".ww-invite",
    },
    ready: {
      path: "/claim?mock=ready&handle=demo",
      scenario: "onboarding",
      ready: "[data-testid=signup-passkey-ready]",
    },
    activate: {
      path: "/?mock=draft&handle=demo",
      scenario: "onboarding",
      ready: "[data-testid=activation-draft]",
    },
    deposit: {
      path: "/?flowFixture=success&registrationFixture=awaiting&identityFixture=pending",
      scenario: "activity",
      ready: 'button:has-text("Deposit $5")',
      steps: [
        { action: "click", selector: 'button:has-text("Deposit $5")' },
        { action: "waitFor", role: "dialog" },
      ],
    },
    funded: {
      path: "/?flowFixture=success&registrationFixture=funded&identityFixture=pending",
      scenario: "activity",
      ready: ".ww-shell",
    },
    home: { path: "/" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "claim_link",
      at: 1,
      when: "The visitor arrives with a claim link",
      then: "The link brings its own tag, so nothing is drawn. The rest of the sign-up is the same.",
      tests: ["happy"],
    },
    {
      id: "no_passkeys",
      at: 2,
      when: "The browser does not support passkeys",
      then: "The sheet explains it and turns Deposit off. No account is made.",
      tests: ["unsupported"],
    },
    {
      id: "no_authenticator",
      at: 2,
      when: "An iPhone has nowhere to save a passkey",
      then: "A card names the problem, with a retry and a way back to the drawn tag.",
      tests: ["noAuthenticator"],
    },
    {
      id: "not_synced",
      at: 2,
      when: "The laptop's manager cannot back the passkey up",
      then: "The wallet refuses the passkey, says how to delete it and offers a phone or a security key.",
      tests: ["refusedManager"],
    },
    {
      id: "prompt_closed",
      at: 2,
      when: "The user closes the passkey prompt",
      then: "Nothing is made. A laptop opens the sheet again, and a phone returns to its button.",
      tests: ["promptClosed"],
      code: [`${flows}/onboarding/createFailure.ts#classifyCreateFailure`],
    },
    {
      id: "claim_down",
      at: 4,
      when: "The account service does not answer",
      then: "The user retries with Claim @tag, with no second passkey prompt. No address exists yet.",
      tests: ["checkpoints"],
    },
    {
      id: "name_refused",
      at: 4,
      when: "The tag is registered, reserved or blocked",
      then: "The user goes back to pick another tag. The passkey is kept.",
      noTest:
        "The account service refuses the name, and tests prove that. No funds have moved, and the user can start again.",
      code: [`${flows}/onboarding/signupFlow.ts#steerAfterNameRefusal`],
    },
    {
      id: "reload",
      at: 5,
      when: "The user closes the tab before the deposit",
      then: "Home shows the same deposit address on the next visit, with no sign-up steps.",
      tests: ["checkpoints", "reenter"],
    },
    {
      id: "new_browser",
      at: 6,
      when: "The user moves to a new browser before the deposit",
      then: "One sign-in with the passkey opens the same deposit address.",
      tests: ["restore"],
    },
    {
      id: "never_broadcast",
      at: 6,
      when: "The broadcast never landed and the browser is gone",
      then: "Signing in restarts the sign-up, and it ends at the same address and account.",
      tests: ["restart"],
    },
    {
      id: "quote_lapsed",
      at: 7,
      when: "The signed price lapses before the deposit",
      then: "The wallet has the service sign it again before it shows the deposit sheet.",
      tests: ["renewed"],
      code: [`${flows}/onboarding/renewQuote.ts#renewRegistrationQuote`],
    },
    {
      id: "short",
      at: 8,
      when: "The deposit is below the signed minimum",
      then: "No sweep can run. Home shows how much more to send, and the funds stay at the address.",
      tests: ["short"],
    },
    {
      id: "no_relayer",
      at: 10,
      when: "No relayer sweeps the deposit",
      then: "The user submits the same sweep from an Ethereum wallet with Finish registration.",
      tests: ["selfSweep"],
      code: [`${flows}/registration/registrationSweep.ts#runRegistrationSweep`],
    },
    {
      id: "lost_race",
      at: 12,
      when: "Someone else registers the tag first",
      then: "Home says Tag not available, and that the account and funds are safe. The user claims a new tag.",
      tests: ["lostRace"],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/onboarding/signupFlow.ts#openSignupFlow",
      "packages/wallet-features/src/flows/onboarding/activationHomeFlow.ts#openActivationHomeFlow",
    ],
    inUi: ["The passkey service that sign-up runs on is part of the web app."],
    closest: {
      file: "packages/app-e2e/src/e2e_registration_relayer_submission.light.test.ts",
      title: "sweeps a broadcast registration: claims the name and deploys the account",
      misses: "The tag, the passkey, the account service and the saved record.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already signs up, pays the deposit and reaches Home, and others restart it at each step. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    happy: {
      file: `${e2e}/claim.spec.ts`,
      title: "onboarding: passkey → deposit-funded claim → home",
      proves:
        "The whole path from a claim link: passkey, claim, deposit, sweep and Home. The passkey then signs in on a wiped browser.",
    },
    drawn: {
      file: `${e2e}/drawn-tag.spec.ts`,
      title: "a fresh visitor enters on a drawn tag after one passkey prompt",
      proves: "Create account draws a tag, and one passkey leads to Home with the deposit due.",
    },
    earned: {
      file: `${e2e}/earned-tag.spec.ts`,
      title: "onboarding: an earned tag signs the reduced schedule and sweeps at ${funding.name}",
      proves:
        "The reduced deposit registers the tag, at the asked total and at the signed minimum.",
    },
    checkpoints: {
      file: `${e2e}/recovery.spec.ts`,
      title: "registration checkpoints: a fault at every phase boundary still converges",
      proves:
        "A failed claim leaves no record and retries without a prompt. A reload keeps the address, and the tag still settles.",
    },
    unsupported: {
      file: `${e2e}/invitation.spec.ts`,
      title: "a browser without passkey support is detected and explained",
      proves: "The sheet shows the reason and keeps Deposit disabled.",
    },
    noAuthenticator: {
      file: `${e2e}/no-platform-authenticator.spec.ts`,
      title:
        "an iPhone with no platform authenticator gets the card on Home's signup, with a retry and a way back",
      proves: "The card's retry asks for the passkey again, and Back returns to the drawn tag.",
    },
    refusedManager: {
      file: `${e2e}/laptop-creation.spec.ts`,
      title: "a manager that cannot back the passkey up is refused, with the phone a tap away",
      proves: "The refusal names the leftover passkey and opens the picker on phone or key.",
    },
    reenter: {
      file: `${e2e}/registration-entry.spec.ts`,
      title: "${entry} opens Home's deposit sheet for the unfunded registration",
      proves: "Every way back in opens the same address and skips the sign-up steps.",
    },
    restore: {
      file: `${e2e}/registration-restore.spec.ts`,
      title:
        "a sign-in with the ${passkey} passkey on a wiped browser resumes the unfunded registration",
      proves: "One prompt on a wiped browser returns the published deposit address.",
    },
    restart: {
      file: `${e2e}/registration-restart.spec.ts`,
      title:
        "a sign-in to a registration with no record restarts it, and its existing backup keeps the first account",
      proves: "With no broadcast on chain, the restarted sign-up keeps its address and account.",
    },
    sweep: {
      file: relayer,
      title: "sweeps a broadcast registration: claims the name and deploys the account",
      proves:
        "The real relayer registers the name, deploys the account, installs the key and bridges the rest.",
    },
    promptClosed: {
      file: "packages/web-wallet/test/features/onboarding/createFailure.test.ts",
      title: "re-opens the sheet on the option it ran, and leaves a phone on its button",
      proves: "A closed prompt is not shown as a refused passkey.",
    },
    renewed: {
      file: "packages/wallet-features/test/flows/onboarding/renewQuote.test.ts",
      title: "resolves renewed once the re-issued claim's terms are saved",
      proves: "The registration keeps waiting for its deposit, with a later deadline.",
    },
    short: {
      file: `${unit}/registrationSweep.test.ts`,
      title:
        "sweeps the stable a mainnet deposit holds only once it clears the floor after the swap",
      proves:
        "The manual sweep signs nothing for a short deposit, and runs once it is enough. It does not check Home's message.",
    },
    selfSweep: {
      file: `${unit}/registrationSweep.test.ts`,
      title: "sweeps a funded address and stamps the record and the rail with the sweep",
      proves: "The manual sweep is sent and saved on the registration.",
    },
    lostRace: {
      file: `${unit}/registrationRecords.test.ts`,
      title: "of a lost race retracts the identity in the same write",
      proves: "The registration closes as taken, and the notice names the lost tag.",
    },
  },
}
