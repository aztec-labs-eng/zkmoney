---
title: "feat: XMTP Identity Consolidation into ens-gateway"
type: feat
status: active
date: 2026-04-20
origin: docs/brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md
---

# feat: XMTP Identity Consolidation into ens-gateway

## Overview

Fold `packages/backend/xmtp-registry/` into `packages/backend/ens-gateway/` so one service owns the user's canonical identity bundle (`tag`, `l2Address`, `xmtpAddress`, `xmtpInboxId`). Extend the resolver surface with forward-widened responses and a new `xmtpAddress → tag` reverse lookup. Ship a Messages inbox on mobile with Accepted / Requests buckets so inbound DMs from unknown peers actually surface and can be labeled with the sender's tag. Migrate the `xmtp-bot` test counterparty so Success Criterion 1 stays verifiable. Retire the `xmtp-registry` service.

This is a pre-production prototype; the migration is a clean break per R16.

## Problem Frame

Today we have two services answering questions about the same user (see origin: `docs/brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md`). `xmtp-registry` only has a one-way `sha256(tag) → xmtpAddress` resolver and no inbox UI exists on mobile, so a message from a stranger is effectively invisible. Consolidation enables: (a) a single HTTP call resolves everything needed to message or identify a user, (b) inbound discovery labels unknown Obsidion senders with their tag via reverse lookup, and (c) the mobile Messages inbox becomes a real triage surface.

## Requirements Trace

- **R1, R2, R3, R4, R5** — Backend schema, auth, uniqueness, derivation preservation, xmtp-registry retirement → Units 1, 2, 7
- **R6, R7, R8, R9** — Resolver surface (forward + reverse), rate limiting → Unit 2
- **R10, R11, R12, R13, R14, R15** — Mobile inbox UX (placement, buckets, labeling, Accept/Block, payment rendering) → Units 4, 5, 6
- **R16, R17, R18** — Migration, mobile client cleanup, silent failure → Units 3, 4, 7

## Scope Boundaries

- **Real-time XMTP streams** (F1 in phase-3 follow-ups). The 5-second polling in `useXmtpConversation.ts` is reused for the inbox; stream lifecycle is a separate plan.
- **Push notifications** (F3).
- **Android / web platform support** for registration.
- **Full support for outbound messaging to non-Obsidion peers** — Requests from non-registry senders render with a truncated ETH address and can be Accepted, but no onboarding or send-to-raw-address flow is built.
- **PATCH endpoint to update xmtp_address on an existing tag** — the XMTP EOA is deterministic from the Aztec secret, so updates don't arise in practice. Registration idempotency (R2) handles re-registration.

### Deferred to Separate Tasks

- **Security / scope / UX P0/P1 findings** from the document review → `docs/futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md`. Specifically: EOA ownership proof, reverse-lookup authentication, App Attest anti-abuse replacement, plaintext-tag privacy concentration, R13 Block UX recovery affordances, inbox badge unread semantics.
- **Dev installation-revoke utility** (F2) — called out in R16 as a co-shipping recommendation but tracked under its own follow-up.
- **dbEncryptionKey migration from AsyncStorage → Keychain** (F6).

## Context & Research

### Relevant Code and Patterns

- **ens-gateway schema** — `packages/backend/ens-gateway/src/db/migrations/001_create_users_and_name_bindings.sql`. `users` table already holds `spending_public_key`, `viewing_key_node_xpriv`, `refund_base_public_key` as peer columns; `xmtp_address` mirrors that pattern.
- **Schnorr auth** — `packages/backend/ens-gateway/src/utils/schnorrAuth.ts` (`computeRegisterMessage`, `verifyTagSignature`). Preimage format is `"OBSIDION_TAG_AUTH_V1:REGISTER:" + tag + ":" + l2Address + ":" + taggingPublicKey`.
- **Tag registration** — `packages/backend/ens-gateway/src/routes/registerTag.ts`; validation schema at `src/validation/registerTagSchema.ts`.
- **Resolver routes** — `src/routes/resolveL2.ts`, `resolveOwner.ts`, `resolve.ts`, `lookupTag.ts`. None currently apply rate limiting.
- **User store** — `packages/backend/ens-gateway/src/stores/PgUserStore.ts` (implements `IUserStore` interface in `IUserStore.ts`).
- **Rate limiting precedent** — `packages/backend/xmtp-registry/src/routes/resolve.ts` uses `express-rate-limit` at 60 req/min; `packages/backend/xmtp-registry/src/routes/register.ts` at 10 per 15min.
- **Mobile XMTP module** — `packages/mobile/wallet-mobile/src/backend/xmtp/`:
  - `XmtpClientManager.ts` — singleton owning `Client.create` / `Client.build`, exposes `canMessage`, `findOrCreateDm`, `sendText`, `sendTransfer`
  - `XmtpBootstrapService.ts` — idempotent first-registration orchestration, silent-failure posture
  - `XmtpRegistryClient.ts` — to retire
  - `XmtpSigner.ts` — `createXmtpSignerFromSecret`, uses `deriveXmtpSigner` from SDK
