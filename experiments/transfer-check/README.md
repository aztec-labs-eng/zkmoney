# transfer-check

An experiment: a small native program, with no PXE, finds what changed for a recipient since the app last ran. It finds and decrypts incoming private `Transfer` events from the oxide token, SIPA deposits swept into the portal, and the progress of pending withdrawals. It reads a "check bundle" that the recipient's PXE exported earlier. It also reads new handshake announcements itself, so it finds the first payment from a sender the PXE has never seen. It ignores notes.

This directory is not a pnpm workspace member, and no package test runs it.

## Files

- `src/lib.rs`: the same modules as a library, and `check_transfers`, which the Android app calls through UniFFI. It runs the `Transfer` part of the check only.
- `src/main.rs`: the `transfer-check` CLI. It reads the handshakes announced to the recipient since `fromBlock`, adds 20 tags for each, queries `node_getPrivateLogsByTags` with all the tags, and prints each `Transfer` event as JSON. With `--confirm` it also reads `node_getTxEffect` for each event's tx.
- `src/bundle.rs`: the check bundle. `src/node.rs`: the node's JSON-RPC calls.
- `src/tags.rs`: message and announcement tags. `src/handshake.rs`: a new sender's tagging secret from its announcement.
- `src/decrypt.rs`: message decryption. `src/event.rs`: event messages. `src/transfer.rs`: the `Transfer` event.
- `src/sipa.rs`: the `SIPA` event, recipient commitments and the portal's `Deposit` logs. `src/withdrawal.rs`: pending withdrawals. `src/l1.rs`: the L1 JSON-RPC calls.
- `src/field.rs` and `src/poseidon2.rs`: field, curve and hash helpers.
- `demo.sandbox.ts`: the end-to-end driver on the local sandbox, and the export step.
- `vitest.config.mts`: runs the driver from `packages/sdk` and resolves its imports through the sdk package.
- `build-android.sh`: builds the library for the Android app and generates its Kotlin bindings.
- `uniffi-bindgen.rs`: the UniFFI binding generator that `build-android.sh` runs.

## Run the demo

1. Bootstrap the checkout once: `pnpm bootstrap build:sdk`.
2. Start the sandbox: `pnpm sandbox:up`. Docker is not needed for this demo, so ignore a `zkmoney-api postgres` failure at the end.
3. Build the CLI: `cd experiments/transfer-check && cargo build --release`.
4. Run the driver from the sdk package:

   ```shell
   cd packages/sdk
   pnpm exec vitest run --config ../../experiments/transfer-check/vitest.config.mts
   ```

5. Delete the PXE stores the run leaves: `rm -rf packages/sdk/pxe-*`.

The driver runs three rounds. Bob holds his account alone in his own PXE, and it stays idle from each export until the CLI has run.

1. Round 1, a stranger. The export writes `out/bundle-round1.json` with no tags, since Bob's PXE knows no sender yet. Alice pays Bob 25 with the memo `first`. The CLI finds the payment through Alice's handshake announcement. Bob's PXE then syncs, and its `Transfer` events must equal the CLI's output.
2. Round 2, a known sender. The export writes `out/bundle-round2.json`: for each tagging secret that Bob's PXE used and that has a log, the next 20 siloed tags past its highest used index. Alice pays Bob 7 with the memo `second payment`. The CLI finds it through the bundle's tags, and the driver compares it with Bob's PXE again.
3. Round 3, deposits and a withdrawal. Alice withdraws 2 to a fresh L1 address, and the export writes `out/bundle-round3.json` with that withdrawal's id. Alice then announces a SIPA to Bob, as a resolver does. A relayer sweeps that SIPA and one that the bundle lists by its commitment, as a SIPA the app broadcast itself. The CLI runs twice on the same bundle. Before the release (`round3a`), it must find the announcement, which Bob's PXE must also find, and both sweeps, as the sdk's portal deposit returned them. After the release (`round3b`), it must report the release tx and the amount received, as the sdk's `L1WithdrawalFinalizationReader` reads them, and both deposits ready to claim.

Each bundle also holds Bob's address and address secret, the token address, the `Transfer` and `SIPA` event selectors, the node URL, and `fromBlock`, the block after Bob's PXE's synced block. For L1 it holds the L1 URL, `l1FromBlock`, the portals, the commitments of the SIPAs the app knows (`sipaCommitments`), the message keys of swept deposits not yet claimable (`pendingMessageKeys`), and the withdrawals the app saw mined (`withdrawals`: id, L2 block, recipient). The CLI output of each round goes to `out/round<n>-rust.json`.

