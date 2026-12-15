# transfer-check

A small native Rust library and CLI that checks for incoming account activity without running the full PXE. It finds and authenticates incoming private `Transfer` events from the oxide token, SIPA deposits swept into the portal, and released pending withdrawals. It reads a check bundle exported by `mobile-engine` after each PXE sync, and reads new handshake announcements itself so it finds the first payment from a sender the PXE has never seen. It ignores notes.

See [internal-docs/mobile/transfer-check.md](../../../internal-docs/mobile/transfer-check.md) for the design rationale, parity test, and derivation maintenance policy.

## Files

- `src/lib.rs`: the library entry point (`check_transfers`) and UniFFI scaffolding that the Android and iOS apps call.
- `src/check.rs`: the background check orchestrator across L2 transfers, SIPA deposits, and L1 withdrawal releases, plus cursor updates.
- `src/format.rs`: notification wording, dollar formatting, and address truncation.
- `src/check_tests.rs`: unit tests covering cursors, L1 retry isolation, sender formatting, and private-event commitment verification.
- `src/main.rs`: the `transfer-check` CLI. It reads the handshakes announced to the recipient since `fromBlock`, adds 20 tags for each, queries `node_getPrivateLogsByTags` with all the tags, and prints each `Transfer` event as JSON. With `--confirm` it also reads `node_getTxEffect` for each event's tx.
- `src/bundle.rs`: the check bundle. `src/node.rs`: the node's JSON-RPC calls.
- `src/tags.rs`: message and announcement tags. `src/handshake.rs`: a new sender's tagging secret from its announcement.
- `src/decrypt.rs`: message decryption. `src/event.rs`: event messages. `src/transfer.rs`: the `Transfer` event.
- `src/sipa.rs`: the `SIPA` event, recipient commitments and the portal's `Deposit` logs. `src/withdrawal.rs`: pending withdrawals. `src/l1.rs`: the L1 JSON-RPC calls.
- `src/field.rs` and `src/poseidon2.rs`: field, curve and hash helpers.
- `demo.sandbox.ts`: the end-to-end driver on the local sandbox, and the export step.
- `vitest.config.mts`: runs the driver from `packages/sdk` and resolves its imports through the sdk package.
- `uniffi-bindgen.rs`: the UniFFI binding generator that each app's build script runs.
- `build-android.sh`: builds `libtransfer_check.so` (for `arm64-v8a` and `x86_64`) and generates the Kotlin bindings into `packages/mobile/modules/wallet-engine/android/transfer-check/`.
- `build-ios.sh`: builds `transfer_checkFFI.xcframework` and generates the Swift bindings into `packages/mobile/modules/wallet-engine/ios/transfer-check/`.
- `push-server.mts`: the server whose silent pushes wake the iOS app to run its check.

## Build for Android

1. Install the Rust targets and `cargo-ndk` once:
   `rustup target add aarch64-linux-android x86_64-linux-android && cargo install cargo-ndk`.
2. Build the native library and Kotlin bindings (git-ignored under `modules/wallet-engine/android/transfer-check/`):

   ```shell
   cd packages/mobile/transfer-check && ./build-android.sh
   ```

3. Build and install the Android app as usual (`packages/mobile/scripts/bootstrap.sh <env> --android`).

While the app is away, `TransferCheckJob` runs in an isolated `:check` process, which skips React Native startup (`plugins/withCheckProcess.js`). It runs at the pace Settings' "Check for payments" picked: every 20 minutes, every hour (the default) or every 3 hours. The first run comes one interval after the app leaves the screen. A visit to the app or a restart of the phone keeps a run already booked at the same pace. Each run posts its notifications on the `Activity` channel (`zkm-activity`). Follow logs with `adb logcat -s WalletTransferCheck:I`. To run a check now, leave the app and run `adb shell cmd jobscheduler run -f money.zk.mobile.staging <id>` with the booked job's id. The ids are 1514885889 (`JOB_A`) and 1514885890 (`JOB_B`), and only one is booked at a time. `adb shell cmd jobscheduler get-job-state money.zk.mobile.staging <id>` says which. A production build's package is `money.zk.mobile`.

## Run the parity test

1. Bootstrap the checkout once: `pnpm bootstrap build:sdk`.
2. Start the sandbox: `pnpm sandbox:up`. Docker is not needed for this check, so ignore a `zkmoney-api postgres` failure at the end.
3. Build the CLI: `cd packages/mobile/transfer-check && cargo build --release`.
4. Run the parity driver from the sdk package:

   ```shell
   cd packages/sdk
   pnpm exec vitest run --config ../mobile/transfer-check/vitest.config.mts
   ```

