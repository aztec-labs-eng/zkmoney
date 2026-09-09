# @obsidion/passkey-web

The browser passkey policy for the web fronts: which device may answer a ceremony, which PRF slot becomes the master key, the backup and provider gates, the typed refusals and their copy, and the WebAuthn ceremony wrapper that produces the evidence those rules read. The web wallet composes it; the launch campaign is the next consumer. A front that composes it carries no rule of its own, so fronts cannot drift from one another.

## Why it sits beside the layering chain, not in it

The chain is `core → contracts → sdk → front-core → wallet-mobile`. This package sits directly on `core` (the salt, the provider ids, the field modulus, the `PrfSlot` type) plus `@noble/curves` for P-256 public-key recovery, and nothing in the chain imports it. The campaign cannot take `sdk`: sdk compiles the contract artifacts into whatever builds it. `front-core` sits on sdk. So the shared rules live in a leaf that carries no Aztec, no React, no `viem`, and no `Buffer`; SHA-256 comes from WebCrypto.

**May import it:** the web wallet, the launch campaign, and any later web front. **Must not import it:** `sdk`, `front-core`, and anything mobile reaches through them, since the mobile Metro graph would then carry it. sdk keeps its own `Fr`-typed derivation; the shared fixture in `packages/sdk/scripts/fixtures/mskPrfParity.json` pins the two derivations to the same vectors.

## Layers

| Folder | What it holds |
| --- | --- |
| `src/policy/` | No DOM. Device posture, the user-agent parser, the phone-reach probe, the provider list, the refusal errors, the refusal / phone-steps / iOS-floor copy, the environment record, the slot and route rules, the evidence gates, the two ceremony drivers, and the Aztec-free MSK derivation. |
| `src/ceremony/` | The DOM. `BrowserPasskeyCeremony` over `navigator.credentials` (both salts, attachment and hints, the tab slot), authenticator-data parsing, public-key recovery, byte helpers. Nothing runs at module load, so the root export is safe to import from a node process. |

A change under `src/policy/` that relaxes a refusal, a gate or the provider list reaches every front that composes it, the funded wallet among them. Judge such a change against every consumer's risk, not only for parity.

## Commands

```shell
pnpm build            # builds @obsidion/core first, then tsc -b
pnpm test             # vitest; test/isolation.test.ts reads dist/, so build first
pnpm typecheck:test   # typecheck the suite
```

The consumers' own scripts build this package before they typecheck, test or bundle.

`test/support/fakePasskeyCeremony.ts` is the one fake authenticator both web fronts' suites drive (real P-256 signatures, a manager × route PRF table). It is test support, not part of the package's exports: a consumer's test support imports it by relative path, the way `packages/web-wallet/test/support/fakePasskeyCeremony.ts` does.
