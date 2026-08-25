# @obsidion/account-service

Obsidion's productionized **account-service** — the L1 ERC-4337 onboarding operator that lets an
L2-native user claim and own their `Registry` name. Forked/productionized from oxide's
`@oxide/account-service` reference.

Design: DESIGN.md §3.5 (backend services).

## Status

- ✅ **domain-signer (a2 path)** — the standalone EIP-712 `NameClaim` signer. Self-contained: needs
  only the `Registry` address, the `domainOwner` signer, and `buildNameClaimTypedData`. Includes the
  durable two-phase `domain_claims` ledger (§4.6) with a reservation lease (U5), per-device
  rate-limiting (§4.2), and the App-Attest gating middleware with the CAS counter hardening (§4.1).
- ✅ **paymaster + bundler (a1 gasless path)** — sponsorship + bundling behind
  `ENABLED_SERVICES=domain,paymaster,bundler`, in one of two boot-time modes switched on
  `OXIDE_ACCOUNT_PIMLICO_API_KEY`:

  - **Pimlico (production)** — Pimlico's verifying paymaster sponsors and re-prices the op and their
    bundler submits it; spend is bounded by the Pimlico sponsorship policy.
  - **Self (anvil/sandbox dev)** — our own `OxidePaymaster` + a raw-key `handleOps` bundler EOA, the
    local stand-in for Pimlico with identical routes and wire shapes.

  Both modes enforce the same op allowlist (`src/services/opAllowlist.ts`): only onboarding-shaped
  batches (`[userSignup]` [+ `addAuthKey`] [+ `setData`]) and the single-call `updateUserL2Address`
  refresh get sponsored, and a deploying op's `initCode` must target OUR `OxideAccountFactory`. The
  account deploys via `initCode` in its first sponsored op — the deploy, the name claim, and the
  first r1-key install land atomically in one k1-signed batch.
  Bundling is async: `POST /bundler/bundle` returns a `userOpHash` and the client polls
  `POST /bundler/receipt`. A duplicate submission of an op the bundler already carries is a typed
  409 with `reason: duplicate` — deterministic in self mode (the `submitted` set), a deliberately
  narrow string match on the Pimlico path (nonce errors, replacement-underpriced, and policy
  refusals keep the generic mapping: a false duplicate would report custody the bundler never
  took). `/bundler/receipt` has its own per-IP limiter (`receiptLimiter`) budgeted above the
  sync client's 1s/180s poll cadence times several users behind one NAT, so the default flow can
  never rate-limit itself.

  CORS exposes `Retry-After` so browsers can read the backoff the limiters, the credential gate's
  store-unavailable refusal, and the domain signer's clock refusal emit.

- ✅ **production App-Attest verifier** — cert-chain/OID/assertion verification
  (`src/gating/AppAttestVerifier.ts`). Under `IS_TEST_MODE` the gate is a pass-through, which is the
  locally-testable slice (plan D4).
- ✅ **X-session credential (browser path)** — the gate is credential-agnostic
  (`src/gating/credential.ts`): it owns the per-endpoint preimage binding and the CAS'd replay
  counter, and delegates possession to a `CredentialVerifier`. `app-attest` is iOS; `x-session` is
  browsers, which cannot do App Attest — an ECDSA P-256 signature over
  `sha256(preimage) || u32be(counter)` from a non-extractable key the browser mints, bound to an X
  account by `ENABLED_SERVICES=xauth` (OAuth 2.0 + PKCE, verifier held server-side).
  `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS` defaults to `app-attest` alone, so this is opt-in per tier;
  both can run at once. An x-session may only claim its own verified X handle: at mint the session
  stores a peppered digest of `namehash(<handle>.<ensDomain>)` — never the handle — and
  `/domain/sign` hashes the incoming nameHash the same way and 403s a mismatch. The ensDomain comes
  from the profile/manifest and is required with xauth (DESIGN.md §3.5). Session mint also enforces
  an account-age floor on the X
  account (`created_at` from `/2/users/me`): younger than `OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS`
  (default 365; 0 disables) is refused `403` + `reason: x_account_too_young`, and a response with
  no usable `created_at` fails closed as `x_account_age_unknown`. The age is checked in memory and
  never stored.
