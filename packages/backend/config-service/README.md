# config-service

Public, versioned wallet configuration — a served `.env` for the zkmoney backend and the mobile/web wallets. One JSON document per **profile** (`profiles/<profileId>.json`); the filename is an opaque profile id, so `staging-v5.json`, `mainnet-v5.json`, and an ephemeral stack's `a3f9c2e1.json` coexist in one bucket and resolve identically. In staging/prod the documents are static objects behind S3 + CloudFront (`iac/modules/config-service`); in dev/sandbox `src/serve.ts` serves the same documents locally — clients cannot tell the difference.

**A profile is one tier on one rollup.** The id names both, and `shared.rollupVersion` is what the document is scoped to. Deployments onto that rollup accumulate as `versions.v1`, `v2`, … forever, and the highest is live — so a cutover is an appended entry and nothing a consumer has to be re-pointed at. Migrating to a new rollup is the one thing that is not a version: it is a new document (`staging-v6.json`), which is exactly the moment a deliberate consumer redeploy is wanted. The `v<n>` counter is our own deployment count and resets per document; it is not an aztec version.

A value belongs in a profile only if it is **profile-anchored**: it differentiates by network and/or by version (contracts, rollup, or an endpoint that moves because a dependency bumped). Constants, secrets, operational tuning, and test-mode gates stay baked in the binary. Oxide-owned values are referenced by pointer (`versions.<id>.oxide.manifestUrl`), never copied.

**Class ids are served, and that is what the signature is for.** A served class id is only trustworthy if the document is signed: without a signature, whoever can write the bucket chooses which contract class the wallet accepts, which is strictly worse than baking the anchor into the binary. Signing is therefore a v1 requirement rather than a later hardening step, and the two travel as one change — served class ids and unsigned profiles must never ship together. `expectedGitSha` stays advisory either way: a client warns when the live oxide manifest has moved off it, and never adopts.

## Document shape (schemaVersion 1)

See `schema.ts` in `@obsidion/config-service` — it is the single normative definition. Structural rules it enforces:

- **Omit, never empty-string.** Absent = key absent; `""` fails validation everywhere.
- **`network` is a closed enum** (`sandbox|testnet|mainnet`) inside the body, pinned to `l1ChainId`. An ephemeral env is a new *profile* on an existing *network* — preview envs cannot side-step mainnet fail-closed logic.
- **There is no live pointer.** Version ids are `v1`, `v2`, … with no leading zeros, and the highest is live — so ordering is numeric, not lexicographic, and `v10` outranks `v9`. A consumer that must not move underneath itself passes an explicit version to `resolveVersion` instead.
- **A version is a self-contained snapshot of one deployment.** Everything that can move between deployments lives in it — `nodeUrl`, `l1RpcUrl`, the service URLs, `paylinkDomain`, the oxide pointer, the contracts, and the obsidion `gitSha` that deployment was cut from. Reading an older version therefore tells you what it actually shipped with, instead of borrowing whatever the current one uses. `shared` keeps only what no deployment in the document can change: `l1ChainId`, `rollupVersion`, and `xmtpEnv`. (The name collides with the oxide manifest's own `versions` map, which keys oxide's stack; `oxide.stack` is the key into theirs.)
- **`versions.<id>.contracts` holds both layers.** One entry per contract the wallet must know about. On L2, `{ address?, classId, meta? }` — `classId` required, `address` not, because a contract can have a class with no single deployed instance (paylinks are deployed per link, `alphaAccount` per user), while an entry with no class is one the wallet cannot verify. On L1, `{ address }` alone — there is no class to verify, only a deployed address, and the 20-vs-32-byte width tells the two apart. Obsidion owns `accountFactory` there, and every version must carry it as a non-zero L1 entry — the map does not bind names to layers, so a document rule does; the rest of the L1 surface is oxide's (reached through the manifest pointer) or the bundler's. Key sets differ per version by design.
- **`meta` is the one non-strict object.** Per-contract config with no other home; its shape belongs to whoever consumes it. Consumers validate their own payload fail-closed — `parseClaimFpcPolicyManifest` in `@obsidion/sdk` is the pattern, recomputing the policy root and rejecting any entry that does not reproduce it.
- **https is keyed on `network`, not on a self-declared tier.** Every network but `sandbox` serves real users over the public internet, so every endpoint must be https; a document cannot opt itself out. `expiresAt` is optional, and a client hard-fails an expired document.
- **`vkeys` carries hashes, never full verifying keys.** The circuit is compiled into each app, so served bytes could only match-or-fail against the bundled copy; a hash gives the same cross-app skew detection at a fraction of the size. Both apps check their bundled vkey against it at boot.

The committed documents omit `publishedAt` freshness and the top-level (document) `gitSha`; the publish CLI stamps both at upload time. Each version carries its own `gitSha` for the deployment it describes — a different field at a different level.

## Commands

```shell
pnpm start                     # dev server (localhost:8083): /health, /profiles/<id>.json, /oxide/sandbox.json
pnpm validate [paths…]         # strict-validate profile documents (defaults to profiles/)
pnpm test                      # vitest suite (shipped documents, real server boot, publish plan)
pnpm publish:profile -- --profile profiles/staging-v5.json --bucket <b> [--distribution <id>] [--dry-run] [--no-stamp]
```

`CONFIG_SERVICE_PROFILES_DIR` points the dev server at generated documents (sandbox launchers); `CONFIG_SERVICE_BUCKET` / `CONFIG_SERVICE_DISTRIBUTION_ID` are the publish defaults. Bucket and distribution are always explicit inputs — there is deliberately no environment-name switch in this package.

The **Publish config profiles** workflow reads those two from GitHub repository variables. Terraform does not write them, so after the apply that first stands a tier's store up, seed them once from `terraform output config_service_bucket` and `config_service_distribution_id` in `iac/deployment`. Publishing before that seeding fails on a missing bucket.

## Consuming

`client.ts` in `@obsidion/config-service` — `fetchConfigProfile(profileUrl)` then `resolveVersion(profile)`. Baked build config shrinks to `{profileUrl, version?}`. A 404, a schema violation, or an expired profile is fatal by design (a torn-down env must fail loudly, not degrade to silently-stale cached config).

**This package does not check identity — its consumers do**, and each one must. `resolveWalletProfile` (wallets) and `profileBoot.ts` (oidc-jwk-cron) compare the fetched `profileId` and `network` against what their build was built against. That pair prevents cross-wiring two honest documents, and it is deliberately all this schema asserts, since the tier taxonomy that used to gate release builds was removed. What it cannot express is "this build must never consume an ephemeral deployment": a short-lived stack that truthfully declares the expected `profileId` and `network`, and omits the optional `expiresAt`, is accepted. Profile ids are not bound to tiers by anything here — that binding lives in whoever publishes.