5. Delete the PXE stores the run leaves: `rm -rf packages/sdk/pxe-*`.

The driver runs three rounds. Bob holds his account alone in his own PXE, and it stays idle from each export until the CLI has run.

1. Round 1, a stranger. The export writes `out/bundle-round1.json` with no tags, since Bob's PXE knows no sender yet. Alice pays Bob 25 with the memo `first`. The CLI finds the payment through Alice's handshake announcement. Bob's PXE then syncs, and its `Transfer` events must equal the CLI's output.
2. Round 2, a known sender. The export writes `out/bundle-round2.json`: for each tagging secret that Bob's PXE used and that has a log, the next 20 siloed tags past its highest used index. Alice pays Bob 7 with the memo `second payment`. The CLI finds it through the bundle's tags, and the driver compares it with Bob's PXE again.
3. Round 3, deposits and a withdrawal. Alice withdraws 2 to a fresh L1 address, and the export writes `out/bundle-round3.json` with that withdrawal's id. Alice then announces a SIPA to Bob, as a resolver does. A relayer sweeps that SIPA and one that the bundle lists by its commitment, as a SIPA the app broadcast itself. The CLI runs twice on the same bundle. Before the release (`round3a`), it must find the announcement, which Bob's PXE must also find, and both sweeps, as the sdk's portal deposit returned them. After the release (`round3b`), it must report the release tx and the amount received, as the sdk's `L1WithdrawalFinalizationReader` reads them, and both deposits ready to claim.

Each bundle also holds Bob's address and address secret, the token address, the `Transfer` and `SIPA` event selectors, the node URL, and `fromBlock`, the block after Bob's PXE's synced block. For L1 it holds the L1 URL, `l1FromBlock`, the portals, the commitments of the SIPAs the app knows (`sipaCommitments`), the message keys of swept deposits not yet claimable (`pendingMessageKeys`), and the withdrawals the app saw mined (`withdrawals`: id, L2 block, recipient). The CLI output of each round goes to `out/round<n>-rust.json`.

Run the CLI on its own against a bundle with `./target/release/transfer-check out/bundle-round2.json [--from-block N] [--confirm]`. It reads L2 blocks from `fromBlock` (or `N`) and L1 blocks from `l1FromBlock`, each up to its chain's current block. It prints `{ checkedUpTo, l1CheckedUpTo, events, sipas, deposits, pendingMessages, withdrawals }` on stdout, so the next run can start after both, and a summary with its run time on stderr.

## The phones' check

The Android and iOS apps run the library's `check_transfers` in the background, with no page and no PXE.

The page exports the bundle (`packages/mobile-engine/src/app/transferCheck.ts`). Like the demo, it wraps `SiloedTag.compute` while the account is open. Five seconds after the PXE computes its last tag of a sync, the page asks the node which of those tags have a log up to the PXE's synced block. Then it sends the app a bundle with each unconstrained tagging secret and its sender's next index. That index is one past the highest index with a log. A secret with no log starts at the lowest index the PXE asked for. The bundle starts at the block after the PXE's synced one, since the sync stops a few blocks short of the tip. It also holds the node URL and API key, the token's decimals, the account's address secret, each contact's tag and the words of the app's receive notification.

Each run reads the next 20 tags of each sender, from the bundle's `fromBlock` to the node's tip. A payment uses two tags, one for its note and one for its `Transfer` event. The run also reads the handshakes announced in those blocks, and adds each new sender from index 0. Then it moves the bundle past what it read. `fromBlock` moves to the block after the tip, and each sender's index moves past its last log. The app saves the moved bundle if the file still holds the bundle it read. The next run then starts where this one ended, until the page exports a new one.

The run also reads L1, in one `eth_getLogs` for deposits and one for withdrawals, from the bundle's `l1FromBlock` to the L1 tip. For this, the page adds the L1 URL, the portals and the L1 block after its export to the bundle. It also adds the commitments of the account's deposit addresses, each deposit that the app saw swept but the L2 cannot claim yet, and each withdrawal that the portal has not released yet. A deposit reports once the L2 can claim it, and waits in the bundle's `pendingDeposits` until then. A withdrawal reports at its release. A Savings move is a withdrawal here, because the bell reports the release of its burn. `l1FromBlock` moves past the L1 tip. A failed L1 read leaves the L1 part of the bundle as it was, and the run's payments still report.