- ✅ **local-anvil harness e2e** (§5) — proves the full gasless flow end-to-end in self mode against
  `anvil --odyssey` (the EIP-7951 P-256 precompile at 0x100).

## Flows

Both diagrams follow `docs/conventions/sequence-diagrams.md`. Every mutating route is credential-
gated: the request carries an App-Attest assertion (iOS) or an X-session signature (browser) over
that route's service-namespaced preimage, so a credential minted for one operation cannot be spent
on another. `IS_TEST_MODE=true` makes the gate a pass-through for local dev.

### Registration (a1 gasless onboarding)

One sponsored UserOp does everything: its `initCode` creates the account, and its batch claims the
name, installs the first passkey, and publishes the XMTP binding. The service never holds the op's
signing key — the wallet signs, the service sponsors and forwards, Pimlico bundles.

```mermaid
sequenceDiagram
  participant App as Wallet app
  participant AS as account-service
  participant DB as Postgres ledger
  participant PIM as Pimlico
  participant EP as EntryPoint v0.8
  participant REG as Registry

  Note over App,AS: Enrollment happened once per install - App Attest keyId on iOS, X session in the browser
  Note over App: Derive the bootstrap k1 key from the wallet secret, predict the CREATE2 account, compose nameHash
  App->>REG: readUserAddress nameHash
  Note over App,REG: Already mine - done. Owned by someone else - pick another tag.

  App->>AS: POST domain sign with keyId, nameHash, userAddress
  AS->>DB: reserve domain_claims - one live claim per device and name
  AS->>AS: sign the EIP-712 NameClaim with the domainOwner key
  AS->>DB: finalize - stored claim replays free while in window
  AS-->>App: signature, nonce, deadline

  Note over App: Build the op - initCode when the account has no code, batch is userSignup then addAuthKey then setData
  App->>AS: POST paymaster sponsor with keyId and the unsigned op
  AS->>AS: opAllowlist - batch shape, targets, selectors, factory pin on initCode
  AS->>PIM: pm_sponsorUserOperation
  PIM-->>AS: re-priced gas fields and paymasterAndData
  AS-->>App: accountGasLimits, preVerificationGas, gasFees, paymasterAndData

  App->>App: adopt ONLY the four sponsored fields, derive userOpHash locally, sign with bootstrap k1
  Note over App: sender, nonce, initCode, callData stay client-controlled - the sponsor can re-price but never redirect
  App->>AS: POST bundler bundle with keyId, signed op, userOpHash
  AS->>AS: opAllowlist again on the final op
  AS->>PIM: eth_sendUserOperation
  PIM-->>AS: userOpHash
  AS-->>App: userOpHash

  loop every ~1s until receipt or 180s timeout
    App->>AS: POST bundler receipt with userOpHash
    AS->>PIM: getUserOperationReceipt
    AS-->>App: receipt null while pending
  end

  PIM->>EP: handleOps
  EP->>EP: create the sender from initCode via OxideAccountFactory
  EP->>EP: validateUserOp - bootstrap k1 signature, then paymaster validation
  EP->>REG: userSignup - claim the name for the account
  Note over EP,REG: the same batch installs the first r1 key and writes the XMTP binding as account self-calls
  AS-->>App: receipt txHash and success
  App->>REG: readUserAddress until the name resolves to the account
```

Load-bearing details:

- **The allowlist runs twice** — at sponsor time on the unsigned op and at bundle time on the final
  op — so what Pimlico pays for and what it submits are both shape-checked. Only the four
  onboarding batches and the `updateUserL2Address` single-call are sponsorable, and a deploying
  op's `initCode` must target OUR `OxideAccountFactory`.
- **The client trusts nothing it didn't send.** It adopts only the four sponsored fields, re-derives
  `userOpHash` itself, and signs that — a swapped `sender` or `callData` would change the hash.