- **Mobile hooks** — `packages/mobile/wallet-mobile/src/hooks/useXmtpConversation.ts` (tag-keyed conversation, 5s polling).
- **Native UI trio pattern** — documented in `CLAUDE.md` under "SwiftUI native UI architecture". Each screen has a Module, ExpoView, ContentView, and TS export. Current screens are overlays layered with `StyleSheet.absoluteFill` in `app/(tabs)/index.tsx`.
- **Existing Contact Payment History** — `packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/ContactPaymentHistory/ContactPaymentHistoryContentView.swift`; props at `modules/native-ui/ios/Bridge/NativeContactPaymentHistoryExpoView.swift`.
- **Home screen overlay orchestration** — `packages/mobile/wallet-mobile/app/(tabs)/index.tsx` (already layers `NativeNewPaymentView`, `NativeContactPaymentHistoryView`, etc.).
- **SDK XMTP code** — `packages/sdk/src/xmtp/xmtpCrypto.ts` (`deriveXmtpSigner`, preserved), `renderingPolicy.ts` (preserved), `AztecFundTransferCodec.ts` (preserved).
- **CLI counterparty** — `packages/cli/xmtp-bot/src/registry.ts`, `src/commands/register.ts`, `src/commands/sendText.ts`, `src/commands/sendBadMetadata.ts`.
- **xmtp-registry service to retire** — `packages/backend/xmtp-registry/` (routes, validation, store, migrations, tests).

### Institutional Learnings

- `sponsor_zk_enrollment_silent.md` memory — app-attest enrollment runs in the background; never surface UI for it. This plan preserves that posture for re-registration (R16/R18).

### External References

- Not needed. Codebase has strong local patterns for every layer touched (Schnorr auth, resolver routes, Expo Modules, XMTP SDK integration). Rate-limiting convention established in xmtp-registry itself.

## Key Technical Decisions

- **Storage shape: column on `users`, not a separate `xmtp_bindings` table.** The XMTP address is per-user-single and deterministic from the Aztec secret, which mirrors `spending_public_key` (also a single derived column on `users`). `l2_bindings` is per-rollup-multi and justifies its own table; XMTP doesn't. Add `xmtp_address` (required after migration) and `xmtp_inbox_id` (nullable) columns on `users`.
- **Persist `xmtp_inbox_id`.** One HTTP call returns everything the mobile client needs to warm-start XMTP on a fresh device via `Client.build(identity, …, inboxId)`, avoiding an extra XMTP network round-trip. Cheap column, clear UX win. Resolves Open Question 1 from the origin.
- **Schnorr preimage extended to include `xmtpAddress`.** Per the auto-fix on R3: `computeRegisterMessage` and its SDK counterpart both update atomically. Old clients cannot register against the new server, which is acceptable under the clean-break migration.
- **Uniqueness: unique on `xmtp_address`, idempotent on same-tagging-key same-address.** `PgUserStore.register` gains an upsert path keyed on `(tagging_public_key, xmtp_address)` pair so deterministic re-registration from the same Aztec secret does not trigger a 409.
- **Rate limiting: baseline `60 req/min/IP`** on all resolvers (`/resolve-l2`, `/resolve-owner`, `/resolve-xmtp`) and `10 per 15min/IP` on `/register-tag`. Matches retiring xmtp-registry limits. Add `express-rate-limit` to ens-gateway in this change.
- **Mobile inbox placement: Home-header persistent icon.** A messages icon (with unread badge) in the existing `NativeHomeView` top-right area, opening `NativeMessagesInboxView` as a full-screen overlay via `StyleSheet.absoluteFill` — consistent with how `NativeNewPaymentView` and `NativeContactPaymentHistoryView` are already layered. Avoids touching the hardcoded 280px native tab bar.
- **Contact Payment History accepts a `conversationKind` prop.** `'accepted' | 'request'`; in `'request'` mode the Send / Request footer buttons are hidden and an Accept / Block banner renders at the top of the thread.
- **Non-Obsidion peer labeling.** Add `senderKind: 'tag' | 'address'` to `NativeContactPaymentHistoryViewProps`. When `senderKind === 'address'`, header renders the EIP-55 truncated address, Send / Request buttons are hidden regardless of `conversationKind`.
- **Block via XMTP `consentState` only.** No ens-gateway-side blocklist in this plan. Resolves Open Question 4.
- **Deployment: single coordinated release.** Backend migration + new endpoints + mobile binary ship together. `xmtp-registry` decommissioned immediately after mobile + CLI re-registration succeeds. Pre-production scope makes a grace window unnecessary.
- **CLI migration in scope.** `xmtp-bot` must keep working for Success Criterion 1, so its registration and resolver call sites move to ens-gateway as part of Unit 7.

## Open Questions

### Resolved During Planning

- **Store `xmtp_inbox_id`?** → Yes, nullable column on `users`.
- **Table shape (column vs bindings table)?** → Column on `users`.
- **Block semantics (consentState only vs ens-gateway blocklist)?** → consentState only.
- **Rate-limit floor?** → `60 req/min/IP` resolvers, `10 per 15min/IP` register-tag, applied uniformly.
- **Inbox placement?** → Home-header overlay.
- **Deployment ordering?** → Single coordinated release.

### Deferred to Implementation

- **Exact response-shape migration for tests.** `packages/backend/ens-gateway/test/` asserts against the current `{l2Address, rollupId, taggingPublicKey}` shape. The implementer updates those assertions as part of Unit 2; the specific changes are mechanical.
- **Exact SwiftUI layout of the Accept / Block banner** in Request-state Contact Payment History (Unit 6). Stakes are aesthetic, not load-bearing.
- **XMTP `consentState` API surface on the `@xmtp/react-native-sdk` version in use.** Unit 4 verifies availability at implementation time; if the SDK fork lacks `consentState` sync on iOS, fall back to an in-memory `Set<inboxId>` wrapped in AsyncStorage (marked as a follow-up).

