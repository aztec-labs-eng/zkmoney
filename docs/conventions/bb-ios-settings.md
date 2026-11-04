---
title: The bb.js iOS settings for a Mac user agent
---

# The bb.js iOS settings for a Mac user agent

`barretenbergWasm()` (`packages/web-wallet/src/platform/bbWasmPath.ts`) gives bb.js its iOS memory and SRS settings on an iPad and on an iPhone that requests the desktop website. It is an exception to the rule against copying `@aztec/*` logic, because it repeats two iOS values from `@aztec-foundation/bb.js` and widens the bb.js device check.

## Why it exists

bb.js 6.0.0 uses its iOS settings only when the user agent contains `iPad` or `iPhone`. iPadOS Safari and an iPhone with Request Desktop Website on send a Mac user agent, so bb.js gives them the desktop settings: a 4 GiB wasm memory maximum and an SRS of 2^19 points. On an iPad, the PXE then fails with `RangeError: Out of memory` ([ZKM-1780](https://linear.app/aztec-labs/issue/ZKM-1780)).

The wallet identifies these devices by a Mac user agent with `navigator.maxTouchPoints` more than 1. On them, it passes the iPhone values through the public bb.js options `memory.maximum` and `srsSize`. Each bb.js start that takes `barretenbergWasm()` passes these options.

## What it relies on

- `Barretenberg.new` and `Barretenberg.initSingleton` read `memory.maximum` and `srsSize` from `BackendOptions`.
- `BarretenbergSync` in bb.js 6.0.0 ignores both options, because its Wasm backend takes only `wasmPath`. On these devices, the synchronous instance keeps the 4 GiB maximum until the bb.js pin includes the upstream fix.

## Drift test

`packages/web-wallet/test/platform/bbWasmPath.test.ts` reads the settings that bb.js gives an iPhone user agent and asserts that the wallet passes the same values. A second test asserts that bb.js does not give those settings to a Mac user agent with touch points. That test fails when the bb.js pin includes the upstream fix.

## Removal

Upstream gap: the iOS checks in `AztecProtocol/aztec-packages` match only `iPad|iPhone`. [ZKM-1779](https://linear.app/aztec-labs/issue/ZKM-1779) changes the memory check in `ipc-runtime/ts/src/wasm/browser/platform.ts` ([#25760](https://github.com/AztecProtocol/aztec-packages/pull/25760)). [ZKM-1782](https://linear.app/aztec-labs/issue/ZKM-1782) changes the SRS check in `barretenberg/ts/bb.js/src/barretenberg/index.ts` ([#25761](https://github.com/AztecProtocol/aztec-packages/pull/25761)). When the second drift test fails, delete `IOS_SETTINGS`, the device check, their tests and this file. Owner: the wallet team.