The run words each event as the bell does. A payment takes the bell's receive words, with the amount in dollars. It names the sender by the contact's tag, or falls back to the truncated address. A mint names the faucet. A deposit takes the bell's "Deposit complete" words, with the amount in the portal's `Deposit`. A withdrawal takes the words that the page wrote for its end at export time.

The app remembers each event it posted by its id, so it never posts one twice. A transfer's id is `<txHash>:<tagIndex>`, a deposit's is its L1→L2 message key, and a withdrawal's is its withdrawal id. It skips events whose `to` is not the account, such as the sender's own copy of a send.

### Known limits

- A run finds at most 10 payments from one sender, and the node returns at most 20 handshake announcements a call. A sender with more payments between two runs, or more new senders, goes unnoticed until the app opens.
- A run misses a payment that lands after a later payment from the same sender, because the sender's index already moved past it.
- A run reads up to the node's latest block. If a chain prune drops a payment that the run posted, the notification stays.
- The senders include the account's own payees, since the PXE computes their tags too. Their logs never decrypt, so they only add lookups.
- A run reads at most the last 10,000 L1 blocks, about 33 hours, as the sdk does. A phone off for longer misses what came before.
- The app claims a deposit only when it next opens. Only deposits to the account's own token's portal report, so each amount is in that token.
- A deposit to an address that the page has not exported does not report, such as an address that a resolver made after the export.
- A withdrawal reports only if the page saw its id before its last export. The page skips grouped withdrawals, bridge-outs and swaps, which the bell ends after the release.
- A release that lands before the page's last export, while the page still shows the withdrawal as pending, does not report.
- A deposit or a release that lands between the page's last export and the app's close shows in the bell and as a notification.

## Run it in the iOS app

