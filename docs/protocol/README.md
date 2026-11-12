---
title: zk.money protocol interface
---

# zk.money protocol interface

The zk.money protocol interface is the contract every zk.money wallet (web, mobile, CLI) programs against. It names what a wallet can do and what each action guarantees, and it stays the same while the contracts, services and rollup behind it change. A consumer written against a version keeps working with every implementation of that version.

| Version | Status | Types | Behavior |
| --- | --- | --- | --- |
| v1 | Draft | [`@obsidion/protocol/v1`](../../packages/protocol/src/v1/index.ts) | [v1.md](v1.md) |

## What the contract is

A version has three parts, and all three bind an implementation:

1. **Types**: the TypeScript declarations in `@obsidion/protocol`. They fix every input, output and error shape.
2. **Behavior**: the version's document. It states the guarantees, the preconditions and outcome of each member, and the errors each one raises.
3. **Data contract**: the encodings and derivations in the version's document (tags, name hashes, the master secret, addresses, links) that every implementation reproduces byte for byte.

The contract describes outcomes, not mechanisms. SIPAs, relayers, the Oxide enclave, fee sponsorship and contract addresses are not part of it, so an implementation can replace any of them without a new version.

The interface version, the implementation's version, the network's deployment and the Aztec rollup version are separate. A v1 implementation keeps v1's behavior on every deployment and rollup its network moves to.

## Versions and compatibility

A version is final once it leaves draft. After that, a change to it is either compatible, and ships in the same version, or breaking, and ships only in a new version beside it.

**Compatible:**

- A new method or namespace on an interface the protocol implements.
- A new optional input field whose absence keeps the old behavior.
- A new field on an output object.
- A new error code in an existing category, a new phase name, or a new `purpose` value.
- A new network, asset or feature flag.

**Breaking:**

- Removing or renaming anything, or changing a type.
- A new member of a closed union in an output, such as a status, kind, category or required action. Consumers switch over these exhaustively.
- A new required member of an input or of an interface the platform implements (`PasskeyAuthenticator`, `ProtocolStorage`).
- Changing a default, a precondition, a guarantee or a data-contract item.

A method never returns a union member that its version does not declare. Something new, such as a new kind of operation, reaches consumers through a new method.

A new version ships as a new subpath (`@obsidion/protocol/v2`) beside the old one, and an implementation can serve both. An old version is removed only when no supported wallet uses it, in its own change.

## Conformance

An implementation conforms to a version when it passes three checks:

1. **Types.** The consumer in [`packages/protocol/conformance`](../../packages/protocol/conformance/v1-consumer.ts) compiles against the version. It switches exhaustively over every closed union, so a removed member, a renamed member or a new union member fails `pnpm typecheck`. Leaving draft also needs an API report, so that compatible additions are reviewed too.
2. **Vectors.** JSON test vectors for each data-contract item, with the same inputs and outputs for every implementation in every language. The existing vectors in [Key and address derivation](../account/README.md#key-and-address-derivation) are the first.
3. **Behavior.** A suite written only against the version's types, run against the local sandbox. Each guarantee has at least one scenario: G2 cuts the L1 RPC during a lookup, G4 stops the app between `send` and the receipt, and G9 runs the suite across the two-rollup sandbox in the [sandbox runbook](../sandbox-e2e-runbook.md).

## Why TypeScript, and what else the contract needs

TypeScript is the right form for the types. The wallets and the library are TypeScript, so the compiler checks every consumer. Brands and staged types make misuse a compile error: a payment cannot be sent without being authorized, and a string cannot be passed as a tag without being parsed. The conformance consumer turns a breaking change into a failed build.

Types alone are not enough, and each gap has its own cover:

| Gap | Cover |
| --- | --- |
| Types cannot state behavior: status order, at-most-once, failing closed | The behavior document and its suite |
| Types vanish at run time, so brands do not validate data | The `parse` checks every untrusted input must pass, and the implementation's own checks |
| Byte-level rules are not TypeScript | The data contract and its language-neutral vectors |
| A wrong implementation can still type-check | The behavior suite |
| A consumer that cannot run JavaScript | See below |

Every zk.money wallet runs JavaScript, in the browser or the Electron desktop app, and so would a React Native mobile app; proving already runs in JavaScript and WebAssembly. If a native consumer appears, expose the same version across a process boundary as JSON-RPC, described by an OpenRPC document generated from these types: bigints as decimal strings, bytes as base64, `watch` as a subscription, and the two ports as callbacks. That keeps one source of truth.

Alternatives, and why they are not the source of truth:

- **OpenRPC or JSON Schema first**: suits a process boundary, but cannot express the staged `Draft` and `Authorized` types, the ports or async iteration. Generate it from the types when it is needed.
- **Protocol Buffers or gRPC**: the same limits, and a heavier toolchain.
- **TypeSpec or Smithy**: can generate TypeScript and other languages. Worth revisiting if a second implementation language appears.
- **Contract ABIs or Noir interfaces**: the layer the interface exists to hide.