### Deferred to Separate Tasks (tracked outside this plan)

All items in `docs/futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md`. This plan intentionally does not address EOA ownership cross-signing, reverse-lookup auth, App Attest anti-abuse replacement, Block undo/recovery UI, or the premise-level strategic critiques. The user selected rapid iteration; those findings resurface for their own planning cycle.

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

```
Tag registration flow (single coordinated release):

  mobile app                     ens-gateway                      DB
  -----------                    -----------                      --
  bootstrap XMTP client    →  Client.create(signer, env)     →  XMTP net
  (returns inboxId)
  sign Schnorr over:
    tag ‖ l2Address ‖
    taggingPublicKey ‖
    xmtpAddress
  POST /register-tag       →  verify Schnorr (new preimage)  →  users.insert
    { tag, l2Address,          upsert on (tagging_key,            { ...,
      taggingPublicKey,        xmtp_address)                        xmtp_address,
      xmtpAddress,                                                  xmtp_inbox_id }
      xmtpInboxId,
      signature }

Forward resolve (tag-known):

  mobile: GET /resolve-l2/:tag     → { l2Address, rollupId,
                                        taggingPublicKey,
                                        xmtpAddress,
                                        xmtpInboxId }

Reverse resolve (inbound message arrives):

  XMTP stream/poll returns peer's EIP-55 address →
  GET /resolve-xmtp/:xmtpAddress
    200 { tag, l2Address, rollupId, taggingPublicKey, xmtpInboxId }
    404 (unregistered, e.g. non-Obsidion peer)
  mobile renders:
    tag hit   → @tag + optional display name in Requests/Accepted
    404       → truncated EIP-55 address in Requests (no Send/Request)
```

```
Mobile inbox bucketing (client-side via XMTP consentState):

  conversations.list()
    ├─ consentState = Allowed    → Accepted bucket
    ├─ consentState = Unknown    → Requests bucket
    └─ consentState = Denied     → hidden

  user tap Accept   → consentState.allow(conversationId)      → Accepted
  user tap Block    → consentState.deny(conversationId)       → hidden
  outbound-initiated conversation (user tapped contact first) → pre-seeded as Allowed
```

## Implementation Units

- [ ] **Unit 1: ens-gateway schema + store + auth preimage**

**Goal:** Extend the backend identity record to own the XMTP binding, with the Schnorr signature preimage and store methods updated to carry `xmtpAddress` + `xmtpInboxId` end to end.

**Requirements:** R1, R2, R3, R4

**Dependencies:** None.

**Files:**
- Create: `packages/backend/ens-gateway/src/db/migrations/004_add_xmtp_identity.sql`
- Modify: `packages/backend/ens-gateway/src/utils/schnorrAuth.ts` (extend `computeRegisterMessage` preimage to append `:xmtpAddress`)
- Modify: `packages/backend/ens-gateway/src/stores/IUserStore.ts` (register signature + resolver return types)
- Modify: `packages/backend/ens-gateway/src/stores/PgUserStore.ts` (`register`, `resolveTag`, `getByOwner`, plus new `resolveByXmtpAddress`)
- Modify: `packages/sdk/src/...` — SDK-side Schnorr helper that mirrors `computeRegisterMessage` (trace usages; keep preimages byte-identical)
- Test: `packages/backend/ens-gateway/test/schnorrAuth.test.ts`
- Test: `packages/backend/ens-gateway/test/stores/PgUserStore.xmtp.test.ts`

**Approach:**
- Migration 004 adds two columns to `users`: `xmtp_address TEXT` (EIP-55 checksum string, populated going forward but nullable during the single migration window), `xmtp_inbox_id TEXT` (nullable). Unique index: `CREATE UNIQUE INDEX idx_users_xmtp_address ON users (lower(xmtp_address)) WHERE xmtp_address IS NOT NULL;` to sidestep checksum-casing collisions.
- `schnorrAuth.ts::computeRegisterMessage` appends `:xmtpAddress` to the existing preimage. Keep the v1 constant name but bump the domain-separator string if readers of the store must distinguish — pragmatic: keep the same string; the preimage change itself is the breaking break and the clean migration is R16.
- `PgUserStore.register` accepts `xmtpAddress` and `xmtpInboxId`, writes them atomically with the user row, and on conflict-on-unique performs the idempotent-same-tagging-key upsert check (same `tagging_public_key` → update address; different → throw typed `XmtpAddressConflictError`).
- New `PgUserStore.resolveByXmtpAddress(addr)` returns the active tag + l2 bindings + identity bundle, normalizing input to lowercase before lookup.
- `resolveTag` and `getByOwner` widen their return types to include `xmtpAddress` and `xmtpInboxId`.

**Patterns to follow:**
- Migration style at `packages/backend/ens-gateway/src/db/migrations/003_create_stealth_addresses.sql`.
- Auth preimage domain-separator pattern in `schnorrAuth.ts`.
- `PgUserStore`'s existing `register` / `getByOwner` implementations.

