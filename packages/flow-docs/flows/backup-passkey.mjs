const signUp = "packages/web-wallet/e2e/onboarding"
const rotation = "packages/front-core/test/core/rotation"
const sheets = "packages/wallet-features/test/flows/backupPasskey/backupScreen.test.ts"
const flows = "packages/wallet-features/src/flows/backupPasskey"
const engine = "packages/front-core/src/core/rotation/backupRotationFlow.ts"

// Each capture opens Settings on a backup fixture, then the Passkeys sheet on that fixture's screen.
const sheet = (fixture, id = fixture) => ({
  path: `/settings?flowFixture=success&backupFixture=${fixture}`,
  scenario: "activity",
  ready: "[data-testid=settings]",
  steps: [
    { action: "click", role: "button", name: "Passkeys", exact: false },
    { action: "waitFor", selector: `html[data-backup-screen=${id}]` },
  ],
})

export default {
  key: "backup-passkey",
  group: "Accounts",
  order: 2,
  title: "Add a backup passkey",
  summary:
    "A second passkey opens the same wallet. The happy path adds it from Settings: that installs a second key on Ethereum and moves the balance to a new Aztec address. A backup added at sign-up is a case, because the account starts with both keys and nothing moves.",
  starts: "a user with an active tag opens Settings, then Passkeys.",
  done: "both passkeys are installed, and the balance is on the two-key account.",
  docs: [
    "packages/docs/content/passkeys.md",
    "internal-docs/account/README.md",
    "internal-docs/account/secret-key.md",
    "internal-docs/account/l1-settled-depth.md",
  ],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["user", "User's passkeys", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["sipa", "One-time address (SIPA)", "orange"],
    ["account", "Ethereum account", "orange"],
  ],
  steps: [
    {
      from: "user",
      to: "wallet",
      label: "open Settings, then Passkeys",
      screen: "keys",
      say: "The sheet rates the account's protection and offers a backup passkey.",
      code: ["packages/wallet-features/src/backupPasskey/backupPasskeyEntry.ts#entryBlocks"],
    },
    {
      from: "wallet",
      to: "user",
      label: "create the backup passkey",
      screen: "intro",
      say: "The user picks a place for the backup, such as a phone, a password manager or a security key.",
      code: [`${flows}/backupPasskeyAdd.ts#startBackupAdd`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "seal the master key",
      say: "The wallet encrypts its master key with a secret only the backup can produce, and saves the attempt.",
      code: [`${flows}/backupPasskeyAdd.ts#sealBackup`],
    },
    {
      from: "user",
      to: "wallet",
      label: "approve with the sign-up passkey",
      screen: "approve",
      say: "The sign-up passkey signs the change: install the backup, and point the account at a new Aztec address.",
      code: [`${engine}#signRotation`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "broadcast the change",
      say: "A sponsored transaction tells the relayers about a one-time address. No funds go out until it lands.",
      code: [`${engine}#publishRotation`, `${flows}/rotationPublish.ts#publishRotationAddress`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "approve and pay",
      screen: "pay",
      say: "The fee leaves the balance as a withdrawal to that address. The same approval covers the later move where it can.",
      code: [`${engine}#fundRotation`],
    },
    {
      from: "relayer",
      to: "sipa",
      label: "release the withdrawal",
      screen: "adding",
      say: "A relayer releases the withdrawal on Ethereum. The user can close the sheet while it waits.",
    },
    {
      from: "relayer",
      to: "account",
      label: "sweep and install the backup",
      say: "One sweep installs the backup's key and updates the account's record. What the fees leave is bridged back.",
      code: [`${engine}#watchRotation`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "switch to the two-key account",
      say: "Once the sweep settles, the browser switches to the new address. The tag stays the same.",
      code: [`${flows}/rerootToPasskeySet.ts#rerootToPasskeySet`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "move the balance",
      screen: "finish",
      say: "The wallet cancels open paylinks, then sends the balance to the new address in sponsored transactions.",
      code: [`${engine}#moveRotation`],
    },
    {
      from: "wallet",
      to: "user",
      label: "show the account as protected",
      screen: "done",
      say: "Either passkey now opens the wallet, on any device that can reach it.",
      code: ["packages/wallet-features/src/identity/protectionLevel.ts#protectionLevel"],
    },
  ],

  // The capture server's backup fixtures. scripts/screens.mjs captures them.
  screens: {
    keys: sheet("keys"),
    intro: sheet("intro"),
    approve: sheet("approve"),
    pay: sheet("approve-pay", "approve"),
    adding: sheet("adding"),
    finish: sheet("finish"),
    done: sheet("done"),
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "at_sign_up",
      at: 1,
      when: "The user adds the backup during sign-up",
      then: "It is free. The registration installs both passkeys, so there is no new address and no move.",
      tests: ["signUp"],
      code: [`${flows}/signupBackupAdd.ts#addSignupBackup`],
    },
    {
      id: "not_ready",
      at: 1,
      when: "A withdrawal or a Savings move is still in flight",
      then: "The sheet lists what has to finish first. Nothing is created or charged.",
      tests: ["conditions"],
      code: ["packages/wallet-features/src/backupPasskey/backupPasskeyEntry.ts#entryBlocks"],
    },
    {
      id: "low_balance",
      at: 1,
      when: "The balance does not cover the network fee",
      then: "The sheet says Not enough balance and shows how much is needed.",
      tests: ["conditions"],
    },
    {
      id: "same_manager",
      at: 2,
      when: "The backup lands in the sign-up passkey's manager",
      then: "The wallet refuses it and sends the user back to pick another place.",
      tests: ["sameManager"],
      code: ["packages/passkey-web/src/rules/backupAdmission.ts#sameBackupManager"],
    },
    {
      id: "approval_closed",
      at: 4,
      when: "The user closes the approval prompt",
      then: "The sheet stays on the approval and says that nothing was charged.",
      tests: ["approvalClosed"],
    },
    {
      id: "conflict",
      at: 5,
      when: "The account's keys changed on another device",
      then: "The add stops before it pays, and the user can start again.",
      tests: ["conflict"],
    },
    {
      id: "stranded",
      at: 8,
      when: "The funds arrive but the signed change can no longer run",
      then: "The funds stay at the one-time address. Recover money sends them back.",
      tests: ["keepsFunds", "recovered"],
      code: [`${engine}#recoveryState`],
    },
    {
      id: "reorg",
      at: 9,
      when: "Ethereum drops the sweep after the switch",
      then: "The wallet stays on the new account and waits for the relayer to sweep again.",
      tests: ["reorg"],
      code: [`${engine}#resumeRotation`],
    },
    {
      id: "other_browser",
      at: 9,
      when: "Another browser is signed in to the old account",
      then: "It finds the change, switches to the two-key account and reloads.",
      tests: ["otherBrowser"],
      code: [
        "packages/wallet-features/src/flows/identity/movedAccountCatchUp.ts#catchUpMovedAccount",
      ],
    },
    {
      id: "paylinks",
      at: 10,
      when: "The old account has open paylinks",
      then: "The wallet cancels them one by one, and their funds move with the balance.",
      tests: ["paylinks"],
    },
    {
      id: "move_declined",
      at: 10,
      when: "The user closes an approval during the move",
      then: "The rest of the balance stays on the old account until the user approves again.",
      tests: ["moveDeclined"],
      code: [`${engine}#retryMove`],
    },
    {
      id: "lost_first",
      at: 11,
      when: "The user loses the sign-up passkey",
      then: "The backup alone signs in on a new browser and shows the same balance.",
      tests: ["settings"],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/backupPasskey/backupPasskeyAdd.ts#startBackupAdd",
      "packages/front-core/src/core/rotation/backupRotationFlow.ts#signRotation",
      "packages/front-core/src/core/rotation/backupRotationFlow.ts#fundRotation",
      "packages/wallet-features/src/flows/backupPasskey/backupRotationTask.ts#backupRotationWork",
    ],
    inUi: [
      "A component runs the add, sign and fund steps in order.",
      "The passkey service is part of the web app.",
    ],
    closest: {
      file: "packages/app-e2e/src/e2e_add_passkey.light.test.ts",
      title: "adds passkey B, and B refunds the new address",
      misses:
        "The wallet's saved progress, a resume after a reload and the switch to the new account.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already adds a backup from Settings and opens the wallet with it alone. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    settings: {
      file: `${signUp}/backup-recovery.spec.ts`,
      title: "a backup passkey alone opens its wallet on a wiped browser, funds and all",
      proves:
        "The whole path from Settings: create, approve, pay, sweep and move. The backup alone then opens the wallet.",
    },
    signUp: {
      file: `${signUp}/backup-signup.spec.ts`,
      title: "onboarding: a backup passkey at sign-up installs both keys",
      proves:
        "The Ethereum account holds two keys, and the backup signs in on the same browser without the first.",
    },
    protocol: {
      file: "packages/app-e2e/src/e2e_add_passkey.light.test.ts",
      title: "adds passkey B, and B refunds the new address",
      proves:
        "The real relayer runs the withdrawal and the add. The record names the new address, and the deposit is claimed there.",
    },
    keepsFunds: {
      file: "packages/sdk/test/services/passkeyRotation.sandbox.test.ts",
      title:
        "a consumed nonce is a conflict, and a forced sweep fails its record check and keeps the funds",
      proves: "A change that can no longer run reverts and leaves the funds at the address.",
    },
    conditions: {
      file: "packages/wallet-features/test/backupPasskey/backupPasskeyEntry.test.ts",
      title: "marks each unmet condition with what clears it and what its words need",
      proves: "Each condition that holds the add is listed with its way out.",
    },
    sameManager: {
      file: "packages/passkey-web/test/backupCreation.test.ts",
      title:
        "refuses a backup in the sign-up passkey's manager, forgets it, and admits another manager or a key",
      proves: "Only a different manager or a security key is accepted.",
    },
    approvalClosed: {
      file: sheets,
      title: "keeps a closed approval on step 2 as C3, and raises an unknown one over it as C5",
      proves: "A closed approval stays on its step with nothing charged.",
    },
    conflict: {
      file: `${rotation}/backupRotationPublish.test.ts`,
      title: "marks a conflict when the keys moved, and installed when the change already ran",
      proves: "Changed keys stop the add before anything is published.",
    },
    recovered: {
      file: `${rotation}/backupRotationRecovery.test.ts`,
      title:
        "ends a stranded attempt at recovered once its recovery is settled, and a reload reads it",
      proves: "The attempt ends only once the recovery is settled on Ethereum.",
    },
    reorg: {
      file: `${rotation}/backupRotationRecheck.test.ts`,
      title:
        "marks a dropped sweep gone, keeps the re-root, and clears the mark once a re-sweep settles",
      proves: "A dropped sweep does not undo the switch.",
    },
    otherBrowser: {
      file: "packages/web-wallet/test/app/movedAccountCatchUp.test.ts",
      title:
        "adopts the two-key account: commit, then the record and snapshot under it, the identity moved, the page reloaded",
      proves: "A browser left on the old account moves to the new one.",
    },
    paylinks: {
      file: `${rotation}/backupRotationPaylinks.test.ts`,
      title:
        "takes back each open link, one refund at a time, and plans the move once every refund is checkpointed",
      proves: "The move waits for every paylink refund.",
    },
    moveDeclined: {
      file: `${rotation}/backupRotationMove.test.ts`,
      title: "waits for the user after a declined prompt, sending nothing until they try again",
      proves: "A closed prompt pauses the move, and a retry sends it.",
    },
  },
}
