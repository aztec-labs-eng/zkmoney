# @obsidion/account-service

Obsidion's **name-claim server** for deposit-gated registration: signs the EIP-712 `NameClaim`
that authorizes an L1 account to claim an oxide `Registry` name, plus the operator-signed
`SignedTerms` issued beside it that set the registration fee and minimum deposit for that name.

## Status

- ✅ **domain-signer** — the standalone EIP-712 `NameClaim` signer. Self-contained: needs only the
  `Registry` address, the `domainOwner` signer, and `buildNameClaimTypedData`. Includes the durable
  two-phase `domain_claims` ledger (per-device claim reservation with a lease + attempts cap).
- ✅ **name-policy gate** (`src/stores/PgNamePolicyStore.ts`) — runs ahead of the per-device ledger
  on every `/domain/sign` call: a blocklist (`name_blocklist`, seeded by every roll's `migrate.ts`
  from `src/db/seed/reservedNames.ts` under the profile's wire domain) refuses outright, and a
  global reservation lock (`name_reservations`) refuses a name already held by a different
  credential subject, closing the gap the per-device ledger cannot see (it only knows "did THIS
  device claim this name," never "does ANY device hold it").
- ✅ **signed registration terms** (`src/services/domain/registrationTerms.ts`) — an EIP-712
  `SignedTerms(nameHash, owner, fee, minDeposit, nonce, deadline)` under the
  `Oxide RegistrationController` domain, pinned byte-for-byte against the RegistrationController
  contract (`test/registrationTerms.test.ts`), attached beside the NameClaim whenever the resolved
  oxide manifest carries a controller. The reduced schedule (`ACCOUNT_REGISTRATION_EARNED_MIN`
  mandatory alongside the standard one; `ACCOUNT_REGISTRATION_EARNED_FEE` optional, defaulting to
  the registration sweep fee) is quoted while `ACCOUNT_FREE_WAIVER_MAX` (0 by default) still has
  room, the standard one (`ACCOUNT_REGISTRATION_FEE` and `_MIN`) after. A redeemed golden ticket
  buys its own schedule out of the same cap (`ACCOUNT_GOLDEN_TICKET_FEE` / `ACCOUNT_GOLDEN_TICKET_MIN`:
  the sweep fee and 0 by default); `ACCOUNT_GOLDEN_TICKET_PAUSED=1` stops issuing tickets while
  redeemed ones keep their schedule. Every signed fee must reach `ACCOUNT_REGISTRATION_SWEEP_FEE` or
  boot fails. `terms_grants` persists nonce and amounts per name, so a re-sign reproduces the
  original quote under a fresh deadline rather than minting a second live nonce — the contract's
  nonce is single-use and a separate namespace from the domain-auth nonce.
- ✅ **drawn names** (`src/services/domain/drawnNames.ts`) — `POST /domain/draw` hands a wallet
  with no passkey yet a random tag and the grant that prices it at the earned schedule outside the
  cap. See "Drawn names" below.
- ✅ **deposit receipts** (`src/depositReceipts/`) — `POST /domain/deposit-receipt` signs what the
  ClaimFPC needs before it pays for a sign-up's sweep. See "Deposit receipts" below.
- ✅ **bootstrap-key credential gate** (`src/gating/bootstrapKeyCredential.ts`) — the sole
  `/domain/sign` gate. The wallet's own bootstrap key signs the request preimage directly (a raw
  ECDSA signature recovered with `viem`'s `recoverAddress`); no session mint, no stored key
  material, no replay counter (the preimage already binds the signature to one exact
  `(nameHash, userAddress, nonce)`).

**Removed**: the a1 gasless-onboarding stack (Pimlico +
self-mode paymaster/bundler, the op-shape allowlist, the per-subject sponsorship-quota ledger, the
receipt cache) and the X-session + App-Attest credential gates. Migrations 011–013 drop their
tables.

## Boot config

The chain-bound half of the config comes from the config profile `CONFIG_PROFILE_URL` names — the
only source, on every tier: the chain id from the document's `shared` block, then the `Registry` and
(when present) `RegistrationController` from the oxide manifest the resolved version points at, and,
for golden tickets, the token (that manifest entry's `l2Token`), the Aztec node (the resolved
version's `nodeUrl`), the current paylink class ids (its `paylinkDirect` and `paylinkEmail`
entries) and the older paylink classes its reviewed artifact manifest lists, fetched on the first
ticket that names one.
`src/profileBoot.ts` refuses a document whose `network` or `profileId` disagrees with `NETWORK` /
`CONFIG_EXPECTED_PROFILE_ID`, and a manifest whose chain id disagrees with the profile's. The L1 RPC
is the one value the env wins on: a non-blank `OXIDE_ACCOUNT_L1_RPC_URL` overrides the profile's
public node, because a keyed endpoint is a credential the public document cannot carry. The golden
ticket's node credential is `AZTEC_NODE_API_KEY`, sent as a request header; the profile never
carries it. Everything else (keys, schedules, limits, and `ACCOUNT_GOLDEN_TICKET_THRESHOLD`, which
turns tickets on) stays env.

## Entitlements (who gets a free tag)

`SignedTerms` quotes the reduced schedule only for a subject holding a row in `entitlements`, and
the standard schedule for everyone else — so a free tag cannot be issued to someone who has not
earned one. The row is keyed by the bootstrap address the credential gate recovers, so it follows
the person rather than one name, and survives them picking a different tag. A standard quote
upgrades to reduced once the row appears (nonce preserved, never the reverse), because the campaign
reserves a name before anything is earned.

## Drawn names (random tags)

A wallet entering with no passkey yet asks `POST /domain/draw { ensDomain }` for a random tag of
the form `<word>-<word>` (3 to 7 letters each). The service picks a name that no reservation,
blocklist entry, live grant or L1 registration holds, mints a `name_grants` row of kind `drawn`
for it (token hash only, one day to spend) and answers with the tag, its node, the bearer token
and the expiry. The wallet puts the tag in the passkey it creates
next, then presents the token on `/domain/sign` the way a `?grant=` token is presented: the grant
binds to the signing key, and the name is quoted the earned schedule outside
`ACCOUNT_FREE_WAIVER_MAX`, spending no entitlement and binding no golden ticket. Only a drawn
grant creates drawn terms. The terms then stay with the name, so a later holder of a lapsed drawn
name is quoted them too: anyone can draw such a name free, so nothing is lost.

Until it expires, a draw holds its name: a sign by any other key answers `409 name_reserved`, and
the availability probe reports the name reserved except to the grant's own token.

An unspent draw past its expiry no longer binds: presented, it confers no drawn price and stays
unspent, and the retention sweep deletes it so the name frees for another draw. A spent one keeps
binding for its key, like any grant, and that key keeps the drawn price on a sign without the token.
Unlike an operator grant, a drawn grant does not waive the blocklist.

`ensDomain` is the caller's because a deployment may leave the wire domain to the app; where the
profile pins one, another is a `403 domain_mismatch`. The first label is always the drawn tag, so
the domain cannot steer a draw onto a chosen name. The route has its own budget: 10 draws per viewer
(one IPv4 address or IPv6 /64) per 10 minutes, and 300 a minute per replica, which holds even while
the limiter store is down.

## Flow

Every mutating route except `/domain/draw` and `/domain/deposit-receipt` is credential-gated: the
request carries a bootstrap-key signature over that route's service-namespaced preimage, so a
signature minted for one operation cannot be spent on another. `IS_TEST_MODE=true` makes the gate a pass-through for local dev.

```mermaid
sequenceDiagram
  participant App as Wallet app
  participant AS as account-service
  participant DB as Postgres

  Note over App: Derive the bootstrap key from the wallet secret, predict the account, compose nameHash
  App->>AS: POST domain sign with keyId, nameHash, userAddress, nonce (bootstrap-key signature over the preimage)
  AS->>DB: checkAndReserve — blocklist, then the global name_reservations lock
  Note over AS,DB: blocked -> 403 reason name_blocked; held by another subject -> 409 reason name_reserved
  AS->>DB: reserve domain_claims — one live claim per device and name, under the request's nonce
  AS->>AS: sign the EIP-712 NameClaim with the domainOwner key
  AS->>DB: finalize — stored claim replays free while in window
  AS->>DB: getOrCreateTerms — the reduced schedule while the cap has room, the standard one after
  AS-->>App: signature, nonce, deadline, optional terms
```

Load-bearing details:

- **The name-policy gate runs BEFORE the per-device ledger.** A blocked or already-reserved name
  never reaches `domain_claims` at all — no nonce spent, no signature produced.
- **The domain ledger is the scarce resource per device**: one live NameClaim per `(device, name)`,
  replayed free while in its validity window, and a hard cap of `ACCOUNT_MAX_CLAIM_ATTEMPTS` fresh
  claims. The exhausted refusal is a 429 carrying `reason: claim_attempts_exhausted` — distinct from
  the route limiter's 429, since only the exhausted class may terminal-fail a client-side
  registration.
- **The wallet picks the claim's nonce.** The body carries it as a 0x 32-byte hex string: a non-zero BN254 field element, because ClaimFPC's NameClaim gate admits only a nonce that commits to the L2 address it subscribes. The service signs that nonce and no other. No two rows of `domain_claims` hold one nonce (`domain_claims_nonce_idx`), so nobody gets a second signature over a pending nonce to burn on L1 before its holder registers. The refusal is a 409 carrying `reason: claim_nonce_taken`, and it stands until the retention sweep deletes the holder's row, a day past the claim's deadline. It comes before `claim_inflight` and `claim_attempts_exhausted`, so a wallet that tries its nonces in turn reaches the one its own claim holds. A repeat under the stored nonce replays the claim, or signs it again with a fresh deadline once it lapsed. A repeat under another nonce re-reserves the name under it and spends an attempt: the row keeps the nonces it replaced and is refused them, so a replayed request cannot move it back.
- **The global reservation is the scarce resource across devices.** `name_reservations` holds one
  row per name, refreshed atomically for the same holder or handed to a new one once its deadline
  lapses.
- **Terms degrade, never fail the claim.** If the terms store errors, the NameClaim is still
  returned without terms — the contract's immutable schedule then applies.
- **The deadline clock refuses rather than degrades.** The NameClaim/terms deadline is signed
  against chain time — the profile always supplies an L1 RPC, and `OXIDE_ACCOUNT_L1_RPC_URL`
  overrides it with a keyed endpoint. A configured-but-unreadable clock is a 503 with `Retry-After`,
  thrown before the ledger is touched so no attempt is consumed, bridged through RPC blips by a ~60s
  last-good staleness cache.

## Deposit receipts

A sign-up costs nothing until its deposit is swept, but the sweep's relay request locks AZTEC that all users share. So the ClaimFPC pays for the sweep only with a receipt from this service: an EIP-712 `DepositReceipt(claimNonce, validUntil)` under the NameRegistry's domain, signed by the domain owner and good for one transaction.

`POST /domain/deposit-receipt` takes `{ sweep }`, the calldata of the registration factory's `deployAndSweep`, and answers `{ validUntil, signature }`. It signs only if that call runs on L1 now, which takes a deposit that covers the fee and the minimum, a free name, and an unspent NameClaim this service signed. The route is open: the receipt names the claim's nonce, which binds the wallet's L2 address, so no other wallet can use it.

The depositor can take the deposit back afterwards, so `ACCOUNT_DEPOSIT_RECEIPT_LIMIT` (20) caps the open receipts, and with them what fake sign-ups can lock. `deposit_receipts` counts them:

- A receipt is valid for an hour. The same claim gets the same receipt again while 15 minutes are left.
- A name has one valid receipt at a time. Each further one waits longer, 0, 1, 3, 7… hours after the last ends, so that one deposit takes at most 6 places.
- It is open until its name registers, or until `ACCOUNT_DEPOSIT_RECEIPT_HOLD_SECONDS` (two days) after it expires. The service looks for registered names only once the cap is reached.
- A name that registers closes its newest receipt only: the sweep of an older one never ran, so what it locked stays locked until it is refunded.

| Refusal | Reason | Meaning |
| --- | --- | --- |
| 400 | | Not the calldata of a registration sweep |
| 409 | `sweep_reverts` | No deposit yet, or the name or its claim is spent |
| 409 | `receipt_held` | The name gets its next receipt after `Retry-After` |
| 503 | `receipts_full` | The cap is reached |
| 503 | | L1 or the database did not answer |

## Reservation lookup

`POST /domain/reservation` answers "which names has this key claimed?" A passkey yields two
candidate wallet keys, and a browser that has never held the account opens one only when an outside
record names it. Before a claim is registered on-chain, and when the launch campaign never saw the
signup, this ledger is the only record that does.

- **Body** `{ keyId, timestamp }` (unix seconds), signed like `/domain/sign` but over
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:<subject>:<timestamp>`. A timestamp more than 300s from
  this server's clock is a 401: the preimage carries no nonce, so the bound is what keeps a captured
  lookup from being replayed forever. An unsigned request is a 401 `missing credentials`, which is
  also how a rollout checks the route is live.
- **Reply** `{ nameHashes, issued }`: the `name_hash` of every `domain_claims` row under the
  verified key, whatever its status or deadline, until the retention sweep removes it; and
  `issued`, one `{ nameHash, hold: { deadline } }` per live `name_reservations` hold the key has
  that a signed claim stamped `issued_at`, with the hold's end in unix seconds. That list is what
  the launch campaign trusts when it records a reservation its own write missed, end included. The
  stamp lives as long as the hold (a claim row is swept after about a day, a hold after its 7 days),
  is null for a hold whose sign never finished, and resets when another key takes the name over; a
  lapsed hold is left out, stamped or not, since the name is anyone's past its deadline. It reads
  nothing else and writes nothing.
- **Limits**: the `onboarding-requests` ceiling it shares with `/domain/sign`, never the name budget.
  `FREEZE` refuses it like any POST.
- Under `IS_TEST_MODE` the gate is a pass-through, so the route becomes an unsigned lookup by the
  caller's `keyId`. The same switch already opens `/domain/sign`; never set it on a real tier.

## Rate limiting

Counters live in Postgres (`rate_limit_counters`, migration 007), shared by every replica — so
scaling the service out does not multiply the budget by the replica count.

Two ceilings on `/domain/sign`, both keyed on the viewer address (pre-gate — the device keyId is
caller-supplied and untrusted until the gate verifies it): `onboarding-gated`, 3 names / 10min, and
`onboarding-requests`, 100 requests / 10min. `/domain/reservation` and `/domain/deposit-receipt`
count against the second only.

The name budget buys distinct names, not requests. A viewer coming back for a name it was already
charged for — a re-issued claim, a reload, a resumed ceremony — is waved through, so no client can
lock itself out of its own registration; the `onboarding-name-ip` namespace holds those markers,
claimed atomically so two concurrent submissions of the same new name cannot each spend a slot, and
given back when the limiter refuses. A body with no well-formed `nameHash` is charged every time, or
a malformed flood would be free after its first request. Riding free is not unlimited: the request
ceiling always applies, because every free retry still costs credential recovery, an L1 clock read,
ledger work and a signature.

### Naming the viewer behind a server-side caller

The launch campaign calls `/domain/sign` from its own backend, so the address this service sees is
the campaign's egress and every campaign visitor would share one budget.
`ACCOUNT_TRUSTED_PROXY_TOKEN` lets it say who it is acting for: present the token in
`x-obsidion-proxy-token` and the viewer in `x-obsidion-viewer-ip`, and the limiter keys on the
latter. Without a matching token the headers are ignored — they are trivially forged otherwise. Set
the same value on both services; unset disables the mechanism.

`x-forwarded-for` cannot do this job. CloudFront and the ALB append to whatever the campaign writes,
so `trust proxy` resolves the campaign's own Lambda rather than the address it meant to name.

**Store failures pass the request through.** A limiter bounds load, so refusing everyone because a
counter is unreadable causes a bigger outage than the load would.

**Keys are never stored in the clear.** `key_hash` is `HMAC(ACCOUNT_RATE_LIMIT_PEPPER, key)`. The
pepper is required (the service will not boot without it outside test mode), must be identical on
every replica, and has no default.

## Run (local)

```sh
docker compose up -d                 # postgres:16-alpine
ENS_DOMAIN=oxidestaging.eth pnpm db:migrate   # also seeds name_blocklist; unset, the seed is skipped locally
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
  -d '{"keyId":"dev","nameHash":"0x...","userAddress":"0x...","nonce":"0x..."}'
```

Under `IS_TEST_MODE=true` the credential gate is bypassed; outside test mode `/domain/sign` requires
an `x-obsidion-bootstrap-signature` header.

The domain-owner key is a root key (§4.7): a raw `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` is refused
outside `IS_TEST_MODE` unless `ALLOW_RAW_KEYS=true` — staging/prod use
`OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN`.

## Layout

```
app.ts                              createApp(config) factory + guarded main()
src/config.ts                       loadConfig(profile): AccountServiceConfig
src/profileBoot.ts                  the config-profile + oxide-manifest resolver (chain id, Registry, controller, factories, paylink class ids)
src/clients.ts                      viem L1 client and the L1 reads the service signs by
src/signers/OperatorSigner          KMS-or-privkey domainOwner signer
src/services/domain/                DomainService: NameClaim + SignedTerms signer
src/depositReceipts/                the deposit receipt route, its signer and its ledger
src/gating/bootstrapKeyCredential.ts the sole /domain/sign credential (bootstrap-key signature)
src/gating/credential.ts            credential gate: preimage binding + subject resolution
src/gating/rateLimiting.ts          onboarding-gated limiter
src/stores/PgClaimStore.ts          domain_claims — per-device NameClaim ledger
src/stores/PgNamePolicyStore.ts     name_reservations + name_blocklist + terms_grants
src/db/                             pool + migrate + migrations
src/middleware/validation           zod validateRequest
```
