const qa = "packages/web-wallet/e2e/migration/frozenTwoRollup.qa.ts"
const mount = "packages/web-wallet/test/features/migration/migrationDetectionMount.test.tsx"
const flows = "packages/wallet-features/src/flows"
const sdk = "packages/sdk/src/services/migration"
const copy = "packages/wallet-features/src/migration/upgradeCopy.ts"

export default {
  key: "upgrade",
  group: "Upgrades",
  order: 1,
  title: "Move to a new Aztec rollup",
  summary:
    "Aztec moves to a new rollup, and the old portal freezes. The user approves one upgrade. It points the tag at the new account, then moves the old balance out of the frozen portal and into the new one.",
  starts: "a user with funds on a frozen old version opens the new zk.money.",
  done: "the wallet shows Upgrade complete, and the new balance includes the moved funds.",
  docs: [
    "packages/docs/content/upgrades.md",
    "internal-docs/state-migration/metadata-migration.md",
    "internal-docs/state-migration/v5-snapshot-runbook.md",
    "internal-docs/oxide-periphery/migration-tests.md",
  ],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["user", "User", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "New Aztec rollup", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["old", "Old portal", "orange"],
    ["next", "New contracts", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "old",
      label: "check the old version",
      dash: true,
      say: "When the wallet opens, it reads what the account can still take out of the frozen portal.",
      code: [`${flows}/migration/probeAccountResiduals.ts#probeAccountResiduals`],
    },
    {
      from: "wallet",
      to: "user",
      label: "offer the upgrade",
      say: "While there are funds to move, Upgrade to keep using zk.money stands in for Home.",
      code: ["packages/web-wallet/src/ui/migration/upgradeFlow.tsx#UpgradeChoose"],
    },
    {
      from: "user",
      to: "wallet",
      label: "approve with the passkey",
      say: "One approval updates the account. Each batch of the account's own funds needs one more.",
      code: [`${flows}/migration/runMigrationQueue.ts#upgradeApprovals`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "build every proof",
      say: "The wallet builds all the proofs on this device. It sends nothing until they are done.",
      code: [`${flows}/migration/runMigrationQueue.ts#prepareMigrationQueue`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "broadcast the account update",
      say: "The new rollup carries the signed update to the relayers. It costs the user nothing.",
      code: [`${sdk}/migrationBootstrap.ts#prepareMigrationBootstrap`],
    },
    {
      from: "relayer",
      to: "next",
      label: "point the tag at the new account",
      say: "A relayer runs the update on Ethereum. The tag stays the same and now names the new account.",
    },
    {
      from: "next",
      to: "l2",
      label: "L1 to L2 message",
      say: "The message tells the new rollup that the account is registered. The funds can move now.",
      code: [`${sdk}/MetadataMigrationService.ts#subscribe`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "send the refunds",
      say: "Each batch goes out in its own transaction. The same transaction announces its deposit.",
      code: [`${sdk}/FrozenMetadataMigrationSource.ts#recoverRemaining`],
    },
    {
      from: "relayer",
      to: "old",
      label: "run the refund",
      say: "The old portal checks the proof and releases the funds. A subsidy contract pays the relayer.",
    },
    {
      from: "old",
      to: "next",
      label: "deposit into the new portal",
      say: "The funds enter the new portal in the same Ethereum transaction. The batch arrives in full.",
    },
    {
      from: "wallet",
      to: "l2",
      label: "claim the deposits",
      say: "The wallet claims each deposit. Upgrade complete shows, and Go to wallet opens Home.",
      code: [`${flows}/deposit/sipaTasks.ts#sipaClaim`],
    },
  ],

  // The upgrade's screens have no dev route, so none is captured.
  screens: {},

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "check_failed",
      at: 1,
      when: "The wallet cannot read the old version",
      then: "It says Couldn't check your old balance. The user can try again.",
      tests: ["checkFailed"],
    },
    {
      id: "not_final",
      at: 1,
      when: "An old deposit's Ethereum block is not final yet",
      then: "The deposit waits on the old network. A notification shows the amount.",
      tests: ["notFinal"],
    },
    {
      id: "empty",
      at: 2,
      when: "The old version holds no funds",
      then: "Home shows an upgrade banner. One approval updates the account, and no deposit follows.",
      tests: ["recordOnly", "recordDone", "frozen"],
      code: [`${copy}#upgradeBannerCopy`],
    },
    {
      id: "action",
      at: 2,
      when: "The user taps Send before the upgrade",
      then: "A sheet says Upgrade to send. Maybe later closes it, and the funds stay where they are.",
      tests: ["action", "frozen"],
      code: [`${copy}#actionUpgradeTitle`],
    },
    {
      id: "withdraw",
      at: 2,
      when: "The user taps Withdraw instead",
      then: "The wallet opens Withdraw for the old funds. The offer returns on the next launch.",
      tests: ["withdraw"],
      code: [`${flows}/migration/oldVersionWithdraw.ts#withdrawableSourceFor`],
    },
    {
      id: "refused",
      at: 3,
      when: "The user closes a passkey prompt",
      then: "The wallet says Your upgrade didn't finish. Nothing left the wallet, and Start again retries.",
      tests: ["refused"],
      code: [`${copy}#reopenScreen`],
    },
    {
      id: "leave",
      at: 3,
      when: "The user cancels during the approvals",
      then: "The wallet asks Leave upgrade? Stop upgrade ends it, and nothing is sent.",
      tests: ["leave"],
    },
    {
      id: "dust",
      at: 4,
      when: "An amount is too small for a batch",
      then: "It stays on the old version. A notification says it is too small to move.",
      tests: ["dust", "frozen"],
      code: [`${sdk}/FrozenMetadataMigrationSource.ts#selectFrozenBatch`],
    },
    {
      id: "stopped_update",
      at: 6,
      when: "The upgrade stops after the account update is sent",
      then: "The wallet says Something went wrong and offers Report this issue. No funds have moved.",
      tests: ["stoppedUpdate"],
      code: [`${copy}#reopenScreen`],
    },
    {
      id: "restart",
      at: 8,
      when: "The upgrade stops after some funds are sent",
      then: "Finish your upgrade shows. The wallet checks what went through, then Restart upgrade goes on.",
      tests: ["restart"],
      code: [`${copy}#reopenScreen`],
    },
    {
      id: "paylink",
      at: 9,
      when: "An open paylink still holds funds",
      then: "The funds go back to the balance of the user who made it, with no extra approval.",
      tests: ["frozen", "v5Paylink"],
    },
    {
      id: "no_announcement",
      at: 10,
      when: "The refund lands but its announcement does not",
      then: "The wallet sends the announcement again, up to 5 times in all. Then the upgrade stops.",
      tests: ["announcement"],
      code: [`${sdk}/FrozenMetadataMigrationSource.ts#MAX_MIGRATION_ANNOUNCEMENTS`],
    },
    {
      id: "closed",
      at: 11,
      when: "The user reloads the page while the deposits arrive",
      then: "The upgrade finishes on its own, with no new approval.",
      tests: ["settlement", "frozen"],
    },
    {
      id: "fresh_device",
      at: 11,
      when: "The upgraded account opens on a new device",
      then: "The device rebuilds the same balance from chain data alone.",
      tests: ["settlement"],
    },
  ],

  headless: {
    interface: "no",
    calls: [
      "packages/wallet-features/src/flows/migration/probeAccountResiduals.ts#probeAccountResiduals",
      "packages/wallet-features/src/flows/migration/createWebMetadataMigration.ts#createWebMetadataMigration",
      "packages/wallet-features/src/flows/migration/gatedMigration.ts#runGatedMigrationQueue",
    ],
    inUi: [
      "One component runs the whole upgrade: it finds old balances, quotes, locks, runs the queue and resumes it.",
    ],
    closest: {
      file: "packages/front-core/test/e2e/metadataSettlement.e2e.ts",
      title: "resumes ${mode} migration and executes a recurring sponsored transaction",
      misses: "The search for old balances, the quotes, the lock and the queue.",
    },
    verdict: "repair",
    why: "An upgrade moves an account's whole balance, and no working test runs it from the wallet. The manual test covers the whole path, but it expects no offer at launch, and the wallet now opens one.",
    next: "Update the manual UI test and run it before each upgrade. It needs a fresh sandbox with two rollups, so it does not fit CI for every PR.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    recordOnly: {
      file: mount,
      title: "offers the upgrade, counting the record update's one approval and a free network fee",
      proves: "With no funds to move, the upgrade asks for one approval and shows no amounts.",
    },
    recordDone: {
      file: mount,
      title: "ends on Upgrade complete without a balance, as nothing moved",
      proves: "An update alone finishes on Upgrade complete, with no amounts.",
    },
    dust: {
      file: mount,
      title: "names dust under a cent as such, never as nothing",
      proves: "The notification says an amount under a cent is too small to move.",
    },
    frozen: {
      file: qa,
      outdated: true,
      title: "frozen portal A on rollup 1 → B on rollup 2",
      proves:
        "Written to check the whole path: offer, approvals, refunds, the exact new balance and one Activity row. It expects no offer at launch, but the wallet now opens one, so it needs an update to pass.",
    },
    action: {
      file: mount,
      title: "titles the sheet for the action that asked for the upgrade",
      proves:
        "A request from Send titles the sheet Upgrade to send. It does not tap Send, or check that Maybe later closes the sheet.",
    },
    detection: {
      file: "packages/web-wallet/e2e/migration/detection.spec.ts",
      title: "portal roll A → B → C: Home offers A's residuals, Upgrade now moves the balance to C",
      proves:
        "Disabled. It covers a move between portals on one rollup, which has no upgrade today.",
    },
    settlement: {
      file: "packages/front-core/test/e2e/metadataSettlement.e2e.ts",
      title: "resumes ${mode} migration and executes a recurring sponsored transaction",
      proves:
        "The real relayer runs a free account update and tip-free refunds, through restarts on both sides.",
    },
    v5Paylink: {
      file: "packages/front-core/test/e2e/v5FrozenReads.e2e.ts",
      title: "refunds a payment link from a snapshot after the source node stops",
      proves: "A v5 paylink's funds still leave the frozen portal once the old node is gone.",
    },
    sourceEmpty: {
      file: "packages/app-e2e/src/inter_rollup.migration.ts",
      title:
        "left nothing in the source portals and nothing for a third party to finalize, and no recovery runs twice",
      proves: "Every seeded amount leaves the old portals, and no refund can run a second time.",
    },
    checkFailed: {
      file: mount,
      title: "reads a failed boot check as failed, and trying again checks once more",
      proves: "A failed check shows its own words, and a retry offers the upgrade.",
    },
    notFinal: {
      file: mount,
      title: "names deposits that wait for L1 finality",
      proves: "The notification names the amount that waits.",
    },
    withdraw: {
      file: mount,
      title: "shows 1 Choose on every launch, and Withdraw leaves it for Withdraw",
      proves: "Withdraw instead closes the offer, and the next launch shows it again.",
    },
    refused: {
      file: mount,
      title: "shows a refused approval while the scan after it is still running",
      proves: "A closed prompt leads to the screen that restarts the upgrade.",
    },
    leave: {
      file: mount,
      title:
        "holds the upgrade through every approval, and Cancel asks, then stops it sending nothing",
      proves: "Cancel asks first, and Stop upgrade aborts the run.",
    },
    stoppedUpdate: {
      file: mount,
      title:
        "opens a bug report from S3 for a run that sent no funds, and returns to S3 when it closes",
      proves: "A stop after the account update offers a report.",
    },
    restart: {
      file: mount,
      title: "offers to restart a submitted run only after checking what went through",
      proves: "A stop after funds were sent offers Restart upgrade.",
    },
    announcement: {
      file: "packages/sdk/test/services/migration/frozenAnnouncement.test.ts",
      title: "stops for the user once every announcement was dropped",
      proves: "The wallet announces a refunded batch up to its limit, then stops.",
    },
  },
}
