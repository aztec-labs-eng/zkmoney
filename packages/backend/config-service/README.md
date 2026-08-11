# config-service

Public, versioned wallet configuration — a served `.env` for the zkmoney backend and the mobile/web wallets. One JSON document per **profile** (`profiles/<profileId>.json`); the filename is an opaque profile id, so `testnet.json`, `mainnet.json`, and an ephemeral stack's `a3f9c2e1.json` coexist in one bucket and resolve identically. In staging/prod the documents are static objects behind S3 + CloudFront (`iac/modules/config-service`); in dev/sandbox `src/serve.ts` serves the same documents locally — clients cannot tell the difference.

A value belongs in a profile only if it is **profile-anchored**: it differentiates by network and/or by version (contracts, rollup, or an endpoint that moves because a dependency bumped). Constants, secrets, operational tuning, and test-mode gates stay baked in the binary. Oxide-owned values are referenced by pointer (`bands.<id>.oxide.manifestUrl`), never copied.

**Class ids are served, and that is what the signature is for.** A served class id is only trustworthy if the document is signed: without a signature, whoever can write the bucket chooses which contract class the wallet accepts, which is strictly worse than baking the anchor into the binary. Signing is therefore a v1 requirement rather than a later hardening step, and the two travel as one change — served class ids and unsigned profiles must never ship together. `expectedGitSha` stays advisory either way: a client warns when the live oxide manifest has moved off it, and never adopts.

## Document shape (schemaVersion 1)

See `src/schema.ts` — it is the single normative definition. Structural rules it enforces:

- **Omit, never empty-string.** Absent = key absent; `""` fails validation everywhere.
- **`network` is a closed enum** (`sandbox|testnet|mainnet`) inside the body, pinned to `l1ChainId`. An ephemeral env is a new *profile* on an existing *network* — preview envs cannot side-step mainnet fail-closed logic.
- **`canonical` is a top-level pointer** into `bands`: cutover is one atomic field edit, and two canonicals are unrepresentable. A band removed from `bands` is retired.
- **`shared` never contains `l2`** — every L2 contract is deployed per band. `bands.<id>.contracts` is one entry per contract the wallet must know about: `{ address?, classId, meta? }`. `classId` is required and `address` is not, because a contract can have a class with no canonical instance (paylinks are deployed per link, `alphaAccount` per user), while an entry with no class is one the wallet cannot verify. Key sets differ per band by design — a band predating a contract simply omits it.
- **`meta` is the one non-strict object.** Per-contract config with no other home; its shape belongs to whoever consumes it. Consumers validate their own payload fail-closed — `parseClaimFpcPolicyManifest` in `@obsidion/sdk` is the pattern, recomputing the policy root and rejecting any entry that does not reproduce it.
- **`class` fails closed.** `production|staging|ephemeral`; a consumer treats missing/unknown as `ephemeral`, which no release allow-list accepts. Ephemeral profiles require `expiresAt`; non-ephemeral profiles require https everywhere.
- **`vkeys` carries hashes, never full verifying keys.** The circuit is compiled into each app, so served bytes could only match-or-fail against the bundled copy; a hash gives the same cross-app skew detection at a fraction of the size. Both apps check their bundled vkey against it at boot.

The committed documents omit `publishedAt` freshness and `gitSha`; the publish CLI stamps both at upload time.

## Commands

```shell
pnpm start                     # dev server (localhost:8083): /health, /profiles/<id>.json, /oxide/sandbox.json
pnpm validate [paths…]         # strict-validate profile documents (defaults to profiles/)
pnpm test                      # vitest suite (schema rules, real server boot, client, publish plan)
pnpm publish:profile -- --profile profiles/testnet.json --bucket <b> [--distribution <id>] [--dry-run] [--no-stamp]
```

`CONFIG_SERVICE_PROFILES_DIR` points the dev server at generated documents (sandbox launchers); `CONFIG_SERVICE_BUCKET` / `CONFIG_SERVICE_DISTRIBUTION_ID` are the publish defaults. Bucket and distribution are always explicit inputs — there is deliberately no environment-name switch in this package.

## Consuming

`src/client.ts` — `fetchConfigProfile(profileUrl, { allowedClasses })` then `resolveBand(profile)`. Baked build config shrinks to `{profileUrl, band?}`. Release builds pass an explicit class allow-list; a 404 or expired profile is fatal by design (a torn-down env must fail loudly, not degrade to silently-stale cached config).
