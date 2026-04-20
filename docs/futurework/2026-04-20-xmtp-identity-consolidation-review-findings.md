---
date: 2026-04-20
topic: xmtp-identity-consolidation-review-findings
references:
  - docs/brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md
status: open
---

# XMTP Identity Consolidation — Open Review Findings (Deferred)

Residual findings from the document review of
[`docs/brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md`](../brainstorms/2026-04-20-xmtp-identity-consolidation-requirements.md)
that were **not auto-applied**. These are deferred in favor of rapid iteration —
planning proceeds with the requirements doc as-is, and these items are expected
to resurface during `/ce:plan` or implementation, at which point each can be
resolved with fresh context.

Six auto-fixes were applied inline to the requirements doc (terminology
glossary, R2 idempotency, R3 signature preimage + SDK coordination, R6/R7 test
shape, R16 wipe specifics, R17 refactor-not-retire). See the review output in
the ce-brainstorm session for that list.

## P0 — design decisions with real security / correctness weight

### 1. Schnorr does not cryptographically prove XMTP EOA ownership
Schnorr over the Grumpkin tagging key proves knowledge of the tagging key, not
secp256k1 EOA control. If the two derivations ever diverge or the tagging key
leaks, an attacker can register an arbitrary `xmtpAddress` and hijack inbound
routing. Fix: require a second EIP-191 signature from the XMTP private key over
a binding nonce (`sha256("OBSIDION_XMTP_BIND_V1:" ‖ tag ‖ ":" ‖ l2Address)`);
server recovers the address via `ecrecover` and checks equality with the
submitted `xmtpAddress`. *Sources: security-lens (0.88), coherence (0.75).*

### 2. Reverse resolver enables social-graph enumeration
`GET /resolve-xmtp/:xmtpAddress` is unauthenticated. XMTP addresses are
publicly enumerable on the XMTP network, so the endpoint turns Obsidion's
tag↔identity graph into a queryable directory. Rate limits slow but do not
stop a determined scraper. Options: (a) require the caller to prove inbox
ownership of a conversation with the target, (b) per-user opt-in discoverability
flag, (c) narrow the response (return `{ tag }` only, omit L2 address +
tagging key). *Sources: security-lens (0.85), product-lens (0.82).*

### 3. Pre-registration squatting of derivable XMTP addresses
Same-user re-registration is now idempotent (auto-fix), but any *other* actor
who observes a target user's XMTP address on the network can register it first
under a throwaway tag, permanently DoS'ing the legitimate user. Mitigation
couples to finding #1: require EOA ownership proof on every write. *Source:
security-lens (0.82).*

### 4. Test counterparty CLI migration unaddressed
`packages/cli/xmtp-bot/` drives Success Criterion 1 and uses xmtp-registry
directly (`src/registry.ts`, `commands/register.ts`, `commands/sendText.ts`).
R5 retires xmtp-registry without migrating this consumer. Decide: migrate the
CLI in scope, or mark Success Criterion 1 unverifiable during the transition.
*Sources: feasibility (0.90), adversarial (0.92).*

### 5. R3 × R16 ordering: tag registration now blocks on XMTP
Current onboarding registers the tag first, then fires
`XmtpBootstrapService.bootstrapForAccount()` as silent-background work that
never throws (`src/backend/xmtp/XmtpBootstrapService.ts:58-68`). R3 requiring
`xmtpAddress` inverts this — tag registration now hard-blocks on
`Client.create` succeeding against the XMTP network. Options: (a) make
`xmtpAddress` optional at `/register-tag`, add a `PATCH` after `Client.create`
succeeds (two-phase), or (b) formally drop the silent-enrollment posture and
gate onboarding on XMTP availability. *Source: feasibility (0.85).*

## P1 — design decisions with real scope / UX weight

### 6. "App Attest is redundant" conflates authenticity with anti-abuse
Goals bullet 4 and R3 drop App Attest entirely. Schnorr proves authenticity;
App Attest was the only layer enforcing device-binding / Sybil resistance.
Open Question 6 half-admits this. Schnorr keys are cryptographically free to
generate. Decide *before* retiring xmtp-registry: keep App Attest on the
consolidated `/register-tag`, replace with IP rate-limit, require sponsor-ZK
enrollment, or explicitly accept increased registration abuse surface.
*Sources: security-lens (0.75), product-lens (0.80), adversarial (0.85).*

### 7. R9 rate-limit floor is vacuous
"At least as strict as existing resolver endpoints" — but ens-gateway has
no rate limiting today (`TODO_TAG_RESOLVER.md` confirms). Replace with a
concrete floor (e.g. 60 req/min/IP, matching the retiring xmtp-registry),
and apply uniformly across `/resolve-l2`, `/resolve-owner`, `/resolve-xmtp`,
and `/register-tag`. *Sources: feasibility (0.90), adversarial (0.88),
security-lens (0.70).*

### 8. Plaintext tag × xmtp_address concentration erases prior privacy property
xmtp-registry deliberately hashes tags (`sha256('OBSIDION_XMTP_REGISTRY_V1:'
+tag)`). The consolidated row now stores plaintext tag + xmtp_address + L2
address + viewing-key material together — a single row compromise is far more
correlatable. Decide: (a) document the trade-off and require column-level
encryption, or (b) store XMTP bindings in a hashed-tag projection table.
*Sources: security-lens (0.78), product-lens (0.88).*

### 9. R13 Block scope — combined contradiction
Three opposing positions surfaced:
- R13 commits to XMTP `consentState` as the persistence layer; Open Q 4 says
  it is genuinely undecided.
- Design review wants undo / confirmation / "Blocked contacts" recovery
  surface added.
- Scope review wants Block cut entirely — Success Criteria only require
  Accept, expiry (Open Q 5) may make Block redundant.

