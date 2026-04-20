---
date: 2026-04-20
topic: xmtp-identity-consolidation
---

# XMTP Identity Consolidation and Inbound Discovery

## Problem Frame

Obsidion now has two independent identity registries bolted onto the same user:

- `packages/backend/ens-gateway/` — tag ↔ L2 address, authenticated by a Schnorr signature over the user's tagging key. Single source of truth for tag ownership.
- `packages/backend/xmtp-registry/` — tag ↔ XMTP identity, authenticated by an independent App Attest + Ed25519 device-key stack.

The split is an accident of build order (shipped separately in Phases 1 and 2 of the XMTP rollout), not a real separation of concerns. It also leaves a product gap: xmtp-registry's resolver is one-way (`sha256(tag) → xmtpAddress`) with no reverse lookup. When an inbound XMTP message arrives on-device we get back only the sender's `inboxId` + raw ETH address, with no way to label them as `@alice`. Combined with the fact that the inbound inbox UI was never built, a message from anyone you haven't explicitly started a DM with is effectively invisible today.

The fix is architectural: the tag is the canonical identity; the L2 address and the XMTP EOA are both projections of the same Aztec secret. They should live on the same record, guarded by the same proof (Schnorr over the tagging key), with forward and reverse resolution surfaced in one place. Consolidating also unlocks the missing inbound UX — once reverse lookup exists, the mobile app can show pending messages from unknown Obsidion users labeled by tag.

This is pre-production. Clean break on data is acceptable.

Follow-up item [`F9` in `docs/plans/2026-04-20-003-feat-xmtp-phase-3-followups.md`](../plans/2026-04-20-003-feat-xmtp-phase-3-followups.md) is promoted to actionable by this brainstorm, with scope extended to cover inbound discovery UX.

**Terminology.** `xmtpAddress` (camelCase in prose / API) and `xmtp_address` (snake_case in schema) both refer to the same secp256k1 Ethereum-format EOA derived from the Aztec secret via `sha256("OBSIDION_XMTP_SIGNING:" ‖ secret) mod n` (`packages/sdk/src/xmtp/xmtpCrypto.ts`). The phrase "XMTP EOA" is used interchangeably.

## Goals

- Collapse `xmtp-registry` into `ens-gateway` so a single row owns the user's full identity bundle (`tag`, `l2Address`, `xmtpAddress`, optional `xmtpInboxId`).
- Surface reverse lookup (`xmtpAddress → tag`) so inbound DMs from other Obsidion users can be labeled with the sender's tag.
- Ship a Message Requests UX on mobile so users can actually see and triage inbound DMs from counterparties they haven't previously interacted with.
- Drop the redundant App Attest + Ed25519 authentication stack used by xmtp-registry: tagging-key Schnorr is already strictly stronger and covers the XMTP binding for free.
- Retire `packages/backend/xmtp-registry/` as a running service.

## Non-Goals

- Real-time XMTP stream lifecycle (no-op `startStreams`/`stopStreams` → real `streamAllMessages`). Tracked separately as F1 in the Phase 3 follow-ups; this brainstorm's UX tolerates the current 5s polling.
- Backfilling existing xmtp-registry registrations. Clean break: users re-register on next launch.
- Push notifications for inbound messages (remains MVP non-goal per F3).
- Messaging between Obsidion and arbitrary non-Obsidion XMTP users with full tag labeling. The Message Requests tray will tolerate unknown-to-registry senders by showing a truncated ETH address, but no onboarding flow for non-Obsidion peers is in scope.
- Android or web support for the new `ens-gateway` registration — continues to be iOS-first, but the new auth scheme (Schnorr only) no longer blocks future platforms.
- Any change to tag registration semantics for users who don't want XMTP. XMTP binding is optional at the schema level, even if the current mobile app always sets it.

## Requirements

### Identity Consolidation — Backend

