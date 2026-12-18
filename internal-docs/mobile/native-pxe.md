---
title: The aztec-rs PXE for mobile
---

# The aztec-rs PXE for mobile

An experiment on the `test/mobile-aztec-rs-pxe` branch: the mobile app runs [aztec-rs](https://github.com/aztec-labs-eng/aztec-rs)'s PXE natively, and the wallet page calls it in place of the TypeScript PXE. Everything else stays as it is: the page still runs the wallet, its flows and its stores, and the app still hosts the page in its hidden web view ([the mobile app](./README.md)).

It is not for merging. It answers whether the Rust PXE can stand in for the TypeScript one under the wallet as it is, and what that costs.

## How the page uses it

`bootWallet` (`packages/mobile-engine/src/app/boot.ts`) takes a `NativePxeHost` when the app offers one. It opens the app's PXE over the node the profile names, then wraps it in `ObsidionWallet.createWithPXE`. The page then opens no PXE store of its own, and the state's `store` is `"native"`. Without one, the page opens its own PXE as before.

`NativePxe` (`src/platform/nativePxe.ts`) has the methods of the TypeScript PXE the wallet calls: `sync`, the contract and account registrations, `simulateTx`, `proveTx`, `profileTx`, `executeUtility`, `getPrivateEvents`, `debug.getNotes` and the reads. It sends each call's arguments as the JSON `jsonStringify` writes, and reads each result back through the stdlib schema with `parseAsync`, as the TypeScript PXE's JSON-RPC client does. A contract artifact travels as the text `contractArtifactToBuffer` writes, and a note as the hex of `NoteDao.toBuffer`. The account's message-signing and fallback secret keys never leave the page.

The PXE proves, so the page sends no proof to the native prover. `proveTx`'s reply ends a payment's proving step.

## The bridge

The page posts to the `zkmPxeV6` handler, named by Aztec major as the prover's is:

- `{ open }` opens the PXE, with the node URL and key, the L1 chain id, the rollup version and address, and whether it proves, as JSON text. The app keeps the PXE open while the page asks for the same options.
- `{ method, args }` runs one call, with its arguments as JSON text, and replies with its result as JSON text, or rejects with the PXE's reason.

The app keeps the PXE's store per rollup, beside the page's, encrypted with the same store key ([Where keys rest](./README.md#where-keys-rest)). Forgetting the store key deletes it. Each call holds background time until it replies, as a native proof does.

- **iOS.** `NativePxeHost.swift` handles it when the build links `NativePxeCore`. The store lives under Application Support, and the CRS under Caches.
- **Android.** `EngineHost.kt` adds the handler to its `window.webkit.messageHandlers` shim, and `src/nativePxe/.../NativePxeHost.kt` runs it. A build without the library compiles `src/noNativePxe`, which reports none. The store lives under `noBackupFilesDir`. The artifact bundle ships in the assets and is copied out to files once per install, since the PXE reads it by path.

## The crate

`packages/mobile/native-pxe` wraps aztec-rs's `aztec-pxe` for the apps over UniFFI. It pins aztec-rs by commit in `Cargo.toml`, and builds it with the fixes in `patches/` applied ([Patches](#patches)). `open.rs` opens the PXE over the node, with the API key on every request, and with auto-sync off, since the wallet owns sync. `codec.rs` maps each TypeScript method's JSON to the Rust call. Every call runs on one tokio runtime whose threads have 8 MB stacks, which the ACVM's recursion needs.

- `build-ios.sh` builds `NativePxeCore.xcframework`, its Swift and the artifacts into `modules/wallet-engine/ios`. The podspec links them and then leaves the native prover out, since both carry barretenberg.
- `build-android.sh` builds `libnative_pxe.so` per ABI, its Kotlin and the artifacts into `modules/wallet-engine/android/native-pxe`. It needs barretenberg built with the NDK, as aztec-rs's `tools/aztec-ffi/build-bb-android.sh` builds it.
- `ARTIFACTS` names the PXE's artifact bundle (the client kernels and protocol contracts), which `pnpm -C tools/vectors artifacts` writes in an aztec-rs checkout.

Both need read access to the private aztec-rs repository.

### Patches

`patches/` holds fixes that aztec-rs does not have yet. `patch-aztec-rs.sh` checks out aztec-rs at the pinned commit into `aztec-rs/`, which git ignores, and applies them. The `[patch]` table in `Cargo.toml` builds every aztec-rs crate from that checkout, so run the script before any cargo command. Both build scripts run it first.

- `aztec-stdlib-js-record.patch` makes `JsRecord`, aztec-rs's string-keyed map in JavaScript's key order, insert in O(log n) instead of O(n²). The PXE reads every function's debug symbols into it when it runs the function, and at the pinned commit that took most of its execution time ([The debug-symbol fix](#the-debug-symbol-fix)). aztec-stdlib's `keeps_javascript_property_order` test checks that the order stays JavaScript's.

The patches wait on an aztec-rs pull request, which needs someone with access to that repository. Niall owns them. Once aztec-rs holds them, repin to its commit and remove `patches/`, the script and the `[patch]` table.

## Running it in a browser

`native-pxe-dev` (`./patch-aztec-rs.sh && cargo run --features dev-server --bin native-pxe-dev -- <config.json> [port]`) serves the same calls over HTTP on 127.0.0.1. Its config is a `NativePxeConfig` in camelCase JSON. With `VITE_NATIVE_PXE_DEV_URL` naming it, the page in a desktop browser calls it as the app's bridge would.

## What ran

On 2026-12-18, against staging (rollup `0x1f43…efba`), the SDK's `ObsidionWallet` ran on the Rust PXE through `NativePxe`. It registered a fresh account, synced, registered the sponsor and claim fee contracts, simulated and sent transactions that the node took into blocks, and ran utility functions. The same steps on the TypeScript PXE gave the same return values and the same gas. The page in Chromium booted on the dev server to `wallet: "ready"` with `store: "native"`.

No phone has run it: the iOS and Android builds need a Mac and the NDK, and neither ran here.

## Benchmarks

`test/live/run.sh` in mobile-engine runs one wallet's lifecycle on each PXE, in rotating order, and prints the medians. A run opens a PXE on an empty store and syncs, registers an account and two contracts, simulates, then sends two transactions to inclusion. Each transaction is one private call with the sponsor contract paying its fee. The run then reads, closes the PXE and opens it again on the same store. It needs a staging node key, a native-pxe-dev config and a release build of native-pxe-dev.

It compares three PXEs:

- **Rust:** aztec-rs, in a release build of native-pxe-dev. The wallet calls it over HTTP on the same machine, as JSON, as the app's bridge carries it.
- **TS, native bb:** the TypeScript PXE in Node, where bb.js proves with its native bb binary. This is the closest to the app with its native prover.
- **TS, WASM bb:** the same, with every bb call in WASM, as the page runs without the app's prover.

On 2026-12-18 it ran against staging, on a 4-core x86_64 Linux machine with barretenberg's CRS already downloaded: 5 rounds of all three, then 5 more with Rust's debug-symbol fix (below). All 60 transactions reached a block. The table gives medians. An indented row is a part of the step above it. A send counts until the node took the transaction, and leaves out the wait for a block.

| Step | Rust, pinned aztec-rs | Rust, with the fix | TS, native bb | TS, WASM bb |
| --- | --- | --- | --- | --- |
| Open on an empty store | 0.52 s | 0.56 s | 0.98 s | 1.56 s |
| First sync | 0.31 s | 0.31 s | 0.45 s | 0.45 s |
| Register an account | 0.72 s | 0.76 s | 0.50 s | 0.53 s |
| Register two contracts | 0.72 s | 0.78 s | 0.67 s | 0.67 s |
| Simulate a transaction | 4.42 s | 2.17 s | 2.22 s | 2.27 s |
|   `simulateTx` | 3.30 s | 0.97 s | 1.19 s | 1.24 s |
| Send the first transaction | 9.48 s | 6.40 s | 7.09 s | 10.19 s |
|   `proveTx` | 7.12 s | 5.30 s | 6.11 s | 9.24 s |
| Send the second transaction | 8.75 s | 5.83 s | 6.98 s | 9.62 s |
|   `simulateTx`, the send's own pre-simulation | 1.57 s | 0.41 s | 0.44 s | 0.47 s |
|   `proveTx` | 6.22 s | 4.59 s | 5.47 s | 8.35 s |
| Sync after a transaction | 96 ms | 96 ms | 95 ms | 98 ms |
| Read the account's notes, the first read on it | 1.69 s | 0.66 s | 0.74 s | 0.79 s |
| First utility call on a contract | 1.98 s | 0.85 s | 0.83 s | 0.91 s |
| Five more utility calls | 96 ms | 33 ms | 60 ms | 64 ms |
| Open again on the same store | 0.64 s | 0.67 s | 0.19 s | 0.18 s |
| First utility call after that | 1.84 s | 0.68 s | 0.65 s | 0.69 s |
| The whole run, without the waits for a block | 33.4 s | 20.3 s | 21.4 s | 28.3 s |
| The whole run | 45.9 s | 29.8 s | 30.1 s | 37.4 s |

Handing a proven transaction to the node, `sendTx`, took 0.48 to 0.50 s in every setup. The wait for a block after it had medians of 3.7 to 5.8 s, and took up to 15.7 s.

| Peak memory and CPU per run | Rust, with the fix | TS, native bb | TS, WASM bb |
| --- | --- | --- | --- |
| The PXE's process | 478 MB (Rust process) | 1,026 MB (Node, with the wallet) | 1,391 MB (Node, with the wallet) |
| bb | in the Rust process | 272 MB | in Node |
| Node, with the wallet and no PXE | 802 MB | | |
| CPU | 30.5 s Rust, 6.5 s Node | 11.8 s Node, 28.5 s bb | 60.3 s Node |

At the pinned commit the Rust process used 38.1 s of CPU.

### The debug-symbol fix

A `perf` profile of a Rust run at the pinned commit put 88% of the PXE's execution CPU in `aztec_stdlib::abi::parse_debug_symbols`. Running the circuits on the ACVM took under 0.4 s of the whole run. The PXE reads a function's debug symbols each time it runs the function, in every simulation, utility call and contract sync. They map each opcode location to a call stack, and aztec-rs reads those maps into `JsRecord`, a `Vec` that keeps JavaScript's key order. Each insert compared the new key with every key before it, and parsed each of them as an integer, so a map of n locations took n² parses.

The fix keeps the index keys in a `BTreeMap` and the others in an `IndexMap`, with the same order and the same results; aztec-stdlib's ABI tests pass on it. aztec-rs does not have it yet, so the crate applies it from `patches/` ([Patches](#patches)).

What the numbers say, with the fix:

- **Proving is a little faster than native bb.** Both run the same barretenberg C++. aztec-rs links barretenberg's v6.0.0 static library through `barretenberg-rs` and calls it in the PXE's process, while bb.js runs the `bb` binary beside Node. Rust proved in 13 to 16% less time, and in 43 to 45% less than bb.js in WASM.
- **Executing is on par.** `simulateTx` took 0.97 s against 1.19 s, and most of either is the same node calls. Warm utility calls took half the time.
- **A send reaches the node about 0.7 to 1.2 s sooner** than with native bb, and 3.8 s sooner than with WASM.
- **Opening again costs 0.5 s more** for Rust, which here starts a new process.
- **Memory is about even.** The Rust process peaked at 478 MB. The TypeScript PXE added about 225 MB to Node and 272 MB in bb, or about 590 MB to Node with WASM.

The runs do not cover a phone, an account with history to sync, notes received from another account, or the first CRS download. Node runs the TypeScript PXE faster than the page's web view would.

## What it does not do yet

- **Paylink claims.** `registerPaylinkContractWithKeys` writes the escrow's keys into the TypeScript PXE's own key and address stores, which the Rust PXE does not expose. A claim fails with "PXE explicit paylink key registration is unavailable".
- **zk.money's PXE patch.** `patches/@aztec-labs__pxe@6.0.0.patch` caps the tagged logs a sync reads and streams proof steps. aztec-rs has neither, so a first sync and a proof may take more memory and time than the page's PXE.
- **Errors.** A failed call rejects with the PXE's message as plain text, not the TypeScript PXE's error classes.