**Test scenarios:**
- *Happy path:* `register` succeeds with `xmtpAddress` + `xmtpInboxId`; `resolveTag`, `getByOwner`, `resolveByXmtpAddress` all return the populated fields.
- *Happy path:* same-tagging-key second `register` with same `xmtpAddress` returns idempotent success (no error).
- *Error path:* `register` with an `xmtpAddress` already bound to a *different* tagging key throws `XmtpAddressConflictError`.
- *Edge case:* `resolveByXmtpAddress` with mixed-case input returns the same row as lowercase input.
- *Edge case:* `resolveByXmtpAddress` on an unknown address returns `null`.
- *Integration (Schnorr):* signature generated with the new preimage verifies; signature generated over the old preimage (missing xmtpAddress) fails verification.
- *Integration (store):* migrating a non-XMTP-bound user to an XMTP-bound user via a second register call works without violating uniqueness.

**Verification:**
- Migration applies cleanly on a fresh ens-gateway test DB.
- All new and existing `PgUserStore` tests pass.
- Schnorr preimage byte-exact between backend helper and its SDK counterpart (asserted via unit test).

- [ ] **Unit 2: ens-gateway resolver surface + rate limiting**

**Goal:** Widen `/resolve-l2` and `/resolve-owner` to return XMTP identifiers, add the new `/resolve-xmtp/:xmtpAddress` endpoint, and apply uniform rate limiting. Extend `/register-tag` to accept (and require) `xmtpAddress` + `xmtpInboxId`.

**Requirements:** R3, R6, R7, R8, R9

**Dependencies:** Unit 1.

**Files:**
- Create: `packages/backend/ens-gateway/src/routes/resolveXmtp.ts`
- Create: `packages/backend/ens-gateway/src/validation/resolveXmtpSchema.ts`
- Create: `packages/backend/ens-gateway/src/middleware/rateLimiting.ts` (thin wrapper over `express-rate-limit`)
- Modify: `packages/backend/ens-gateway/src/routes/resolveL2.ts` (return xmtpAddress, xmtpInboxId)
- Modify: `packages/backend/ens-gateway/src/routes/resolveOwner.ts` (return xmtpAddress, xmtpInboxId)
- Modify: `packages/backend/ens-gateway/src/routes/registerTag.ts` (accept xmtpAddress / xmtpInboxId, validate, pass to store)
- Modify: `packages/backend/ens-gateway/src/validation/registerTagSchema.ts` (new required fields)
- Modify: `packages/backend/ens-gateway/app.ts` (wire new router + rate-limit middleware)
- Modify: `packages/backend/ens-gateway/package.json` (add `express-rate-limit` dep)
- Test: `packages/backend/ens-gateway/test/routes/resolveXmtp.test.ts`
- Test: `packages/backend/ens-gateway/test/routes/registerTag.xmtp.test.ts`
- Modify: existing route tests for `resolveL2.ts` / `resolveOwner.ts` (accept widened response shape; see R6/R7 auto-fix note)

**Approach:**
- New route `GET /resolve-xmtp/:xmtpAddress`: validates `:xmtpAddress` against `ETH_ADDRESS_REGEX` in `validation/shared.ts`; 400 on malformed, 404 on unknown, 200 with `{ tag, l2Address, rollupId, taggingPublicKey, xmtpInboxId }` on hit. Server lowercases before lookup; response renders address in EIP-55.
- `registerTag.ts` accepts `xmtpAddress` (required) and `xmtpInboxId` (optional) in the body; passes them to the upsert path in `PgUserStore.register`; returns a typed 409 on cross-key conflict.
- `rateLimiting.ts` exports `resolverLimiter` (60/min/IP) and `registerLimiter` (10/15min/IP); each route wires its own. Disabled entirely when `IS_TEST_MODE` is true (matches the existing App Attest bypass pattern — explicit note for planning review: yes, this inherits the same `IS_TEST_MODE` hole flagged in futurework, intentionally not in scope here).

**Patterns to follow:**
- `packages/backend/xmtp-registry/src/routes/resolve.ts` for the rate-limiter wiring style.
- Existing `createRegisterTagRouter` / `createResolveL2Router` constructor pattern.
- `packages/backend/ens-gateway/src/validation/shared.ts` for regex-based param validation.

**Test scenarios:**
- *Happy path:* `GET /resolve-xmtp/:addr` returns full bundle for a registered user; case-insensitive input produces the same result.
- *Error path:* `GET /resolve-xmtp/:addr` with malformed address → 400; unknown address → 404.
- *Happy path:* `POST /register-tag` with xmtpAddress + xmtpInboxId writes them; `GET /resolve-l2/:tag` returns the new fields.
- *Error path:* `POST /register-tag` with conflicting xmtpAddress from a different tagging key → 409 with typed `XMTP_ADDRESS_OWNED_ELSEWHERE` error code.
- *Happy path:* `POST /register-tag` with missing `xmtpAddress` → 400.
- *Integration:* rate limiter returns 429 after exceeding the configured threshold within a window.
- *Integration:* `resolveL2` and `resolveOwner` return null `xmtpAddress` for a user row predating the migration (verifies auto-fix R6/R7 guarantee).

**Verification:**
- All three resolvers + register-tag pass route tests.
- `app.ts` wires the new router and rate-limit middleware.

- [ ] **Unit 3: Mobile registration client refactor (`XmtpBootstrapService`)**

