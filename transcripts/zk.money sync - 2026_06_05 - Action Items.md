# Action Items — zk.money sync, 2026-06-05

Deliverables target **Fri 2026-06-12** unless noted. Grounded against the *Oxide/ZK.money Launch Timeline* Notion doc.

## Key derivation / PRF
- **Porco** — Publish the PRF test app to all of Labs and run cross-device passkey-recovery testing (doc: by 2026-06-12). QR-code path is the reliable recovery workaround.
- **Porco** — Write a strict support matrix (devices / iOS versions / password managers); detect divergence + warn user. Offer 1Password + YubiKey as fallbacks.

## Migration (V4→V5)
- **Michael** — Nail down the V4→V5 UX flow + backing operations: order of L1/L2 calls, one-click "must migrate" modal, support version-skipping (V4→V6). Cross-team; coordinate a Gantt-chart session next week.
- **Mitch** — Stand up the e2e migration integration test on Anvil (real Oxide via AWS Enclaves); working by Monday. Expand to cover ENS/CCIP failure + stealth deposits. Blocked on new deposit contracts.
- **Unassigned** (Joe flagged) — Verify PRF-derived key output is identical across V4 and V5.
- **Unassigned** (Charlie flagged) — Point old-zk.money users to the old recovery kits; don't mislead old-balance holders.

## Deposits — stealth stack (parallelizable; app integration is not)
- **Unassigned** — Tipped stealth deposit contract (L1, ~2–3 days; minor L2 message-hash change).
- **Alvaro** — Name registry + core resolver logic (L1, ~2wks w/ infra). Include rename-able stable-identifier mapping.
- **Unassigned** — Resolution circuit (Noir).
- **Randy** (DevOps/CD) — Resolver infra; one-line runnable by an anon + docs.
- **Randy** + **Michael** (offline sync) — Relayer software: refactor to per-block indexing, split out a `broadcaster` actor, one-line runnable + docs. Sanity-check two relayers don't break each other.
- **Jan** — Lazy claiming (L2). Frozen-rollup escape door handled; coordinate multi-proof case with migration flow. (Jan back Fri.)

## Withdrawals
- **Leila** — Implement happy path (L1 + Aztec-node + Web2 processor). ~1wk; then full integration. Reuse the **same relayer** as deposits.
- **Mitch** — Nail down withdrawal governance.

## Frontend / links / CCIP (Michael + Obsidion team; goal: all happy paths on testnet, can look bad)
- **Michael** — Payment-link / deep-link fallback site (desktop + mobile, no dead-ends; + contact version).
- **Michael** — Name-subdomain share-sheet page (Fluidkey-style, `joe.dev.zk.money`) resolving via the same ENS CCIP path as the wallet. Designs from **Maria** later.
- **Michael** — Final pass on URL structure; implement deep-link share-code support.
- **Randy** (blocker) + **Michael** (Lambda) — Enable CCIP resolution on the dev/test domain (Sepolia).

## Domain / DNSSEC
- **Joe** (transfer) + **Randy** (registrant details) — Transfer zk.money to the product/foundation account right after the call; expedite (~2 days). Make up phone, use "domain administrator", privacy-protected.
- **Randy** — Route 53 native DNSSEC + DS record via Terraform once domain lands. Staging setup blocked on this.
- **Randy** + **Michael** (offline) — Decide: single zk.money scoped by chain ID vs separate dev.zk.money.

## Other
- **Michael** — Launch campaign working on staging (~July 1; separate workstream).
- **Mitch** — Clean up the deliverables doc; assign remaining unowned units offline.

## Open questions
- No owner: tipped stealth deposit contract, resolution circuit (Noir).
- Recovery-kit messaging: Charlie flagged; doc tentatively Mitch then Grego — not assigned in-call.
- Demo scope for next Friday: Mitch asked Michael to specify CCIP/links acceptance criteria.
