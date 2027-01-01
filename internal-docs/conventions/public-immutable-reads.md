---
title: Reading a PublicImmutable through the node
---

# Reading a PublicImmutable through the node

`readPublicImmutable` (`packages/sdk/src/utils/publicImmutable.ts`) reads a contract's `PublicImmutable` value directly from public storage. It is an exception to the rule against copying `@aztec/*` logic, because it encodes aztec-nr's storage layout for that state variable in wallet code.

## Why it exists

The sign-in path needs every ClaimFPC generation's config to learn which L1 account factory and NamePortal each one binds. The profile publishes the config of a ClaimFPC whose address commits to it. An older ClaimFPC keeps its config in a `PublicImmutable`, and the only reader aztec-nr provides for that value is the `get_config` utility function. Running it means registering the contract's class in the PXE, which hashes the full artifact (about 1.1 MB per ClaimFPC version, on the main thread), and then simulating it. A fresh device would pay that for every older generation on every sign-in, before it could show a balance.

The value is public and immutable, so the node can serve it. The utility simulation reads the same public storage through the same node, so reading it directly does not change what the wallet trusts. The reader also checks the stored hash.

## What it relies on

- The artifact's `storageLayout` gives the slot. The reader function's `returnTypes` give the type, and the value is decoded with `decodeFromAbi`, as aztec.js decodes a utility result.
- aztec-nr's `WithHash` layout: the packed value at `slot..slot+N-1` and its poseidon2 hash at `slot+N` (`aztec-nr/aztec/src/utils/with_hash.nr`, v5.2.0). A zero hash means the value was never set.
- `Packable` matching `Serialize` for the value's type. For an older ClaimFPC's `Config`, every member packs to one field.

## Parity test

`packages/sdk/test/publicImmutable.sandbox.test.ts` deploys a `TestToken` on the sandbox and asserts that the node read of its name equals what the contract's view returns. It fails if aztec-nr's layout and this reader drift apart.

## Removal

Upstream gap: `@aztec/stdlib` ships a TypeScript reader for `DelayedPublicMutable` with hash, but none for `PublicImmutable`. When aztec ships one, replace `readPublicImmutable` with it and delete this file. Delete both as well once no profile names a ClaimFPC that keeps its config on chain. Owner: the wallet team; the trigger is the next Aztec version bump that includes such a reader.