**Goal:** Retire xmtp-registry-specific mobile code surfaces and refactor `XmtpBootstrapService` to call the extended ens-gateway register endpoint. Preserve idempotency + silent-failure posture per R17 auto-fix.

**Requirements:** R3, R16, R17, R18

**Dependencies:** Unit 2.

**Files:**
- Modify: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpBootstrapService.ts` (call ens-gateway registerTag with `xmtpAddress` + `xmtpInboxId`; drop App Attest key-gen for xmtp-registry path)
- Modify: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts` (expose `inboxId` post-`Client.create`; extend state type to include `xmtpInboxId`; wipe `STORAGE_KEY_INBOX_ID` + `STORAGE_KEY_DB_ENCRYPTION_KEY` on migration cold-start)
- Modify: `packages/mobile/wallet-mobile/src/backend/TagAttestService.ts` or equivalent — update tag registration to include `xmtpAddress` in Schnorr preimage and body (trace callers; this is the mobile Schnorr signer path)
- Delete: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpRegistryClient.ts`
- Delete: any `computeTagHash` / `deriveRegistrationChallenge` helpers that only exist to feed xmtp-registry
- Modify: `packages/mobile/wallet-mobile/src/config.ts` (drop `XMTP_REGISTRY_URL`)
- Modify: `packages/mobile/wallet-mobile/app/(tabs)/index.tsx` (`handleCreateAccount` / `handleClaimTag` sequencing — bootstrap XMTP first, then register tag with the xmtpAddress + xmtpInboxId returned)
- Test: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpBootstrapService.test.ts` (updated)

**Approach:**
- `XmtpBootstrapService.bootstrapForAccount` now: (1) derives the XMTP signer from the Aztec secret, (2) calls `XmtpClientManager.bootstrap` to get a ready client, (3) reads `xmtpAddress` from the signer bundle and `inboxId` from the client, (4) calls the ens-gateway register-tag endpoint with the full bundle + Schnorr signature over the extended preimage, (5) persists a local "registered with xmtp" flag for idempotency. Never throws; logs on failure per R18.
- `app/(tabs)/index.tsx` onboarding flow: swap the order so XMTP bootstrap completes (and returns the address) before tag registration fires. This addresses the R3×R16 ordering finding without waiting for a future refactor — the plan still ships but onboarding now hard-depends on XMTP reachability. Flag this in the PR description.
- Delete all xmtp-registry client code in one pass.
- Migration path for existing installs: on first launch, `XmtpClientManager` detects `STORAGE_KEY_INBOX_ID` present + server `xmtpAddress` null (via `/resolve-l2/:tag` returning `xmtpAddress: null`) and triggers re-registration per R16.

**Patterns to follow:**
- Existing `XmtpBootstrapService` orchestration and `STORAGE_KEY_REGISTERED_TAG` idempotency.
- `packages/mobile/wallet-mobile/src/backend/TagAttestService.ts` for ens-gateway registration pattern.

