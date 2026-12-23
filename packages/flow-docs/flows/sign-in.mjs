const e2e = "packages/web-wallet/e2e"
const unit = "packages/web-wallet/test"
const onboarding = "packages/wallet-features/src/flows/onboarding"
const engine = "packages/front-core/src/engine"

export default {
  key: "sign-in",
  group: "Accounts",
  order: 3,
  title: "Sign in and recover on another device",
  summary:
    "A user opens the wallet on a wiped browser or a new device. One passkey prompt gives the wallet its keys. The wallet finds the account on Ethereum, then rebuilds the balance and the history from the chains.",
  starts: "a user with an account and a passkey opens zk.money in a browser that holds no session.",
  done: "Home shows the account's balance, and the figure no longer shows as syncing.",
  docs: ["packages/docs/content/passkeys.md", "internal-docs/architecture/runtime-flows.md"],

  // Colors: blue is the wallet, gray is a person or an outside party, orange is Ethereum, purple is
  // Aztec.
  actors: [
    ["user", "User", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["passkey", "Passkey", "gray"],
    ["eth", "Ethereum", "orange"],
    ["l2", "Aztec", "purple"],
  ],
  steps: [
    {
      from: "user",
      to: "wallet",
      label: "tap Log in",
      screen: "landing",
      say: "The wallet looks for a saved session first. This browser has none, so the sign-in screen opens.",
      code: [`${onboarding}/signInFlow.ts#openSignInFlow`],
    },
    {
      from: "user",
      to: "wallet",
      label: "tap Show passkeys",
      say: "The user can also type a tag and tap Login. A passkey prompt opens only after a tap.",
    },
    {
      from: "wallet",
      to: "passkey",
      label: "ask for the passkey",
      say: "The browser shows its passkey prompt. The user picks the zk.money passkey.",
      code: [`${onboarding}/oxideOnboarding.ts#enterWithPasskey`],
    },
    {
      from: "passkey",
      to: "wallet",
      label: "signature and secret",
      dash: true,
      say: "The passkey returns a signature and a secret. The wallet derives the account's keys from the secret.",
    },
    {
      from: "wallet",
      to: "eth",
      label: "read the installed key",
      dash: true,
      say: "The signature fits two possible public keys. The account on Ethereum shows which one is real.",
      code: [`${onboarding}/oxideOnboarding.ts#installedKeyFor`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "find the account",
      say: "The wallet derives the possible master keys and keeps the one that an existing account uses.",
      code: [
        `${engine}/session/signIn.ts#signIn`,
        `${engine}/registration/recoveryProbes.ts#enterTiers`,
      ],
    },
    {
      from: "wallet",
      to: "eth",
      label: "read the tag's record",
      dash: true,
      say: "The Registry holds only a hash of the tag. The wallet checks the name the passkey carries against it.",
      code: [`${engine}/session/signIn.ts#claimedTag`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "save the session",
      say: "The wallet saves the session in this browser and opens Home.",
      code: ["packages/wallet-features/src/flows/identity/passkeyAccount.ts#adoptRecoveredAccount"],
    },
    {
      from: "wallet",
      to: "l2",
      label: "sync the private balance",
      dash: true,
      screen: "home",
      say: "The wallet reads the account's private notes. The balance shows as syncing until it settles.",
      code: [`${engine}/transfers/transferScan.ts#transferScan`],
    },
    {
      from: "wallet",
      to: "eth",
      label: "find past deposits",
      dash: true,
      say: "The wallet finds the account's deposits again, and claims any that still wait.",
      code: ["packages/wallet-features/src/flows/deposit/sipaTasks.ts#sipaScan"],
    },
    {
      from: "wallet",
      to: "l2",
      label: "rebuild the history",
      dash: true,
      screen: "activity",
      say: "The wallet reads past transfer events and fills Activity from them.",
      code: [`${engine}/transfers/transferEvents.ts#transferEvents`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    landing: { path: "/claim", scenario: "onboarding", ready: '[data-testid="have-wallet"]' },
    home: { path: "/", scenario: "activity", ready: '[data-testid="wallet-balance"]' },
    activity: { path: "/activity", scenario: "activity" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "cached",
      at: 1,
      when: "The browser still holds a session",
      then: "The wallet opens on Home with no sign-in screen and no passkey prompt.",
      tests: ["session"],
    },
    {
      id: "second_tab",
      at: 1,
      when: "The wallet is already open in another tab",
      then: "Use this tab moves the wallet here. A sent payment settles, and an unfinished proof ends as failed.",
      tests: ["takeover"],
      code: ["packages/web-wallet/src/platform/storage/activeTabLifecycle.ts#takeOver"],
    },
    {
      id: "stalled_tab",
      at: 1,
      when: "The other tab does not release the wallet",
      then: "The new tab waits. After 5 seconds it asks the user to close the other tab.",
      tests: ["stalled"],
      code: ["packages/web-wallet/src/ActiveTabGate/ActiveTabGate.tsx#ActiveTabGate"],
    },
    {
      id: "phone_made",
      at: 2,
      when: "A phone-made account opens on a laptop",
      then: "The laptop's passkey opens it from its row, from a typed tag, or from Unlock with passkey.",
      tests: ["laptop"],
    },
    {
      id: "cancel",
      at: 3,
      when: "The user cancels the sign-in",
      then: "The landing page returns. A passkey answer that arrives late saves nothing.",
      tests: ["cancel", "lateAnswer"],
    },
    {
      id: "not_here",
      at: 3,
      when: "The typed tag's passkey is not on this device",
      then: "A card says the device did not offer that passkey. Back returns to the sign-in screen.",
      tests: ["notHere"],
      code: [`${onboarding}/signInSettle.ts#classifyEntryFailure`],
    },
    {
      id: "slow_read",
      at: 5,
      when: "Ethereum does not answer within 5 seconds",
      then: "The wallet asks for the passkey a second time, and finds the real key from both answers.",
      tests: ["slowRead"],
    },
    {
      id: "backup",
      at: 5,
      when: "The user has only a backup passkey",
      then: "The backup opens the same account, and the funds are there.",
      tests: ["backup"],
      code: [`${onboarding}/oxideOnboarding.ts#backupNamedByHandle`],
    },
    {
      id: "no_wallet",
      at: 6,
      when: "No account uses this passkey",
      then: "The card says No wallet for this passkey. The user can pick another passkey or type a tag.",
      tests: ["noWallet"],
      code: [`${onboarding}/signInFlow.ts#openSignInFlow`],
    },
    {
      id: "confirm_tag",
      at: 7,
      when: "No name the wallet knows matches the record",
      then: "The wallet asks the user to type the tag. Home opens once the tag matches the record.",
      tests: ["confirm"],
      code: [`${onboarding}/tagClaim.ts#confirmTag`],
    },
    {
      id: "unfunded",
      at: 7,
      when: "The sign-up never got its deposit",
      then: "Home opens with the deposit sheet on the same address. The user does not sign up again.",
      tests: ["unfunded"],
      code: [`${engine}/registration/registrationRestore.ts#restoreRecordedRegistration`],
    },
    {
      id: "logout",
      at: 8,
      when: "The user logs out",
      then: "The session leaves this browser, for every rollup. The same passkey opens the account again.",
      tests: ["session", "logoutRollups"],
      code: ["packages/wallet-features/src/flows/identity/logout.ts#logout"],
    },
    {
      id: "climb",
      at: 10,
      when: "Old deposits and Savings moves replay on the new device",
      then: "The figures climb while they show as syncing. They never drop or pass the real balance.",
      tests: ["recovered"],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/onboarding/signInFlow.ts#openSignInFlow",
      "packages/wallet-features/src/flows/onboarding/oxideOnboarding.ts#enterWithPasskey",
    ],
    inUi: ["The web app's passkey service works out which key a passkey recovers."],
    verdict: "skip",
    why: "A UI E2E test in CI already signs in on a wiped browser and finds the same account and balances. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    recovered: {
      file: `${e2e}/savings/balances.spec.ts`,
      title: "savings: a recovered wallet climbs to its balances without jumping",
      proves:
        "A wiped browser signs in with one prompt and climbs to the same Main and Savings balances.",
    },
    session: {
      file: `${e2e}/onboarding/session-cache.spec.ts`,
      title:
        "a committed session reopens without a prompt, logs back in after a logout, and a logout removes it",
      proves: "A saved session needs no prompt, and a logout removes it.",
    },
    logoutRollups: {
      file: `${e2e}/onboarding/session-cache.spec.ts`,
      title: "a logout clears the session from every other rollup's database",
      proves: "No session survives a logout in another rollup's database.",
    },
    oldBrowser: {
      file: `${e2e}/onboarding/session-cache.spec.ts`,
      title: "an upgraded browser starts fresh and the passkey finds the account",
      proves:
        "A browser with an older build's storage starts signed out and finds the same account.",
    },
    laptop: {
      file: `${e2e}/onboarding/local-signin.spec.ts`,
      title: "a phone-made account opens on a laptop with this computer's passkey, one prompt each",
      proves: "The row, the typed tag and Unlock with passkey each take one prompt.",
    },
    backup: {
      file: `${e2e}/onboarding/backup-recovery.spec.ts`,
      title: "a backup passkey alone opens its wallet on a wiped browser, funds and all",
      proves: "The backup alone recovers the account and its funds.",
    },
    unfunded: {
      file: `${e2e}/onboarding/registration-restore.spec.ts`,
      title:
        "a sign-in with the ${passkey} passkey on a wiped browser resumes the unfunded registration",
      proves: "The first passkey and the backup each return to the same deposit address.",
    },
    cancel: {
      file: `${e2e}/onboarding/invitation.spec.ts`,
      title: "Log in opens the passkey prompt on /enter; cancelling returns to /claim",
      proves: "Log in leads to the prompt, and a cancel returns to the landing page.",
    },
    takeover: {
      file: `${e2e}/payments/takeover.spec.ts`,
      title: "takeover: a sent link settles in the new tab, a proving one ends as failed",
      proves: "The tab that takes over follows the old tab's sent payment to its end.",
    },
    stalled: {
      file: `${unit}/platform/storage/activeTabLifecycle.test.ts`,
      title: "reloads a tab whose database will not close, and the new tab waits on it",
      proves: "The new tab opens no database until the old tab lets go, and reports the wait.",
    },
    lateAnswer: {
      file: `${unit}/features/onboarding/signInFlow.test.ts`,
      title: "an entry reported after a cancel writes no identity and navigates nowhere",
      proves: "A passkey answer after a cancel changes nothing.",
    },
    notHere: {
      file: `${unit}/features/onboarding/signInResume.test.ts`,
      title: "a prompt that closed names the device with no retry; Back returns to a blank screen",
      proves: "A closed prompt for a typed tag names the device as the cause.",
    },
    slowRead: {
      file: `${unit}/features/onboarding/signInKeySettle.test.ts`,
      title: "a read that outlasts the budget falls back; its late answer changes nothing",
      proves:
        "A slow Ethereum read falls back to a second prompt, and its late answer changes nothing.",
    },
    noWallet: {
      file: `${unit}/features/onboarding/signInPolicy.test.ts`,
      title: "a passkey no anchor names is no wallet with no retry; Back prepares the screen again",
      proves: "A passkey with no account gets the No wallet card.",
    },
    confirm: {
      file: `${unit}/features/onboarding/signInResume.test.ts`,
      title: "opens on the selected tag, and its tag enters the wallet",
      proves: "The confirm step opens, and the confirmed tag enters the wallet.",
    },
  },
}