- **R1.** `ens-gateway` stores the XMTP binding on the same user row that already holds L2 bindings. At minimum: `xmtp_address` (EIP-55 checksummed secp256k1 Ethereum-format address). A nullable `xmtp_inbox_id` column is permitted if planning concludes client round-trip savings justify it; otherwise clients resolve inbox id from XMTP directly at message time.
- **R2.** `xmtp_address` is unique across active users (enforced at the DB level). A re-registration from the same `taggingPublicKey` that supplies the same `xmtpAddress` is treated as an idempotent update (no conflict). A conflict is only surfaced when the `xmtpAddress` is already claimed by a *different* tagging key, and returns a typed error analogous to the existing tag-uniqueness error. (Authenticated proof of XMTP EOA ownership on conflict resolution is a live Open Question — see Open Questions.)
- **R3.** Registering or updating the XMTP binding is authenticated by a Schnorr signature over a message that includes `(tag, l2Address, taggingPublicKey, xmtpAddress)`. No App Attest, no Ed25519 device keys on the XMTP-binding surface specifically. The existing `POST /register-tag` endpoint is extended to accept `xmtpAddress` as a required field; `PATCH`/update paths for changing `xmtpAddress` without re-registering the tag are in scope if planning deems them ergonomic. **Coordinated change:** `computeRegisterMessage` in `packages/backend/ens-gateway/src/utils/schnorrAuth.ts` and its SDK-side counterpart must both be updated to include `xmtpAddress` in the signed preimage and deployed atomically — old clients will produce signatures that fail verification under the new scheme. This is acceptable given the clean-break migration in R16.
- **R4.** The XMTP EOA's derivation from the Aztec secret (`sha256("OBSIDION_XMTP_SIGNING:" ‖ secret)` per `packages/sdk/src/xmtp/xmtpCrypto.ts`) is unchanged.
- **R5.** `packages/backend/xmtp-registry/` is removed from the deployment set at the end of this work. Its source tree may be kept for one release as reference and deleted in a follow-up.

### Resolver Surface

- **R6.** Tag-forward: `GET /resolve-l2/:tag` returns the existing `{ l2Address, rollupId, taggingPublicKey }` plus `xmtpAddress` (and `xmtpInboxId` if we store it). Adding fields to the existing response is backward compatible at the HTTP-contract level; existing ens-gateway tests that assert exact response shape must be updated to tolerate the widened body. `xmtpAddress` / `xmtpInboxId` are `null` for users registered before the migration.
- **R7.** Owner-forward: `GET /resolve-owner/:l2Address` returns its existing `{ tag }` plus the XMTP identifiers. Same response-shape widening and test-update requirement as R6.
- **R8.** XMTP reverse: new endpoint `GET /resolve-xmtp/:xmtpAddress` → `{ tag, l2Address, rollupId, taggingPublicKey }`, returning 404 when the address is not bound. Exact path naming left to planning; the requirement is that the mobile client can cheaply turn an XMTP ETH address into a tag.
- **R9.** Rate limiting on `/resolve-xmtp/:xmtpAddress` is at least as strict as the existing resolver endpoints — inbound discovery is a high-traffic read path.

### Mobile — Inbox UX

- **R10.** The mobile app surfaces a "Messages" inbox UI that lists the user's XMTP conversations. Exact placement (new tab, nested under an existing tab, or modal) is a planning decision; the requirement is that it's reachable in ≤ 1 tap from the app's landing screen.
- **R11.** Conversations are split into two buckets:
  - **Accepted** — peers the user has ever initiated contact with *or* has explicitly accepted a request from.
  - **Requests** — peers the user has never messaged, from whom the first message has arrived.
- **R12.** For each conversation (both buckets), the sender/peer is labeled as:
  - `@tag` + optional display name when `GET /resolve-xmtp/:xmtpAddress` returns a hit.
  - Truncated ETH address (`0xAbC…def3`) when the peer is not in the registry (non-Obsidion XMTP user).
- **R13.** In the Requests bucket, each conversation exposes **Accept** and **Block** actions. Accepting moves the conversation to Accepted and opens the full Contact Payment History view; Blocking hides the conversation and prevents future messages from that peer from appearing. XMTP's native consent primitives (`consentState`) are the persistence layer for Accept / Block state.
- **R14.** Already-initiated outbound conversations (user tapped a contact and messaged them first) are auto-Accepted — no friction for sends that originate from the existing flow.
- **R15.** Verified `AztecFundTransferContent` payments continue to render as payment bubbles per the existing `renderingPolicy.ts`. A payment received in a not-yet-accepted conversation places the conversation in Requests with the payment bubble pre-rendered (verification still gates visibility per R10/R11 of the original XMTP brainstorm).

### Mobile — Registration and Migration