- **The domain ledger is the scarce resource**: one live NameClaim per device and name, replayed
  free while in its validity window, and a hard cap of `ACCOUNT_MAX_CLAIM_ATTEMPTS` fresh claims
  (increment-only). The Registry enforces one name per account and first-writer-wins on names.
  The exhausted refusal is a 429 carrying `reason: claim_attempts_exhausted` — machine-readably
  distinct from the route limiter's 429, because only the exhausted class may terminal-fail a
  client-side registration; a shared-IP rate limit must only back off.
- **The deadline clock refuses rather than degrades.** The NameClaim deadline is signed against
  chain time whenever an L1 RPC is configured — the profile always supplies one, and
  `OXIDE_ACCOUNT_L1_RPC_URL` overrides it with a keyed endpoint — including a domain-only tier,
  whose clock client skips the P-256 preflight (that check belongs to the paymaster/bundler
  services). A configured-but-unreadable clock is a 503 with `Retry-After`, thrown before the
  ledger is touched so no attempt is consumed, bridged through RPC blips by a ~60s last-good
  staleness cache.

### Sponsored L2-address refresh (updateUserL2Address)

The post-migration repoint: an already-onboarded account updates its `l2Address` and
`rollupVersion` so deposits-by-name resolve against the new generation's SIPA. Same sponsor and
bundle rails, but no name claim — it routes around the domain ledger entirely, and the op is signed
by the account's installed r1 passkey, not the bootstrap key (an onboarded account rejects
bootstrap-k1 signatures).

```mermaid
sequenceDiagram
  participant App as Wallet app
  participant AS as account-service
  participant PIM as Pimlico
  participant EP as EntryPoint v0.8
  participant REG as Registry

  Note over App: Already onboarded - the op is a single call, signed by the installed r1 passkey
  App->>AS: POST paymaster sponsor with the updateUserL2Address op
  AS->>AS: opAllowlist - update shape, no name claim, no domain ledger
  AS->>PIM: pm_sponsorUserOperation
  PIM-->>AS: re-priced gas fields and paymasterAndData
  AS-->>App: sponsored fields
  App->>App: adopt sponsored fields, derive userOpHash, sign with the r1 key
  App->>AS: POST bundler bundle with keyId, signed op, userOpHash
  AS->>PIM: eth_sendUserOperation
  AS-->>App: userOpHash
  App->>AS: poll POST bundler receipt until mined
  PIM->>EP: handleOps
  EP->>EP: validateUserOp - r1 WebAuthn signature via the P-256 precompile
  EP->>REG: updateUserL2Address - repoint l2Address and rollupVersion
  Note over App,REG: deposits by name now resolve against the new generation SIPA
```

## Rate limiting

Counters live in Postgres (`rate_limit_counters`, migration 007), shared by every replica — so
scaling the service out no longer multiplies each budget by the replica count. Raising
`desired_count` or enabling autoscaling is safe.

Seven namespaces, and they are not interchangeable:

| Namespace | Routes | Budget | Keyed on |
| -- | -- | -- | -- |
| `open:attest`, `open:xauth-start`, `open:xauth-session` | the credential-*issuing* routes, one namespace each | 10 / 15min | IP |
| `onboarding-gated` | `/domain/sign`, `/paymaster/sponsor`, `/bundler/bundle` | 40 / 15min | IP |
| `subject` | `/paymaster/sponsor`, `/bundler/bundle` | 12 / 15min | verified credential subject |
| `receipt` | `/bundler/receipt` | 300 / min | IP |

The credential-issuing routes keep a namespace each because they run no gate, sit ahead of
request validation, and do real external work per admitted request — a flood of one must not
spend what another needs. The gated routes share one, since the gate backstops them whatever the
ceiling; 40 covers a fully-retried web registration (12 calls) with room for a second attempt.
`subject` sits below `onboarding-gated` so a single caller exhausts its subject budget before its
own share of the IP budget. That bounds one caller, not a shared address: the IP limiter runs
*before* the credential gate, so anyone on the same NAT or viewer IP can spend `onboarding-gated`
with requests that never authenticate, and a legitimate caller then sees an IP refusal with its
subject bucket untouched. A per-IP budget cannot fix that — the subject limiter and the
sponsorship quota are the identity-keyed bounds that can.

