---
title: The bb.js iOS settings for a Mac user agent
---

# The bb.js iOS settings for a Mac user agent

`barretenbergWasm()` (`packages/web-wallet/src/platform/barretenberg.ts`) gives bb.js its iOS memory and SRS settings on an iPad and on an iPhone that requests the desktop website. It is an exception to the rule against copying `@aztec/*` logic, because it repeats two iOS values from `@aztec-foundation/bb.js` and widens the bb.js device check.

## Why it exists

bb.js 6.0.0 uses its iOS settings only when the user agent contains `iPad` or `iPhone`. iPadOS Safari and an iPhone with Request Desktop Website on send a Mac user agent, so bb.js gives them the desktop settings: a 4 GiB wasm memory maximum and an SRS of 2^19 points. On an iPad, the PXE then fails with `RangeError: Out of memory` ([ZKM-1780](https://linear.app/aztec-labs/issue/ZKM-1780)).

The wallet identifies these devices by a Mac user agent with `navigator.maxTouchPoints` more than 1 (`iosBehindMacUserAgent` from `@obsidion/passkey-web/device`, the same check that makes them phones for the passkey rules). An iPad or iPhone user agent gets no settings from the wallet, because bb.js already gives it its own. On them, it passes the iPhone values through the public bb.js options `memory.maximum` and `srsSize`. Each bb.js start in the web wallet is in `barretenberg.ts` and passes these options: the async instance (`proverBackend`), the sync instance (`syncBackend`) and the warm-up. The PXE's prover gets the same options as `proverOrOptions` (`packages/web-wallet/src/platform/wallet.ts`). A Web Worker has no `navigator.maxTouchPoints`, so the page sends the settings to the past-user proof worker (`packages/web-wallet/src/platform/pastUser/pastUserProver.ts`), which passes them to `proverBackend` and `syncBackend`.

## What it relies on

- `Barretenberg.new` and `Barretenberg.initSingleton` read `memory.maximum` and `srsSize` from `BackendOptions`.
- The page's async bb.js instance keeps the options of its first start (`Barretenberg.initSingleton`). The PXE's prover, the Noir proofs and the zkJWT proof use this instance. Oxide's refund proofs start it with no options (`yarn-project/refund-proof/src/index.ts` in `aztec-labs-eng/oxide`), so the refund runtime of a same-major source starts the page's prover first (`startProver` in `packages/sdk/src/services/migration/FrozenRefundMigrationRuntime.ts`).
- The v5 source generation (`packages/generation-v5`) runs its own bb.js 5.2.0 on the page, which no bb.js fix reaches. The page sends the settings in `SourceGenerationOpenParams.bb`, and the bundle starts its bb.js on them before a refund proof (`packages/generation-v5/adapter/index.ts`).
- The upstream fix resolves the settings on the thread that creates the bb.js backend. In a Web Worker, bb.js gives these devices the desktop settings, also after the fix.
- `BarretenbergSync` in bb.js 6.0.0 ignores both options, because its Wasm backend takes only `wasmPath`. On these devices, each synchronous instance keeps the 4 GiB maximum until the bb.js pin moves to a version that passes `memory` to the synchronous backend. The upstream `merge-train/barretenberg` branch, which ZKM-1779 targets, passes it (`barretenberg/ts/bb.js/src/backends/browser/index.ts`, `createSyncBackend`).

## Drift test

`packages/web-wallet/test/platform/barretenberg.test.ts` reads the settings that bb.js gives an iPhone user agent and asserts that the wallet passes the same values. A second test asserts that bb.js does not give those settings to a Mac user agent with touch points. That test fails when the bb.js pin includes the upstream fix.

## Removal

Upstream gap: the iOS checks in `AztecProtocol/aztec-packages` match only `iPad|iPhone`. [ZKM-1779](https://linear.app/aztec-labs/issue/ZKM-1779) changes the memory check in `ipc-runtime/ts/src/wasm/browser/platform.ts` ([#25760](https://github.com/AztecProtocol/aztec-packages/pull/25760)). [ZKM-1782](https://linear.app/aztec-labs/issue/ZKM-1782) changes the SRS check in `barretenberg/ts/bb.js/src/barretenberg/index.ts` ([#25761](https://github.com/AztecProtocol/aztec-packages/pull/25761)). When the second drift test fails, read the settings from bb.js on the page, with `platform.maximumMemoryPages()` from `@aztec-foundation/ipc-runtime/wasm` and `getDefaultSrsSize()`. Keep sending them to the worker and to the v5 bundle. Then delete `IOS_SETTINGS`, `iosSettings` and its call to the device check (the passkey rules keep `iosBehindMacUserAgent`), the drift tests and this file. Owner: the wallet team.