- **R16.** On next launch after this change ships, the mobile app re-registers the tag via the updated `POST /register-tag`, now including `xmtpAddress`. Local XMTP state is wiped — specifically the AsyncStorage keys `STORAGE_KEY_INBOX_ID` and `STORAGE_KEY_DB_ENCRYPTION_KEY` in `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts`, plus the on-disk XMTP SQLite DB — and `Client.create` runs again so inbox/installation state is clean. Note: this consumes one of the 10 allowed installations per XMTP inbox, so the dev installation-revoke utility (F2 in phase-3 follow-ups) should ship alongside this migration for developer accounts. Users see no prompts — registration is background work gated on having the Aztec secret available.
- **R17.** The mobile client retires xmtp-registry-specific code surfaces: `XmtpRegistryClient`, `computeTagHash`, `deriveRegistrationChallenge`, and the App Attest key-generation block currently inside `XmtpBootstrapService`. `XmtpBootstrapService` itself is **refactored, not retired** — its idempotency guard (`STORAGE_KEY_REGISTERED_TAG`), silent-failure contract, and testability seam (`clientManager` override) are preserved. The service's single write call is changed from `XmtpRegistryClient.register(...)` to the extended `ens-gateway` registration call with `xmtpAddress`.
- **R18.** No user-facing "please re-register" copy is shown. If the clean-break re-registration fails (network, signature mismatch), the app degrades to the current behavior (outbound-only via known contacts) and logs an error; messaging recovers automatically on next successful launch.

## Success Criteria

- An Obsidion user A who has never messaged Obsidion user B sends B a DM. B opens the app, sees a new entry in the Messages → Requests tab labeled `@alice`, can tap Accept, and from that point exchanges text messages normally.
- A single HTTP call to `ens-gateway` from the mobile app is sufficient to (a) resolve a tag to everything needed to message its owner (L2 address + XMTP address), or (b) resolve an XMTP ETH address to its tag. No service uses `xmtp-registry`.
- `xmtp-registry` is no longer a running deployment artifact (removed from `packages/backend/` deploy config, Docker compose, CI) by the end of the work.
- Tag-registration signing surface is one signature: Schnorr over the tagging key. No App Attest assertion is used anywhere in the XMTP registration path.
- Received payment from an unknown Obsidion sender labels the resulting Request correctly with `@sender-tag` before the user accepts, using the reverse resolver.

## Open Questions for Planning

- **Storage of `xmtp_inbox_id`.** Do we persist it or let clients resolve lazily? Persisting saves a round-trip but requires a two-phase registration (register row → `Client.create` returns inboxId → PATCH row). Lazy resolution keeps the registration single-phase and matches XMTP's native model. Either is acceptable; planning should pick based on observed latency.
- **Update path ergonomics.** Is XMTP-address update supported as a patch on an existing tag (e.g., if a user re-derives their XMTP signer)? Probably yes for completeness, but the derivation is deterministic from the Aztec secret, so in practice this endpoint is rarely hit. Planning decides whether to ship it now or defer.
- **`ens-gateway` db migration ordering.** Migration 004 adds `xmtp_address` + unique index + reverse-lookup index to `users` (or a dedicated `xmtp_bindings` table if planning prefers symmetry with `l2_bindings`). Planning picks table layout.
- **Block semantics.** When a user taps Block, do we (a) only rely on XMTP `consentState`, or (b) also record an `ens-gateway`-side blocklist? (a) is simpler and privacy-preserving; (b) enables server-side message-request rate limiting but bloats the registry's scope. Default recommendation: (a) only.
- **Request list ordering / expiry.** Does the Requests tab auto-decay entries older than N days? Intended to stay a small, triagable list. Planning picks.
- **iOS-only attestation inheritance.** Now that App Attest leaves the XMTP path, is there anywhere else in `ens-gateway`'s overall threat model where we would need to reintroduce device attestation for anti-abuse? The Schnorr signature is sufficient for authenticity but not for rate-limiting unregistered keys. Review as part of planning, but not in scope to resolve here.

## References

- Current XMTP client wiring: `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts`, `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpRegistryClient.ts`.
- Existing resolvers: `packages/backend/ens-gateway/src/routes/resolveL2.ts`, `resolveOwner.ts`, `registerTag.ts`.
- Rendering policy (payment verification) to preserve: `packages/sdk/src/xmtp/renderingPolicy.ts`.
- Parent follow-up record this brainstorm promotes: `docs/plans/2026-04-20-003-feat-xmtp-phase-3-followups.md` (item F9).
- Prior XMTP requirements doc (for identity-derivation context): `docs/brainstorms/2026-04-20-xmtp-messaging-requirements.md`.