**Store failures pass the request through.** A limiter bounds load and cost, so refusing everyone
because a counter is unreadable causes a bigger outage than the load would; the spend-bearing
routes keep the credential gate, the op allowlist, and the fail-*closed* sponsorship quota
meanwhile. That asymmetry with the quota ledger is deliberate — a quota failure risks money, a
limiter failure risks load. Note the WAF's rate rule is per-IP, so it is not the backstop against
a distributed flood.

**Keys are never stored in the clear.** `key_hash` is `HMAC(ACCOUNT_RATE_LIMIT_PEPPER, key)`, so a
snapshot, backup or replica reveals neither who called nor from where — rate limiting only ever
compares keys for equality. The pepper is required (the service will not boot without it outside
test mode), must be identical on every replica, and has no default: a shared constant would be no
secret, and a per-process value would silently un-share the counters. Plain SHA-256 would not do
either — IPv4 is 2³² and brute-forces in minutes. Lapsed rows are swept oldest-first on a bounded
per-pass budget, so retention is bounded rather than exactly one window: sustained churn above the
batch size drains over several passes. The table stays a counter rather than an access log.

Rotating the pepper resets all counters. Harmless, except that during a rolling deploy the two
generations briefly form separate buckets, so a client can see up to double its budget for the
length of the rollout.

## Sponsorship quota

Sponsoring an op costs real money, so two per-subject bounds sit behind the credential gate,
keyed on the subject the gate verified (App-Attest key id, or the X user id) rather than on
anything the caller can rotate:

| Bound | Limits | Refusal |
| -- | -- | -- |
| Quota ledger (`sponsorship_quota`) | Sponsored **ops** per subject per rolling window | `429` + `reason: sponsorship_quota_exceeded` + `Retry-After` |
| Subject limiter | Gated-route **call volume** per subject | `429` from the limiter |

The ledger exists because Pimlico's own per-user cap keys on the smart-account address, which
costs an attacker nothing to mint fresh on every deploy. A slot is `(subject, account, nonce)`:
pre-inclusion retries rebuild against the same nonce and replay for free, while anything that
advances the nonce — a later sponsored `updateUserL2Address` — is new spend and takes its own
slot. A second attempt on a slot whose first attempt has not settled is refused with `503`
+ `reason: sponsorship_inflight`; that is what keeps admitted spend at the cap when requests
race. A slot whose sponsor fails is handed back, so an outage does not silently eat someone's
budget — but only by the request that opened it. A slot re-owned after its settle window is
admitted on the same terms and never released, because its predecessor may have been sponsored
without the ledger recording it.

Recording a spend is durable rather than best-effort. The write attempt on the response path is
short, so a stalled ledger never holds a reply the caller earned; anything it cannot land is
retried in the background, and a settle abandoned for good says so under
`[paymaster/sponsor] settle unrecorded`. What survives neither — a restart mid-stall — is caught
by the retention pass, which stamps any slot left unsettled past the settle window so it stops
being re-ownable.

| Variable | Default | Notes |
| -- | -- | -- |
| `ACCOUNT_SPONSORSHIP_QUOTA_MAX` | `5` | `0` disables the ledger — refused on a deployed tier unless `ALLOW_QUOTA_DISABLED=true` |
| `ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS` | `86400` | Must exceed the window a sponsorship can still be settling in (sponsor deadline + settle retries); boot refuses anything lower |

**Staging runs many onboardings from one operator account**, so raise the max there (or rotate
test subjects) before a long smoke — the default refuses the sixth registration in a day.

`POST /bundler/receipt` is bounded differently, because it is open by necessity — a client
polling for inclusion has no credential to present, so no subject exists to key a budget on.
Instead its lookups are memoized per userOpHash (`src/services/bundler/receiptCache.ts`, wrapped
around whichever bundler mode is selected): concurrent pollers share one upstream call, a landed
receipt is final so it is served from memory until evicted, and only "not included yet" carries a
short TTL. That caps upstream calls per hash per window regardless of how fast a caller replays
it. Two bounds keep the mechanism from becoming its own problem: callers share an unsettled
lookup only for a bounded stretch, so a hung upstream degrades to the un-cached behavior rather
than pinning that hash, and eviction never drops a lookup someone is still waiting on. Receipts
stay advisory either way — terminal decisions are made on Registry reads.

