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

On 2026-12-18, against staging (rollup `0x1f43…efba`), the SDK's `ObsidionWallet` ran on the Rust PXE through `NativePxe`, with a release build of `native-pxe-dev` on Linux x86_64. It registered a fresh account, synced, registered the sponsor and claim fee contracts, simulated a private call to the sponsor contract with its fee, and ran two utility functions. The same script on the TypeScript PXE, in Node, gave the same return values and the same gas.

| Step | aztec-rs | TypeScript |
| --- | --- | --- |
| `simulateTx` of one private call with its fee, wallet to result | 4.3 to 4.5 s | 2.1 to 2.2 s |
| First `executeUtility` on a contract, with its sync | 1.6 to 1.8 s | 0.44 s |
| Later `executeUtility` | 21 ms | 11 ms |

The page in Chromium booted on the dev server to `wallet: "ready"` with `store: "native"`. No phone has run it: the iOS and Android builds need a Mac and the NDK, and neither ran here. No transaction was proven or sent.

## What it does not do yet

- **Paylink claims.** `registerPaylinkContractWithKeys` writes the escrow's keys into the TypeScript PXE's own key and address stores, which the Rust PXE does not expose. A claim fails with "PXE explicit paylink key registration is unavailable".
- **zk.money's PXE patch.** `patches/@aztec-labs__pxe@6.0.0.patch` caps the tagged logs a sync reads and streams proof steps. aztec-rs has neither, so a first sync and a proof may take more memory and time than the page's PXE.
- **Errors.** A failed call rejects with the PXE's message as plain text, not the TypeScript PXE's error classes.