Decide: keep minimal (Accept + consentState Block, no recovery UI), keep
expanded (Accept + Block + undo + Blocked list), or cut Block to a follow-up.
Decision couples to Open Q 5 (request expiry).
*Sources: coherence (0.78), design-lens (0.88), scope-guardian (0.82),
security-lens (0.72).*

### 10. Three weakly-coupled workstreams bundled into one brainstorm
(A) backend consolidation, (B) Message Requests UX, (C) non-Obsidion fallback
labeling. Each ships independently. Alternative worth evaluating: extend
xmtp-registry with a reverse endpoint + build the UX on top = no migration,
no App Attest teardown, no clean-break re-registration. Steelman the coupling
or split. *Sources: product-lens (0.72), adversarial (0.73).*

### 11. R10 inbox placement under-specified for native tab bar
3-tab native bar is hardcoded 280px in `app/(tabs)/_layout.tsx`; "nested under
existing" violates ≤1 tap. Narrow R10 to concrete options: (a) new permanent
tab (requires `NativeTabBarView` width change + new SwiftUI screen), or (b)
Home-header persistent entry point (new prop on `NativeHomeViewProps`). Also
specify badge-count affordance — no badge mechanism on `NativeTabBarViewProps`
today. *Sources: design-lens (0.95), scope-guardian (0.80), adversarial (0.80).*

### 12. Accept-opens-ContactPaymentHistory contract is broken
`NativeContactPaymentHistoryViewProps` has no `conversationKind` /
`isInboundRequest` prop; composer + Send/Request footer always render.
Accepting a stranger opens a view that lets the user send funds to a peer
not yet in their address book. Add `conversationKind: 'accepted' | 'request'`
prop and spec Send/Request visibility per state. *Source: design-lens (0.92).*

### 13. Non-Obsidion peer header breaks contact-view prop contract
`contactName` / `contactTag` are non-optional strings; `0xAbC…def3` fits
neither cleanly. Send handler calls `tagService.resolveL2(selectedContact.tag)`
which fails for a raw ETH address. Add a `senderKind: 'tag' | 'address'`
discriminator and spec header + action rendering.
*Sources: design-lens (0.90), coherence (0.71).*

### 14. Request-state conversation layout unspecified
R15 says payment bubble pre-renders in an unaccepted conversation but
doesn't spec: composer visibility, Accept/Block placement (banner vs bottom
bar), Send/Request footer visibility. Also: `renderingPolicy.ts` drops
unverified payment bubbles, so a cold-start stranger-sends-payment case may
produce a conversation row with nothing renderable until PXE catches up.
Separate conversation-existence (XMTP convo list + consentState) from
bubble-rendering (policy-gated). *Sources: design-lens (0.85), coherence
(0.59), feasibility (0.70).*

### 15. Deployment sequencing between mobile + backend unspecified
No spec for ordering of (a) ens-gateway migration, (b) new endpoints live,
(c) mobile update ship, (d) xmtp-registry decommission. Mobile-first = 400s
on registrations; service-first = outbound-by-tag breaks. Also a replay window
while xmtp-registry is still live read-only. Feature-flag the mobile registry
URL; define a concrete sequence in the plan.
*Sources: feasibility (0.80), security-lens (0.68).*

## P2 — worth surfacing, lower urgency

16. **"Accident of build order" framing erases real differences** — xmtp-registry
    and ens-gateway have different auth models, privacy surfaces, rate-limit
    policies. Steelman before dismissing. *adversarial (0.82).*
17. **Single-point-of-failure** — consolidation couples messaging availability
    to ens-gateway uptime; no cache / degradation spec. *adversarial (0.78).*
18. **`xmtp_inbox_id` persistence blocks schema** — `Client.build(identity, …,
    inboxId)` requires it; lazy resolution means extra `inboxFromIdentity()`
    on warm start. *coherence (0.65).*
19. **Reverse-lookup QPS / caching unspecified** — per-inbound-message × 5s
    polling = unbounded; needs client cache or batch endpoint. *adversarial
    (0.72), coherence (0.68).*
20. **Shadow paths for `/resolve-xmtp`** — 404 vs 400 vs 200+null (current 3
    resolvers disagree), EIP-55 vs lowercase, case-insensitive uniqueness
    index. *feasibility (0.70), scope-guardian (0.88).*
21. **Biometric gating × "no prompts" R16** — WebAuthn-gated secret means
    silent background re-registration succeeds only when recently
    authenticated; R5 cutoff becomes unbounded. *product-lens (0.66).*
22. **ens-gateway trajectory unarticulated** — 10th responsibility added with
    no scope principle. *product-lens (0.62).*
23. **XMTP `consentState` API assumed, never verified** — zero call sites
    today in mobile code; iOS binding unverified. *adversarial (0.70).*
24. **`viewing_key_node_xpriv` + `xmtp_address` concentration** — increased
    DB-exfiltration value; either column-level encryption or separate table.
    *security-lens (0.65).*
25. **Text-message validation unspecified** — length cap, Unicode
    normalization, spoof-resistance. *security-lens residual.*

## Open questions not resolved in the requirements doc

- Is the Grumpkin tagging scalar exportable independently of the full
  Aztec `Fr` secret? Determines whether finding #1 is critical or merely
  high.
- Does `IS_TEST_MODE=true` bypass Schnorr verification on `/register-tag`
  by accident in production? Existing config has no deployment guard.
- Does `Client.create` from the same Aztec secret after a local wipe reliably
  produce the same `inboxId`? Affects R14's auto-Accept guarantee.
- Does request auto-expiry exist (Open Q 5)? Decision couples tightly to
  finding #9 — expiry ⇒ Block is lower-value.