Run the CLI on its own against a bundle with `./target/release/transfer-check out/bundle-round2.json [--from-block N] [--confirm]`. It reads L2 blocks from `fromBlock` (or `N`) and L1 blocks from `l1FromBlock`, each up to its chain's current block. It prints `{ checkedUpTo, l1CheckedUpTo, events, sipas, deposits, pendingMessages, withdrawals }` on stdout, so the next run can start after both, and a summary with its run time on stderr.

## Run it in the Android app

The app's background job has two modes. The full-PXE mode opens the wallet page with no window and syncs the PXE (`BackgroundSync.kt`). The transfer-check mode opens no page: it calls this library on the bundle the app's page saved after its last sync (`TransferCheck.kt`). Each mode posts a notification for each new incoming payment.

The page exports the bundle as the demo does (`packages/mobile-engine/src/app/transferCheck.ts`). It wraps `SiloedTag.compute` while the account is open. Five seconds after the PXE computes its last tag of a sync, the page asks the node which of those tags have a log. Then it sends the app a bundle with the next 20 tags past each secret's highest used index. The bundle also holds the node URL and API key, the token's symbol and decimals, and the account's address secret. The app seals it with the page's store key in `no_backup/transfer-check-bundle`, and logs `bundle saved` under `WalletTransferCheck`.

The library also reads the handshakes announced since the bundle's `fromBlock`, so it finds a new sender's first payment. The job remembers each event it posted by `<txHash>:<tagIndex>`, so it never posts one twice. It skips events whose `to` is not the account, such as the sender's own copy of a send.

### Build

1. Install the Rust targets and `cargo-ndk` once:

   ```shell
   rustup target add aarch64-linux-android x86_64-linux-android
   cargo install cargo-ndk --locked
   ```

2. Build the library and its bindings. The script uses the NDK the app builds with (`$ANDROID_HOME/ndk/27.1.12297006`). Set `ANDROID_NDK_HOME` to use another.

   ```shell
   cd experiments/transfer-check && ./build-android.sh
   ```

   It writes `libtransfer_check.so` for `arm64-v8a` and `x86_64`, and `uniffi/transfer_check/transfer_check.kt`, to `packages/mobile/modules/wallet-engine/android/transfer-check/`. Git ignores that folder, and the module's `build.gradle` reads it. The module does not compile without it.

3. Build the page for the dev environment. Copy `packages/mobile-engine/.env.dev.example` to `.env.dev.local` and fill it. Then run these commands from the repository root:

   ```shell
   pnpm bootstrap build:mobile-engine-deps
   pnpm --filter @obsidion/mobile-engine build --mode dev
   cd packages/mobile
   pnpm install --frozen-lockfile
   pnpm engine:sync
   EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --platform android --clean --no-install
   ```

4. Build the APK and install it. Name the staging key first, as [Release it on Google Play](../../packages/mobile/README.md#release-it-on-google-play) says: the dev page asks for staging passkeys, which Android gives only to a build signed with that key.

   ```shell
   cd android && ./gradlew assembleRelease
   adb install -r app/build/outputs/apk/release/app-release.apk
   ```

### Switch modes

The job reads the mode at the start of each run. The full-PXE mode is the default.

```shell
adb shell setprop log.tag.WalletTransferCheck DEBUG   # transfer-check mode
adb shell setprop log.tag.WalletTransferCheck INFO    # full-PXE mode
```

The setting lasts until the phone restarts.

### Compare the two modes

1. Open the app and sign in. Wait for `[foreground] bundle saved: <n> tags` under `WalletTransferCheck`. A bundle with 0 tags means the PXE knows no sender with a payment yet. Receive one payment with the app open first.
2. Leave the app. The job starts a minute later, and again every 5 minutes while the app stays away. Both modes skip a run while the app's page is still open in the process.
3. Send the account a payment from a sender it already knows, and watch both tags:

   ```shell
   adb logcat -s WalletEngineSync:I WalletTransferCheck:I
   ```

4. Switch the mode and repeat. To read both runs' steps afterwards:

   ```shell
   adb logcat -d -s WalletEngineSync:I WalletTransferCheck:I | grep -E "job started|balance complete|notification|check done|check finished|sync done|failed|skipped"
   ```

Each line ends with `at <ms>`, the time since its run started. Compare the full-PXE mode's `balance complete` and `notification posted` lines with the transfer-check mode's `check done` and `notification posted` lines. The full-PXE mode's `sync done` comes 2 minutes after `balance complete`, because that run waits for a payment sent while it runs.

### Known limits

- Each run reads every block from the bundle's `fromBlock`, so the range grows until the app opens again and saves a new bundle.
- Each sender's window is 20 payments. The app must open and sync again to move it.
- The bundle changes only while the app is open.
- The library is built for `arm64-v8a` and `x86_64` only.
- The phone keeps the address secret and the node's API key on disk, sealed with the store key, which opens while the phone is locked. The address secret decrypts every message sent to the account.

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
