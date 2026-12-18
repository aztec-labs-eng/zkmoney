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

`packages/mobile/native-pxe` wraps aztec-rs's `aztec-pxe` for the apps over UniFFI. It pins aztec-rs by commit in `Cargo.toml`. `open.rs` opens the PXE over the node, with the API key on every request, and with auto-sync off, since the wallet owns sync. `codec.rs` maps each TypeScript method's JSON to the Rust call. Every call runs on one tokio runtime whose threads have 8 MB stacks, which the ACVM's recursion needs.

- `build-ios.sh` builds `NativePxeCore.xcframework`, its Swift and the artifacts into `modules/wallet-engine/ios`. The podspec links them and then leaves the native prover out, since both carry barretenberg.
- `build-android.sh` builds `libnative_pxe.so` per ABI, its Kotlin and the artifacts into `modules/wallet-engine/android/native-pxe`. It needs barretenberg built with the NDK, as aztec-rs's `tools/aztec-ffi/build-bb-android.sh` builds it.
- `ARTIFACTS` names the PXE's artifact bundle (the client kernels and protocol contracts), which `pnpm -C tools/vectors artifacts` writes in an aztec-rs checkout.

Both need read access to the private aztec-rs repository.

## Running it in a browser

`native-pxe-dev` (`cargo run --features dev-server --bin native-pxe-dev -- <config.json> [port]`) serves the same calls over HTTP on 127.0.0.1. Its config is a `NativePxeConfig` in camelCase JSON. With `VITE_NATIVE_PXE_DEV_URL` naming it, the page in a desktop browser calls it as the app's bridge would.

## What ran

On 2026-12-18, against staging (rollup `0x1f43…efba`), the SDK's `ObsidionWallet` ran on the Rust PXE through `NativePxe`. It registered a fresh account, synced, registered the sponsor and claim fee contracts, simulated and sent transactions that the node took into blocks, and ran utility functions. The same steps on the TypeScript PXE gave the same return values and the same gas. The page in Chromium booted on the dev server to `wallet: "ready"` with `store: "native"`.

No phone has run it: the iOS and Android builds need a Mac and the NDK, and neither ran here.

## Benchmarks

`test/live/run.sh` in mobile-engine runs one wallet's lifecycle on each PXE, in rotating order, and prints the medians. A run opens a PXE on an empty store and syncs, registers an account and two contracts, simulates, then sends two transactions to inclusion. Each transaction is one private call with the sponsor contract paying its fee. The run then reads, closes the PXE and opens it again on the same store. It needs a staging node key, a native-pxe-dev config and a release build of native-pxe-dev.

It compares three PXEs:

- **Rust:** aztec-rs, in a release build of native-pxe-dev. The wallet calls it over HTTP on the same machine, as JSON, as the app's bridge carries it.
- **TS, native bb:** the TypeScript PXE in Node, where bb.js proves with its native bb binary. This is the closest to the app with its native prover.
- **TS, WASM bb:** the same, with every bb call in WASM, as the page runs without the app's prover.

On 2026-12-18 it ran 5 rounds against staging, on a 4-core x86_64 Linux machine with barretenberg's CRS already downloaded. All 30 transactions reached a block. The table gives medians, with the range in brackets; an indented row is the PXE call inside the step above it.

| Step | Rust | TS, native bb | TS, WASM bb |
| --- | --- | --- | --- |
| Open on an empty store | 0.56 s | 0.93 s | 1.49 s |
| First sync | 0.30 s | 0.46 s | 0.32 s |
| Register an account | 0.79 s | 0.56 s | 0.50 s |
| Register two contracts | 0.78 s | 0.70 s | 0.64 s |
| Simulate a transaction | 4.39 s | 2.30 s | 2.19 s |
|   `simulateTx` | 3.15 s | 1.22 s | 1.20 s |
| Send the first transaction, to inclusion | 10.9 s (10.2 to 13.8) | 11.6 s (11.0 to 21.4) | 15.3 s (14.5 to 18.1) |
|   `proveTx` | 6.28 s (5.45 to 8.02) | 5.84 s (5.78 to 6.26) | 9.94 s (8.80 to 10.19) |
| Send the second transaction, to inclusion | 11.0 s (10.8 to 26.7) | 10.9 s (10.2 to 14.2) | 14.0 s (13.1 to 20.4) |
|   `proveTx` | 5.00 s (4.72 to 8.33) | 5.78 s (5.27 to 6.06) | 8.24 s (7.86 to 9.07) |
|   `simulateTx`, the send's own pre-simulation | 1.53 s | 0.49 s | 0.50 s |
| Sync after a transaction | 95 ms | 99 ms | 97 ms |
| Read the account's notes, the first read on it | 1.74 s | 0.74 s | 0.78 s |
| First utility call on a contract | 1.88 s | 0.81 s | 0.86 s |
| Five more utility calls | 136 ms | 64 ms | 65 ms |
| Open again on the same store | 0.77 s | 0.15 s | 0.15 s |
| First utility call after that | 1.80 s | 0.64 s | 0.65 s |
| The whole run | 36.1 s | 30.0 s | 37.1 s |

Each send also holds about 4.2 s that is not the PXE's: the wallet's own work, the submit and the wait for a block.

| Peak memory and CPU per run | Rust | TS, native bb | TS, WASM bb |
| --- | --- | --- | --- |
| The PXE's process | 465 MB (Rust process) | 1,030 MB (Node, with the wallet) | 1,383 MB (Node, with the wallet) |
| bb | in the Rust process | 273 MB | in Node |
| Node, with the wallet and no PXE | 785 MB | | |
| CPU | 39.8 s Rust, 6.3 s Node | 12.0 s Node, 29.3 s bb | 60.1 s Node |

What the numbers say:

- **Proving is on par.** The Rust PXE proves as fast as bb's native binary does for the TypeScript PXE, and in about 40% less time than bb.js in WASM.
- **Executing is 2 to 10 times slower.** Both PXEs made the same node calls, 8 for the simulation and 7 for the first utility call, which blocked for the same 0.76 to 0.84 s. One run's own timings split the rest. In the simulation, the sponsor contract's `fee_entrypoint_private` took 1.35 s in Rust and 0.28 s in TypeScript, and the time outside the functions, the kernels among it, took 1.74 s against 0.79 s. In the first utility call, the time beside the node calls was about 1.18 s against 0.11 s. So aztec-rs's private and utility execution is where it loses, not its node client.
- **Opening again costs 0.6 s more** for Rust, which here starts a new process. Both PXEs sync a contract again on its first call after opening, which costs Rust 1.8 s and TypeScript 0.64 s.
- **Memory is about even.** The Rust process peaked at 465 MB. The TypeScript PXE added about 245 MB to Node and 273 MB in bb, or about 600 MB to Node with WASM.

The runs do not cover a phone, an account with history to sync, notes received from another account, or the first CRS download. Node runs the TypeScript PXE faster than the page's web view would.
## What it does not do yet

- **Paylink claims.** `registerPaylinkContractWithKeys` writes the escrow's keys into the TypeScript PXE's own key and address stores, which the Rust PXE does not expose. A claim fails with "PXE explicit paylink key registration is unavailable".
- **zk.money's PXE patch.** `patches/@aztec-labs__pxe@6.0.0.patch` caps the tagged logs a sync reads and streams proof steps. aztec-rs has neither, so a first sync and a proof may take more memory and time than the page's PXE.
- **Errors.** A failed call rejects with the PXE's message as plain text, not the TypeScript PXE's error classes.
