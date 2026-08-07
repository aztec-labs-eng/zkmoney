---
title: X signup — session-gated NameClaim on the existing rail
---

# X signup — session-gated NameClaim on the existing rail

How "claim your X handle" works. No X-specific infrastructure exists in the repo (no OAuth
client, no credentials — verified); the flow composes the existing gasless tag-claim rail with a
new X-session gate. The trust property: **X's word is converted into our session, which gates the
one authority signature (`NameClaim`); the signature itself never references X** and its
semantics stay identity-only.

## 1. The existing tag-claim rail (reference)

A tag (`alice.zk.money`) is a name on oxide's L1 `Registry`, claimed via a gasless ERC-4337
`userSignup` brokered by `account-service` (DESIGN.md §3.4.3):

1. Client derives the bootstrap secp256k1 EOA from the wallet master secret, predicts the
   counterfactual `OxideAccount` (CREATE2), calls `POST /bundler/deploy` (idempotent).
2. Client builds one op: `executeBatch([userSignup, addAuthKey(r1)?, setData(XMTP)?])`.
3. account-service signs the EIP-712 `NameClaim(nameHash, userAddress, nonce, deadline)` with the
   **domainOwner** key (an address pinned in the Registry; the non-rotatable operator role),
   sponsors via `OxidePaymaster`, bundles. `Registry._consumeDomainAuth` verifies + burns the
   nonce (`Registry.sol:307-318`; nonces are issuer-chosen arbitrary uint256, single-use).
4. Success: `Registry.readUserAddress(nameHash) == OxideAccount`.

Key code: `packages/backend/account-service/` (routes `/domain/sign`, `/paymaster/sponsor`,
`/bundler/*`, `/attest/key`; every mutating route gated — App Attest on mobile);
`domain_service.ts:55-100` (nonce reservation + signing); the orchestration both clients share,
`startOxideRegistrationSession` + `resumeOxideRegistration` (`@obsidion/front-core`, idempotent and
resume-safe). Resolution is tag → address only (one-way nameHash; no reverse lookup; no gasless
rename).

## 2. What exists adjacent (do not confuse)

- **Twitter paylink flavor** (`paylink_twitter`, zkTLS over the X API): an escrow-claim mechanism,
  contract/SDK-complete but UI-unwired and with no live zkTLS provider (fixture-only). Unrelated
  to signup; a possible future trust upgrade for handle proofs.
- **web-faucet Google OAuth** (`packages/web-faucet/api/auth/*`): the auth-shape template — see §3.

## 3. The decided web flow

1. **Browser → account-service:** X OAuth (PKCE), mirroring web-faucet's load-bearing details:
   canonical-host bounce, `state`+`nonce` in one short-lived cookie.
2. **Server ↔ X (only contact):** exchange the code, `GET /2/users/me` → `{numeric id, handle}`.
   X access token is then discarded.
3. **Server session** (HttpOnly cookie) binds `{x_user_id, handle}`.
4. **`/domain/sign` (X-gated variant) — the enforcement point:** the service *computes*
   `nameHash := namehash(session.handle + "." + ensDomain)` from the session, never trusting a
   client-supplied name. Quota: **one issued claim per X numeric id** (stable; handles are
   mutable) via the existing Postgres reservation ledger. Then signs the standard `NameClaim` —
   unchanged struct, unchanged key, no X data in the signed artifact.
5. Sponsorship routes (`/paymaster/sponsor`, `/bundler/*`) gate on the same session; the rest of
   the rail is untouched, so mobile is unaffected (gates are selected per client: App Attest vs
   X session).

The signed claim doubles as the L2 fee-sponsorship eligibility witness — see
[10-fpc-eligibility](./10-fpc-eligibility.md) (the FPC additionally requires the user's own
bootstrap-key binding, so the authority's scope never grows).

**Built:** the X OAuth session layer lives in
`packages/backend/account-service/src/services/xauth/` (`router.ts`, `x_api.ts`,
`x_auth_service.ts`), the session gate in `src/gating/xSessionCredential.ts`, the session ledger
in migration `src/db/migrations/004_x_sessions.sql`; the browser client is front-core's
`xSessionClient.ts` (non-extractable session key, nothing persisted). Trust delta: the domainOwner
was already trusted for name allocation (DESIGN.md §2.6 — it cannot substitute a name the user
didn't sign for); it is additionally trusted to have verified the X session. Same operator, same
class.

## 4. Practical notes

- Handles are 1–15 chars `[A-Za-z0-9_]` — valid ENS labels after lowercasing; normalize
  consistently with `composeWireNameHash` (front-core).
- Squatting: first-come-first-served on the Registry; if a random tag already took `alice`, X user
  @alice can't have it. Campaign policy decision if it ever matters.
- account-service is a **singleton** (in-process L1 nonce serialization) — campaign-spike capacity
  needs an eye ([roadmap U-list](./07-implementation-plan.md#3-genuine-unknowns-flagged-resolve-dont-assume)).
- Rate-limit keys: X numeric id for issuance; per-recipient/actor cooldowns as in web-faucet's
  `actor.ts`.