**Test scenarios:**
- *Happy path:* first-launch fresh install: bootstraps XMTP, registers tag with xmtpAddress + xmtpInboxId, flags registered.
- *Happy path:* second-launch same install: idempotent guard short-circuits, no network call.
- *Edge case (R16 migration):* install with pre-migration storage (no `xmtpAddress` in server record) triggers re-register on first launch after update.
- *Error path:* registration HTTP failure logs and leaves the flag unset; next launch retries. Bootstrap never throws.
- *Integration:* Schnorr signature produced in mobile matches the preimage expected by ens-gateway (validated end-to-end against Unit 1's backend helper).

**Verification:**
- New Metro bundle contains no imports of `XmtpRegistryClient` or `computeTagHash`.
- XmtpBootstrapService tests cover first-launch, second-launch, migration, and failure paths.

- [ ] **Unit 4: Mobile hooks — `useXmtpInbox`, `useXmtpPeerLabel`, conversation extension**

**Goal:** Hooks that support the inbox surface: list all XMTP conversations split into Accepted/Requests via `consentState`, resolve peer labels in bulk via reverse-lookup with a local cache, and let `useXmtpConversation` accept an xmtp-address-only peer for non-Obsidion senders.

**Requirements:** R11, R12, R13, R14, R15

**Dependencies:** Unit 2.

**Files:**
- Create: `packages/mobile/wallet-mobile/src/hooks/useXmtpInbox.ts`
- Create: `packages/mobile/wallet-mobile/src/hooks/useXmtpPeerLabel.ts`
- Create: `packages/mobile/wallet-mobile/src/backend/xmtp/EnsGatewayXmtpClient.ts` (thin typed client for `/resolve-xmtp`, `/resolve-l2`, `/resolve-owner`)
- Modify: `packages/mobile/wallet-mobile/src/hooks/useXmtpConversation.ts` (accept `peerXmtpAddress` alongside `peerAztecTag`; when tag is absent, use address directly and skip forward resolve)
- Modify: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts` (add `getConversations()` + `updateConsent()` wrappers over XMTP SDK)
- Test: `packages/mobile/wallet-mobile/src/hooks/useXmtpInbox.test.ts`
- Test: `packages/mobile/wallet-mobile/src/hooks/useXmtpPeerLabel.test.ts`

**Approach:**
- `useXmtpInbox` lists conversations on a 5-second poll (reuses the existing polling posture per non-goals), filters out `Denied`, splits `Allowed` vs `Unknown` into two arrays. Returns `{ accepted, requests, state, accept(conversationId), block(conversationId), refresh() }`.
- `useXmtpPeerLabel(xmtpAddress)` resolves via `GET /resolve-xmtp/:addr`, caches results in an in-memory `Map<string, PeerLabel>` with a 10-minute TTL (mitigates the QPS concern raised in review findings without shipping the full client-cache design). 404 → `{ kind: 'address', display: truncate(addr) }`.
- `useXmtpConversation` argument type becomes `{ peerAztecTag?: string; peerXmtpAddress?: string }`. If a tag is provided, forward-resolve as today; if only an address is provided, `findOrCreateDm(address)` directly.
- `XmtpClientManager.updateConsent` wraps the XMTP SDK `conversation.updateConsentState()` call; if the SDK fork lacks this on iOS, log and degrade to an AsyncStorage-backed `Set<xmtpAddress>` block list (deferred task noted in Open Questions).

**Patterns to follow:**
- `useXmtpConversation.ts` — polling structure, state machine.
- SDK `ContactService` / other resolver-client patterns for the `EnsGatewayXmtpClient` shape.

**Test scenarios:**
- *Happy path:* `useXmtpInbox` with 2 Allowed + 1 Unknown conversations returns 2 in Accepted, 1 in Requests.
- *Happy path:* tapping Accept moves a conversation from Requests to Accepted on next refresh.
- *Happy path:* `useXmtpPeerLabel` cache returns the first response on repeat calls within TTL; second HTTP call is not issued.
- *Edge case:* `useXmtpPeerLabel` 404 returns `{ kind: 'address' }` with EIP-55 truncation.
- *Error path:* `useXmtpPeerLabel` network failure returns `{ kind: 'address' }` (degrade silently; no render block).
- *Integration:* `useXmtpConversation({ peerXmtpAddress })` opens a DM via `findOrCreateDm` without ens-gateway forward-resolve.

**Verification:**
- All hook tests pass.
- `useXmtpInbox` polling interval matches the conversation hook (5s).

- [ ] **Unit 5: Native Messages Inbox screen**

**Goal:** New SwiftUI screen with two sections (Accepted, Requests), per-row Accept / Block actions on Requests, tap-through to Contact Payment History.

**Requirements:** R10, R11, R12, R13

**Dependencies:** Unit 4.

**Files:**
- Create: `packages/mobile/wallet-mobile/modules/native-ui/ios/Bridge/NativeMessagesInboxModule.swift`
- Create: `packages/mobile/wallet-mobile/modules/native-ui/ios/Bridge/NativeMessagesInboxExpoView.swift`
- Create: `packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/MessagesInbox/MessagesInboxContentView.swift`
- Create: `packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/MessagesInbox/ConversationRowView.swift`
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/index.ts` (export `NativeMessagesInboxView`)
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/expo-module.config.json` (register module)

**Approach:**
- Props: `{ accepted: ConversationSummary[], requests: ConversationSummary[], onAccept(id), onBlock(id), onConversationTap(peer), onClose() }`. `ConversationSummary` carries `{ conversationId, peerXmtpAddress, label: { kind: 'tag'|'address', display, subtitle? }, lastMessagePreview, lastMessageTimestamp, unread: boolean }`.
- Layout: top nav with close button + title; segmented control (Accepted / Requests) at top; `List` of `ConversationRowView` per bucket. Empty state per bucket.
- `ConversationRowView`: avatar placeholder, label display, preview text (1-line), timestamp, unread dot. On Requests rows, swipe-to-reveal Accept / Block (iOS native `.swipeActions`) plus a long-press menu fallback.
- Render behavior follows the brand gradient used in `ContactPaymentHistoryContentView` for consistency.
- Native module follows the Module+ExpoView+ContentView trio pattern documented in CLAUDE.md.

**Patterns to follow:**
- `packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/ContactPaymentHistory/ContactPaymentHistoryContentView.swift` (header layout, gradient, composer styling).
- Existing Bridge files under `modules/native-ui/ios/Bridge/` for the Expo module registration shape.

**Test scenarios:**
- *Test expectation: none — pure native UI, verified visually.* Behavior tests live in Unit 4 (hooks) and Unit 8 (CLI end-to-end smoke).

**Verification:**
- `pnpm start --reset-cache` then `pnpm ios --device` — inbox screen opens with mocked data showing both buckets and rows render.

- [ ] **Unit 6: Home-screen entry point + Contact Payment History extension**

**Goal:** Wire the Messages inbox into the Home screen as a header icon with an unread badge, and extend Contact Payment History to render Request state correctly (hidden composer/footer, Accept/Block banner) and non-Obsidion peer labeling.

**Requirements:** R10, R12, R13, R14, R15

**Dependencies:** Units 4, 5.

**Files:**
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/ios/Bridge/NativeHomeViewProps` (add `onMessagesTap`, `unreadCount` — file path to confirm in repo)
- Modify: the SwiftUI Home content view (header area — add messages icon + badge)
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/ios/Bridge/NativeContactPaymentHistoryExpoView.swift` (add `conversationKind` + `senderKind` props, `onAccept`, `onBlock` events)
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/ios/Screens/ContactPaymentHistory/ContactPaymentHistoryContentView.swift` (conditionally render composer / Send-Request footer; render Accept/Block banner in Request state; handle `senderKind === 'address'` header fallback)
- Modify: `packages/mobile/wallet-mobile/modules/native-ui/index.ts` (export new props + events)
- Modify: `packages/mobile/wallet-mobile/app/(tabs)/index.tsx` — wire `NativeMessagesInboxView` as an `absoluteFill` overlay; wire header tap to open it; wire unread count from `useXmtpInbox`

**Approach:**
- Home header gets a small message-bubble icon (SF Symbol `message.fill`) top-right with a red numeric badge when `unreadCount > 0`. Tapping triggers `onMessagesTap`.
- Overlay orchestration in `app/(tabs)/index.tsx` mirrors `NativeContactPaymentHistoryView` / `NativeNewPaymentView`: visible/pointerEvents toggled via React state, dismissed via `onClose`.
- `ContactPaymentHistoryContentView` reads new `conversationKind` prop; in `'request'` mode the composer view and `bottomButtonsView` are replaced with a top-banner `AcceptBlockBannerView` (Accept primary, Block secondary/destructive).
- `senderKind === 'address'`: header shows `formattedAddress(contactName)` with no secondary tag; Send / Request buttons hidden regardless of `conversationKind`.
- Tapping Accept on a Request opens the conversation in `'accepted'` mode and calls `useXmtpInbox().accept()` which updates XMTP consentState.
- Tapping a Request row from the inbox opens Contact Payment History in `'request'` mode.

**Patterns to follow:**
- Existing overlay wiring in `app/(tabs)/index.tsx` for `NativeNewPaymentView` and `NativeContactPaymentHistoryView`.
- SF Symbol usage in existing SwiftUI screens.

**Test scenarios:**
- *Test expectation: none — UI wiring; behavior verified in Unit 4 hooks + end-to-end smoke in Unit 8.*
- *Manual:* simulator smoke: open inbox, accept a mocked request, land in Contact Payment History in accepted mode, send a text reply.

**Verification:**
- Home header badge updates on new mock request; tap opens inbox; Accept flow transitions conversation.

- [ ] **Unit 7: CLI counterparty migration**

**Goal:** Migrate `packages/cli/xmtp-bot/` off xmtp-registry to ens-gateway so Success Criterion 1 is verifiable end-to-end after this change ships.

**Requirements:** R5 (clean decommission)

**Dependencies:** Units 1, 2.

**Files:**
- Modify: `packages/cli/xmtp-bot/src/registry.ts` — rename or repurpose; point registration + resolution at ens-gateway; use real Schnorr signing over the new preimage. File may be renamed to `ensGatewayClient.ts`.
- Modify: `packages/cli/xmtp-bot/src/commands/register.ts` — now calls ens-gateway register-tag; generates a tagging keypair if not present; derives the XMTP signer from a configured Aztec secret (matching mobile's derivation).
- Modify: `packages/cli/xmtp-bot/src/commands/sendText.ts` — resolve recipient tag via `GET /resolve-l2/:tag` to get xmtpAddress.
- Modify: `packages/cli/xmtp-bot/src/commands/sendPayment.ts` — same resolver change.
- Modify: `packages/cli/xmtp-bot/src/commands/sendBadMetadata.ts` — same resolver change.
- Modify: `packages/cli/xmtp-bot/package.json` — drop xmtp-registry dep if present; add ens-gateway client deps / SDK deps for Schnorr.
- Modify: configuration docs/tests for the CLI.

**Approach:**
- CLI gets a deterministic-from-config Aztec secret (or a CLI-supplied bypass for IS_TEST_MODE). The Schnorr tagging keypair is derived identically to mobile (trace mobile's derivation path and reuse the helper from `packages/sdk/`).
- Registration now signs the extended preimage including xmtpAddress. Server-side `IS_TEST_MODE` stays respected for CI usage.
- Update `2026-04-20-004-feat-xmtp-test-counterparty-cli-plan.md` references to `xmtp-registry` with pointers to the new ens-gateway endpoints (documentation-only pass).

**Patterns to follow:**
- `packages/mobile/wallet-mobile/src/backend/TagAttestService.ts` for the Schnorr-over-register-message pattern.
- Existing CLI command shape in `packages/cli/xmtp-bot/src/commands/*.ts`.

**Test scenarios:**
- *Integration:* `pnpm --filter @obsidion/xmtp-bot register` against a local ens-gateway writes a users row with xmtpAddress + xmtpInboxId.
- *Integration:* `pnpm --filter @obsidion/xmtp-bot send-text --to @alice "hi"` resolves @alice's xmtpAddress via ens-gateway and delivers the DM.
- *Error path:* registration with an xmtpAddress already owned by a different tagging key surfaces the server's typed 409.

**Verification:**
- `pnpm --filter @obsidion/xmtp-bot build` and `pnpm --filter @obsidion/xmtp-bot test` both pass.
- End-to-end smoke: CLI bot can message a mobile Obsidion user, message appears in Mobile Requests, user Accepts, bidirectional text chat works.

- [ ] **Unit 8: Decommission xmtp-registry**

**Goal:** Remove the retired service from the deployment set and repo.

**Requirements:** R5

**Dependencies:** Units 1–7 (all consumers migrated).

**Files:**
- Delete: `packages/backend/xmtp-registry/` (entire package)
- Modify: any root-level `pnpm-workspace.yaml` entries, Docker compose files, CI workflows, or documentation referencing xmtp-registry
- Modify: `README.md` entries under `packages/backend/` if present
- Modify: `CLAUDE.md` backend section (remove the xmtp-registry bullet)

**Approach:**
- Confirm via grep that no runtime code paths import from `@obsidion/xmtp-registry` or call its URL.
- Delete the package and all references in one commit.
- Update the top-level README / CLAUDE.md to remove the service listing.
- Keep the directory in git history — no archive branch needed (repo history preserves it).

**Patterns to follow:**
- Similar package removal precedents in repo history (e.g., the recent sender-discovery `transfers.ts` removal).

**Test scenarios:**
- *Test expectation: none — pure removal. CI integrity is the verification.*
- *Integration:* CI on the resulting branch passes (lints, builds, tests, no broken imports).

**Verification:**
- `grep -r "xmtp-registry"` in the repo returns only references from historical docs / brainstorms (intentional) and zero active code hits.
- CI green on the removal commit.

## System-Wide Impact

- **Interaction graph:** `XmtpBootstrapService` now depends on both `XmtpClientManager` and ens-gateway client (previously: xmtp-registry client). Onboarding in `app/(tabs)/index.tsx` now sequences XMTP bootstrap before tag registration — a material ordering flip worth calling out in the PR description.
- **Error propagation:** `POST /register-tag` can now 409 on xmtpAddress conflict; mobile callers must handle the typed `XMTP_ADDRESS_OWNED_ELSEWHERE` error. R18's silent-failure posture catches it for onboarding; CLI surfaces it directly.
- **State lifecycle risks:** AsyncStorage wipe in Unit 3 leaves a transient window (post-wipe, pre-successful-register) where the mobile has a valid XMTP client but no persisted `xmtp_inbox_id` locally. Warm-start on next launch falls back to cold-start if the key is missing; idempotent `Client.create` on the same derived signer returns the same inbox.
- **API surface parity:** Forward resolvers (`/resolve-l2`, `/resolve-owner`) and reverse resolver (`/resolve-xmtp`) must agree on the identity record. Tests in Unit 2 verify cross-endpoint consistency.
- **Integration coverage:** Units 4+5+6 exercise the inbox path; Units 3+7 exercise registration; Unit 7's end-to-end smoke (CLI → mobile) is the full-stack gate.
- **Unchanged invariants:** `AztecFundTransferCodec`, `renderingPolicy.ts`, `verifier.ts`, and the `useXmtpConversation` payment-verification path are untouched. The XMTP EOA derivation in `xmtpCrypto.ts` is preserved byte-for-byte.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Schnorr preimage change is a breaking break across backend + mobile + CLI. | Single coordinated release per deployment decision; Units 1, 3, 7 ship together. SDK-side helper update in Unit 1 gates the other two. |
| XMTP `consentState` API may not be available on the iOS fork in use. | Verify at implementation time in Unit 4; fallback is AsyncStorage-backed Set, flagged as a follow-up if triggered. |
| Onboarding now hard-depends on XMTP network reachability for tag registration (ordering flip in Unit 3). | Accepted risk per the plan's decision to proceed with `xmtpAddress` as a required field. R18's silent-failure posture applies only to re-registration, not first-time onboarding — documented in the PR. |
| Clean-break re-registration consumes one XMTP installation slot per existing user. | Co-ship F2 (dev installation-revoke utility) for developer accounts — called out in R16 auto-fix; not in this plan's scope. |
| Open P0/P1 findings from document review remain unaddressed (EOA proof, reverse auth, App Attest replacement). | Explicitly deferred to `docs/futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md`. These are known limitations of this iteration, not oversights. |

## Documentation / Operational Notes

- Update `CLAUDE.md` backend section to remove `xmtp-registry` from the service list.
- Update `packages/backend/ens-gateway/README.md` (if present) to describe the new resolver surface and rate-limit policy.
- PR description must call out: (a) ordering flip in onboarding (XMTP before tag), (b) single coordinated release, (c) known deferred security findings in futurework doc.

## Sources & References

- **Origin document:** [docs/brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md](../brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md)
- **Deferred review findings:** [docs/futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md](../futurework/2026-04-20-xmtp-identity-consolidation-review-findings.md)
- **Parent follow-up tracker:** [docs/plans/2026-04-20-003-feat-xmtp-phase-3-followups.md](./2026-04-20-003-feat-xmtp-phase-3-followups.md) (item F9, promoted to actionable)
- **Related CLI counterparty plan:** [docs/plans/2026-04-20-004-feat-xmtp-test-counterparty-cli-plan.md](./2026-04-20-004-feat-xmtp-test-counterparty-cli-plan.md)
- **Prior XMTP messaging plan** (context for current state): [docs/plans/2026-04-20-002-feat-xmtp-messaging-plan.md](./2026-04-20-002-feat-xmtp-messaging-plan.md)
- Key code references: `packages/backend/ens-gateway/src/{db/migrations,routes,stores,utils}/`, `packages/backend/xmtp-registry/` (to delete), `packages/mobile/wallet-mobile/src/backend/xmtp/`, `packages/mobile/wallet-mobile/modules/native-ui/`, `packages/sdk/src/xmtp/xmtpCrypto.ts`, `packages/cli/xmtp-bot/`.