The iOS app runs a background app refresh task (`TransferCheck.swift` in `packages/mobile/modules/wallet-engine/ios`). The page exports the bundle, as [the phones' check](#the-phones-check) says. The app saves it in a file that iOS lets the task read from the first unlock after a restart, and asks once to post notifications.

The task asks iOS to run it no sooner than Settings' "Check for payments" says: 20 minutes, an hour or 3 hours after the last run started or the app last left the screen, and an hour until Settings picks. iOS decides when the task runs, from how often the person opens the app, and often hours apart. It never runs the task on the simulator, or for an app swiped away in the app switcher.

### Build

1. Install the Rust targets once: `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`.
2. Build the library and its bindings. The script writes `transfer_checkFFI.xcframework` and `transfer_check.swift` to `packages/mobile/modules/wallet-engine/ios/transfer-check/`. Git ignores that folder, and `pod install` stops without it. It has no slice for Intel simulators.

   ```shell
   cd packages/mobile/transfer-check && ./build-ios.sh
   ```

3. Build the app for the dev environment and install it on the connected iPhone. Copy `packages/mobile-engine/.env.dev.example` to `.env.dev.local` and fill it. Then run, from the repository root:

   ```shell
   packages/mobile/scripts/bootstrap.sh dev
   ```

### Run a check

1. Open the app, sign in, and allow notifications. Wait for `[foreground] bundle saved: <n> senders`.
2. Leave the app with the Home gesture. Do not swipe it away. The app logs `[background] task scheduled`. It logs `task not scheduled` instead when Background App Refresh is off or Low Power Mode is on.
3. Send the account a payment.
4. Wait for iOS to run the task. To run it at once, start the app from Xcode before step 1 (Product > Run). Set the `zkmoney` scheme's Run configuration to Release first, because a Debug build needs Metro. After step 3, pause the app (Debug > Pause) and run:

   ```
   e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"money.zk.mobile.staging.transfer-check"]
   ```

   Then continue the app. iOS suspends an app soon after it leaves the screen, but not an app that Xcode's debugger started. A debugger attached later cannot run the command.

To read the steps, open Console on the Mac, pick the iPhone, and search for `category:transfer-check`. Each step ends with `at <ms>`, the time since the task started. The first and last steps also give the app's memory footprint and its peak, which iOS counts against the app's limit.

The app starts React Native only when iOS connects the app's scene (`SceneDelegate.swift`), which a launch for the task may skip. The memory lines show which happened.

The limits of [the phones' check](#the-phones-check) hold. The bundle is not sealed with the store key, which iOS opens only while the phone is unlocked. iOS encrypts the file itself with a key that opens at the first unlock after a restart.

### Wake the app with a silent push

A server can wake the app, in place of iOS's scheduler. `push-server.mts` keeps the APNs token of each iPhone that turned on **Check for payments while away** in Settings. Every 20 minutes it sends each one a silent push, and the app runs the same check as the task. The push carries nothing, and the server knows no account, so it pushes every iPhone. iOS may still hold back or drop a silent push. It delivers none to an app swiped away in the app switcher, or after the switch is turned off.

A push to an app that iOS ended, and that nobody swiped away, starts the app in the background. Its memory lines show whether React Native started.

1. Create an APNs key. In Apple Developer, open Certificates, IDs & Profiles > Keys, and add a key with Apple Push Notifications service (APNs). Download its `.p8` file and note its key ID.
2. Start the server on the Mac. Give it an https address that the iPhone can reach, such as an ngrok tunnel:

   ```shell
   cd packages/mobile/transfer-check
   APNS_KEY_FILE=~/AuthKey_ABC123.p8 APNS_KEY_ID=ABC123 node push-server.mts
   ```

   Then, in a second terminal:

   ```shell
   ngrok http 8787
   ```

3. Build the app with that address, as [Build](#build) step 3 does. The build adds the Push Notifications capability. If signing fails, add it to the App ID in Xcode, under Signing & Capabilities.

   ```shell
   TRANSFER_CHECK_PUSH_SERVER=https://<the tunnel's host> packages/mobile/scripts/bootstrap.sh dev
   ```

4. Open the app, sign in, and turn on **Check for payments while away** in Settings. The app logs `[push] token registered`, and the server logs `registered <token>`.
5. Leave the app with the Home gesture. To push at once, run `curl -X POST localhost:8787/push`. The app logs `push started`, then the steps of [Run a check](#run-a-check). It runs no check for a push that comes while the app is open.

A failed registration shows only in the app's `[push]` lines in Console. Turning the switch off, or signing out, stops the pushes to the app.

The server's other settings are environment variables:

- `APNS_TEAM_ID`: the app's team, `YL5MS3Z639` by default.
- `APNS_TOPIC`: the app's bundle ID, `money.zk.mobile.staging` by default.
- `APNS_HOST`: the sandbox by default, for a build that Xcode signs for development. A TestFlight or App Store build needs `https://api.push.apple.com`.
- `PUSH_EVERY_MINUTES`: 20 by default. Apple asks for no more than 2 or 3 silent pushes an hour.
- `PORT`: 8787 by default.
- `TOKENS_FILE`: `push-tokens.json` beside the server by default, which git ignores. The server drops a token when APNs answers 410 or `BadDeviceToken`.
- `PUSH_KIND`: `silent` by default. `alert` sends the alert push of [Show a payment from an alert push](#show-a-payment-from-an-alert-push).
- `ALERT_LEVEL`: the alert push's interruption level, `active` by default. `passive` tests whether iOS honors the extension raising a payment to `active`.

### Show a payment from an alert push

With `PUSH_KIND=alert`, the server sends a visible placeholder alert, "Checking for new payments", in place of the silent push. iOS hands it to the app's notification service extension, `TransferCheckService`, which runs the same check apart from the app, even after a swipe in the app switcher. The extension then changes the alert:

- A payment that no earlier run showed: the payment's text, at the `active` level. Each other new payment gets its own notification.
- Nothing new, or no check bundle to read: the placeholder, at the `passive` level and with no sound. iOS adds it to Notification Center without lighting the screen.
- A failed check, or no time left after about 30 seconds: the first payment the check found, else the placeholder as the server sent it.

Without Apple's notification filtering entitlement, the extension cannot drop the alert, so every push leaves a notification.

A build that names a push server adds the extension (`packages/mobile/plugins/withTransferCheckService.js`). It reads the check bundle from the App Group that the app shares with its widget, where the app keeps it. Console logs `no App Group container` when a process cannot open the group. The first build signs the extension's App ID only with Xcode's provisioning updates, such as `xcodebuild -allowProvisioningUpdates` or a build from Xcode.

1. Start the server with alerts:

   ```shell
   PUSH_KIND=alert APNS_KEY_FILE=~/AuthKey_ABC123.p8 APNS_KEY_ID=ABC123 node push-server.mts
   ```

2. Follow steps 3 to 5 of [Wake the app with a silent push](#wake-the-app-with-a-silent-push). iOS shows the alert only while the app is away, because the app sets no notification delegate that would show it in front.
3. In Console, the extension's lines start with `alert push started` and end with what it did, such as `check finished: nothing new, passive`.

## Derivations

Aztec 6.0.0 (aztec-nr `v6.0.0`, `@aztec-labs/*` 6.0.0).

**Tag.** `tag = poseidon2(secret, index)`. Then `log_tag = poseidon2_with_separator(tag, UNCONSTRAINED_MSG_LOG_TAG)` (`CONSTRAINED_MSG_LOG_TAG` for constrained delivery). The kernel silos it: `siloed = poseidon2_with_separator(app, log_tag, PRIVATE_LOG_FIRST_FIELD)`. Stdlib `SiloedTag.compute` does all three steps. The export calls it, so the CLI needs no tagging secret.

**Tagging secret.** By default the wallet tags a send to another account with a non-interactive handshake. The sender registers an ephemeral key in the standard handshake registry. The recipient's PXE reads the registry and derives the app-siloed secret `h(APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app)`, with `S = address_secret * protect_from_forgery(eph_pk)`. It uses that secret as the tag secret directly. The address-derived directional secret `h(s_app, recipient)` applies only when a wallet hook asks for it, or to a self-send. The export does not rederive the handshake: it records the `(secret, index)` pairs Bob's PXE passes to `SiloedTag.compute` during its sync.

**New handshakes.** A non-interactive handshake posts an announcement from the standard handshake registry (`0x20dfae8b…32b9`). Its raw tag is the recipient's address, so every announcement to Bob shares one siloed tag: `poseidon2_with_separator(registry, poseidon2_with_separator(recipient, NON_INTERACTIVE_HANDSHAKE_LOG_TAG), PRIVATE_LOG_FIRST_FIELD)`. The CLI queries that tag over the same block range as the transfer tags. Each announcement decrypts, with the registry as the app, to one field: the sender's ephemeral key `x`, with `y` at most `(p-1)/2`. Then `R` is Bob's address point (x = address, y at most `(p-1)/2`), `k = poseidon2_with_separator(eph.x, eph.y, R.x, R.y, HANDSHAKE_FORGERY_PROTECTION)`, and the token's tag secret is `s_app` computed from `k * eph_pk`. Tags start at index 0.

**Key.** The only key material in the bundle is Bob's address secret, `computeAddressSecret(preaddress, ivsk)`. For each log, `S = address_secret * eph_pk`. `eph_pk` is the point whose x is the first ciphertext field and whose y is at most `(p-1)/2`. Then `s_app = poseidon2(APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app)`.

**Message layout.** A private log has 16 fields: `[siloed tag, eph_pk.x, 14 masked fields]`. Field `i` of the 14 is unmasked by subtracting `poseidon2(ECDH_FIELD_MASK + i, s_app)`, and must then be below 2^248. Each unmasked field gives 31 big-endian bytes. The first 16 bytes are the AES-128-CBC header ciphertext, which holds the 2-byte body length. The body ciphertext follows. Both use PKCS#7 padding. Key and IV pair `k` come from `poseidon2(ECDH_SUBKEY + 2k, s_app)` and `poseidon2(ECDH_SUBKEY + 2k + 1, s_app)`: the low 16 bytes of each, in reverse order. Pair 0 is the body and pair 1 is the header.

**Plaintext.** The body is 32-byte big-endian fields. Field 0 is `msg_type << 64 | msg_metadata`. A private event has `msg_type = 2` and the event selector as metadata. The `Transfer` content is `[randomness, from, to, amount, meta[7]]`.

**SIPA deposits.** A SIPA's announcement is the token's private `SIPA` event, `[shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo]`, sent to the recipient with the same tags as a `Transfer`. The wallet registers the resolver operators and the sponsor FPC as senders, so their tags are in the bundle. A sweep makes the portal log `Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)`, with `recipientCommitment = poseidon2_with_separator(salt, recipient, SECRET_HASH)`. The CLI reads `Deposit` with that topic set to every commitment, in one `eth_getLogs`. A deposit is ready to claim when the node's `getL1ToL2MessageIndex(key)` is below the latest block's `l1ToL2MessageTree.nextAvailableLeafIndex`, as aztec.js `isL1ToL2MessageReady` checks. The claim itself needs the PXE.

**Withdrawals.** A burn is proven when its L2 block is at or below `proven.block.number` from `node_getChainTips`. The portal logs a release as `WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256)`, with flow 0 for a withdrawal and the withdrawal id as `nullifier`. The CLI reads it with that topic set to every pending id, in one `eth_getLogs`. The amount received is the sum of ERC-20 `Transfer` logs to the recipient in the release tx. A swap's escrow and a bridge-out's fill are not read.