What none of this bounds, deliberately: the price of any single op (that is the Pimlico
sponsorship policy's per-op cap and monthly budget — both walls are needed); a device that
reinstalls the app and mints a fresh App-Attest key id; and someone who controls several real X
accounts. A slot abandoned by a crash before its release is redrivable only by a retry of the same
op — otherwise it occupies one of the subject's slots until the window expires.

Support query — "why is this user being refused?":

```sql
SELECT nonce, granted_at, sponsored_at
  FROM sponsorship_quota
 WHERE subject = 'x-session:x_...'   -- or 'app-attest:<keyId>'
   AND granted_at > now() - interval '24 hours';
```

`account` is an opaque keyed digest (`HMAC(pepper, label ‖ NUL ‖ addressBytes)` — the NUL byte
separates the label from the address), so the query is subject/timing-only: it cannot be eyeballed
against an L1 address. Correlating a candidate address requires computing the digest out-of-band
with the tier's `ACCOUNT_RATE_LIMIT_PEPPER` and the `sponsorship-quota:account` label
(`src/stores/identityHash.ts`). Rows are also transient: the retention sweep drops them once the
quota window (plus an hour of grace) has lapsed.

## Run (domain-signer, local)

```sh
docker compose up -d                 # postgres:16-alpine
pnpm db:migrate
ENABLED_SERVICES=domain \
IS_TEST_MODE=true \
CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json \
CONFIG_EXPECTED_PROFILE_ID=sandbox \
NETWORK=sandbox \
OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY=0x... \
  pnpm start                         # config-service host serving on 8083
```

```sh
curl -s localhost:5060/health
curl -s localhost:5060/domain/info
curl -s -X POST localhost:5060/domain/sign \
  -H 'content-type: application/json' \
  -d '{"keyId":"dev","nameHash":"0x...","userAddress":"0x..."}'
```

Under `IS_TEST_MODE=true` the App-Attest gate is bypassed; outside test mode every mutating endpoint
requires an `x-app-attest-assertion` header.

## Run (a1 gasless, live-dev)

The full onboarding path (domain + paymaster + bundler) on Sepolia, sponsored through Pimlico. Copy
`.env.example` and fill in the profile triple + the Pimlico API key (create a sponsorship policy
in the Pimlico dashboard to cap spend) — the registry, factory and chain id come from the profile
and the oxide manifest it points at:

```sh
cp .env.example .env             # edit: CONFIG_PROFILE_URL/CONFIG_EXPECTED_PROFILE_ID/NETWORK + Pimlico key + domain-owner key
docker compose up -d                 # postgres:16-alpine
pnpm db:migrate
pnpm start                           # ENABLED_SERVICES=domain,paymaster,bundler
```

The service fails closed at boot when the L1 chain lacks the EIP-7951 P-256 precompile — a
precompile-less chain reverts every WebAuthn validation.

The domain-owner key is a root key (§4.7): a raw `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` is refused
outside `IS_TEST_MODE` unless `ALLOW_RAW_KEYS=true` — staging/prod use
`OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN`. Self-mode raw keys
(`OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY` / `OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY`) are guarded the
same way and only belong on anvil/sandbox.

## Layout

```
app.ts                       createApp(config) factory + guarded main()
src/config.ts                loadConfig(profile): AccountServiceConfig (incl. the Pimlico/self mode switch)
src/pimlico_client.ts        packed-op JSON-RPC client for Pimlico's bundler + paymaster
src/signers/OperatorSigner   KMS-or-privkey domainOwner signer
src/services/domain/         a2-capable standalone NameClaim signer
src/services/paymaster/      PaymasterService: Pimlico + self implementations + gated router
src/services/bundler/        BundlerService: Pimlico + self implementations + gated router
src/services/opAllowlist.ts  the onboarding op-shape allowlist both a1 routers enforce
src/gating/                  appAttest (CAS) + x-session credentials + rate-limiting middleware
src/stores/                  PgAppAttestStore (CAS) + PgClaimStore (domain_claims) + PgXSessionStore
src/db/                      pool + migrate + migrations
src/middleware/validation    zod validateRequest
```
