# Decentralized relayer — handoff / next steps

Scratch working-notes for the next agent picking this up. Design source of truth
is `docs/proposals/decentralized-relayer.md` — **read that first**; this file is
the "where we are + what's next" layer on top of it.

## Where things stand (2026-06-10)

- Branch **`rq/relayer-isolation`**, 4 commits on top of `alpha` base
  `31cff5846`, **plus uncommitted step-1 work** (gateway chain-observation +
  eager-dispatch flag — see Next #1, done). **Not pushed; step 1 not yet committed.**
- **Built + unit-tested** (relayer suite 179 green; gateway suite 354 green incl.
  4 new DeployListener anvil tests; builds clean). **Never run live as two
  instances** — see Next #3.
- Goal: decentralize the **L1 sweep** across N independent, event-driven relayer
  instances (own EOA each), leaderless rendezvous coordination, chain as the
  dedup/"done" bus. The **L2 claim is out of scope for the fleet** — it stays a
  trusted backend service until Oxide lazy-claim (see Rollout + Oxide below).

## Rollout strategy (decided 2026-06-10)

**Clean cut, not parallel worlds.** Rather than run the eager in-backend relayer
alongside the new fleet indefinitely (messy: double-sweep races, two code paths
to reason about), we cut each tier over to the new world and turn the eager path
OFF (`GATEWAY_EAGER_SWEEP_ENABLED=false`). Progressive by tier:

- **Dev first** — simplest possible deploy: one standalone sweeper as a **VM +
  docker** container, **raw funded key** in env, pointed at the dev gateway feed
  + dev chain. Eager OFF. Validates the deployed feed→sweep→observe→claim loop
  end-to-end with minimal infra.
- **Then staging** — the real treatment: **ECS + KMS**, ≥2 sweepers (this is the
  deployed multi-instance test), eager OFF.

**The catch that shapes everything — the L2 claim cannot be externalized yet.**
The external fleet only gets the *public* params from `/pending-sweeps`
(`salt, recipientHash, refundAddress`); the privacy-sensitive claim secrets
(`sharedSecret, recipient, ephemeralPubKey`) are deliberately omitted (proposal
§14 deanonymisation set). So the fleet **structurally cannot claim**. Until Oxide
lazy-claim ships, a trusted, secret-holding **claim-only service stays in the
backend**. Therefore the honest target during transition is:

```
Sweep  → external/standalone fleet   (public params; DeployListener tracks completion)
Claim  → trusted claim-only relayer  (holds secrets, has PXE/L2; dies when Oxide ships)
```

"Deployed backend has zero relayer" is only reachable **post-Oxide** (Next #7).
Until then the inbuilt relayer shrinks to claim-only and is **chain-triggered**
(Next #2) instead of push-triggered.

## Commits

| Hash | What |
|---|---|
| `0bff0267c` | refactor: split `processDeposit` → `sweepStealthDeposit` / `resolveSweptDeposit` / `claimSweptDeposit` (behavior-preserving seam) |
| `18e016a55` | feat: gateway `GET /pending-sweeps` (allowlist projection + single-flight cache) |
| `33c1911c1` | feat: standalone event-driven rendezvous sweeper (`pnpm start:sweeper`) |
| `5b01678dd` | docs: the plan (`docs/proposals/decentralized-relayer.md`) |

## Key files

- **Sweeper:** `packages/backend/bridge-relayer/`
  - `sweeper.ts` — entrypoint (signer KMS-xor-key, registry self-config)
  - `src/sweeper/Sweeper.ts` — tick + event handler + rendezvous gate + concurrency guard
  - `src/sweeper/rendezvous.ts` — HRW ranking
  - `src/sweeper/fundingWatcher.ts` — Transfer-event subscription
  - `src/sweeper/registry.ts` — fetch relayer set + L1 addresses from the registry
  - `src/sweeper/PendingSweepsClient.ts` — feed client
  - `test/sweeper/*` — unit tests
- **Feed:** `packages/backend/ens-gateway/src/routes/pendingSweeps.ts` (+ mount in `app.ts`, test in `test/BTT/pendingSweeps/`)
- **Chain observer (step 1):** `packages/backend/ens-gateway/src/services/DeployListener.ts`
  — watches `StealthDepositDeployed` on the factory, marks rows swept via the new
  `IStealthAddressStore.markSwept` (any non-swept status → swept). Separate cursor
  key `<chainId>:deploy` (no migration). Wired in `app.ts` + `poller.ts`; test
  `test/deployListener-anvil.test.ts`.
- **Eager-dispatch flag (step 1):** `GATEWAY_EAGER_SWEEP_ENABLED` in
  `src/utils/config.ts` (optional, default ON). Gates `TransferListener`'s
  `POST /sweep` and the whole `SweepPoller`. Set `=false` per tier to retire the
  single-relayer path once the fleet is live.
- **Leg split:** `packages/backend/bridge-relayer/src/BridgeService.ts`
- **Run guide:** `run-two-sweepers.md` (repo root)

## Build / test

```sh
cd packages/backend/bridge-relayer && pnpm build && pnpm test          # 179
cd packages/backend/ens-gateway && pnpm build && npx vitest run        # 354 (8 skipped)
# DeployListener tests need a plain anvil on :8545 (not the aztec sandbox):
~/.foundry/bin/anvil --port 8545 &   # then:
cd packages/backend/ens-gateway && npx vitest run test/deployListener-anvil.test.ts   # 4
```
(Run pnpm scripts from the package dir — cwd matters.)

## Next steps (priority order — reordered 2026-06-10 around the clean-cut rollout)

> Ordering note: the old plan had "live two-instance" before "infra". Reversed in
> spirit — *deployed* multi-instance can't happen without infra, so it folds into
> staging (#5). The cheap **laptop** two-sweeper logic test needs no infra and
> stays early (#3). The new gating item is the **chain-driven claim service** (#2):
> without it, flipping eager OFF would sweep but never claim.

1. **[load-bearing] Gateway marks swept from on-chain `StealthDepositDeployed`.**
   **DONE (uncommitted, 2026-06-10).** `DeployListener` observes the factory's
   `StealthDepositDeployed` and marks the row swept via `markSwept` — works no
   matter which relayer/operator swept, so the feed stays unswept-only and the
   watch set no longer grows unbounded (plan §5). The eager single-relayer path
   (`TransferListener` `POST /sweep` + `SweepPoller`) is **not deleted but
   flag-gated** behind `GATEWAY_EAGER_SWEEP_ENABLED` (default ON). **Retirement is
   a config flip, not code** — but flipping it requires #2 first (else claims stop).

2. **[next, load-bearing] Chain-driven claim service.** *Prerequisite for cutting
   eager OFF.* Today the L2 claim is triggered by the gateway's funding-time
   `POST /sweep`; turning eager off would sweep (via the fleet) but never claim.
   Move the claim trigger to **deploy-observed**:
   - **Trigger lives gateway-side** (the gateway is the secret-holder; the fleet
     can't claim by privacy design). On a *real* `markSwept` transition in
     `DeployListener`, read the privacy params from the DB and dispatch a claim to
     a **claim-only relayer** (full bridge-relayer with PXE/L2 + secrets — NOT the
     L1-only sweeper).
   - **Reuse, don't rebuild.** The claim logic already exists and already handles
     "someone else swept it": `BridgeService.ts:437` `isAlreadyDeployed` →
     `resolveSweptDeposit` + `claimSweptDeposit`. Either POST the existing `/sweep`
     (it no-ops the sweep when already deployed) or add a `/claim` alias for clarity.
   - **Idempotency** comes mostly free: fire only on the `markSwept` transition
     (DeployListener returns that bool), and L2 claims are nullifier-guarded
     (`claimAlreadyNullified`), so double-fires are safe.
   - **The one genuinely new bit — claim reconcile.** A crash between mark-swept
     and claim-dispatch leaves a swept-but-unclaimed row. Add a `claimed_at` /
     `claim_dispatched` column + a periodic scan that re-dispatches swept-unclaimed
     rows. This is the **repurposed role of `SweepPoller`'s reconcile loop** (which
     otherwise dies with the eager path).
   - Tests: anvil — deploy → claim dispatched once; backfill replay → no re-claim;
     crash-before-dispatch → reconcile picks it up.

3. **Local two-sweeper logic validation** (no infra; do anytime). Two
   `pnpm start:sweeper` (`run-two-sweepers.md`) on your laptop vs the dev chain,
   two funded EOAs. Confirm: primary sweeps immediately, backup holds then steals
   if primary is killed, no nonce collisions (separate EOAs), chain-dedup on a
   forced race. De-risks the novel rendezvous code before any deploy. Only
   unit-tested so far.

4. **Dev deploy — the first real cut.** One standalone sweeper, **VM + docker**,
   **raw funded key** in env, pointed at dev gateway feed + dev chain. Flip
   `GATEWAY_EAGER_SWEEP_ENABLED=false` for the dev gateway; claim-only relayer
   (#2) ON. Validate the full deployed loop: funding → feed → fleet sweep → chain
   observe → claim → row swept + claimed; deposit lands on L2. Lightest infra that
   exercises the new world end-to-end.

5. **Staging deploy — multi-instance + production shape** (plan §8). ECS + KMS,
   ≥2 sweepers (the deployed multi-instance test that #3 only previews locally),
   eager OFF.
   - terraform: provision N relayer KMS keys (`for_each` over the existing
     `bridge_relayer_l1_eoa` module) + expose ARNs as outputs; N ECS tasks
     running `start:sweeper`.
   - post-`terraform apply` sync: derive EOAs via `iac/scripts/kms-eoa-address.mjs`,
     publish to `addresses/relayers.json` (short TTL, **separate** object — not
     the immutable contract snapshot) + CloudFront invalidate.

6. **External-operator minimal public image + compose** (external operators are
   confirmed real). First-party reuses the monorepo image (`ENTRY=sweeper.ts`);
   externals need a dedicated minimal public image. **Import-graph verified
   (2026-06-10):** the sweeper's real surface is tiny + L1-only + publishable
   (viem + `StealthDepositFactoryAbi`/`TEEPortalAbi` + `DEPOSIT_EVENT`/
   `BALANCE_OF_ABI` + deploy/getCode/balanceOf/event-parse). It only *incidentally*
   drags in heavy deps it doesn't use: `@aztec/aztec.js` (type-only `AztecAddress`
   + the `AztecAddress.ZERO` throwaway for the unused `l2BridgeAddress`),
   `@aztec/foundation/log` (logger), and `create2.loadStealthDepositBytecode`
   (fs/artifact read — the sweeper never calls `getStealthDepositAddress`, so it
   never runs). **Recommendation: extract a minimal own package** (not
   bundle-in-place) and shed those. Quick wins that help regardless:
   (a) `import type { AztecAddress }` in `SweepManager` (it's type-only);
   (b) make `l2BridgeAddress` optional in `SweepManagerConfig` so `sweeper.ts`
   drops `AztecAddress.ZERO`; (c) plain console logger instead of
   `@aztec/foundation/log`. Then bundle/publish/sign. No proprietary code blocks
   publishing. Remaining decision: signing/SBOM rigor (public-product grade).

7. **Hardening + claim retirement (end-state).** Hardening as N grows (plan §14,
   §16 phase 7): rank-bounded watching; `T_steal` calibration (measure L1
   inclusion p99); withdrawals fleet (the L1 `withdraw` finalize leg likely
   follows the same rendezvous fleet). **When Oxide lazy-claim ships:** retire the
   chain-driven claim service (#2) entirely — recipients self-claim at spend — and
   the backend finally has **zero relayer**: gateway = registry + feed + chain
   observer only.

## Open decisions (need a human)

- **Image rigor** — image structure is decided (own minimal package, see #4);
  remaining is signing/SBOM grade for a public artifact (operators run it with a
  funded key).
- **External incentive model** — gates the on-chain `RelayerRegistry` + stake
  (§7/§8). With no reward, only altruistic/partner operators run relayers.

## External dependency — Oxide L2 team (not ours)

- **Lazy / JIT self-claim** + L2 **pending-claims** machinery. The sweep leaves
  the L1→L2 message unconsumed; the recipient's wallet claims at spend. **The
  *fleet* must never write L2** (privacy + key custody). Until lazy-claim ships,
  the claim stays a trusted backend service — but **chain-triggered** (Next #2),
  not the old funding-time eager push. When it ships, Next #7 retires that
  service and the backend holds zero relayer. Two things to confirm with them:
  the L2-side "record pending claim" step must not require relayer L2 writes; and
  a transition/fallback claimer is needed for in-flight + pre-upgrade deposits
  (the chain-driven claim service #2 *is* that fallback claimer until then).

## Gotchas

- **One broad relayer set, one source.** All instances must rank against the
  *same* membership (the registry `relayers[<net>]`). `RELAYER_SET` env is
  local-only fallback. Divergent sets → wasted gas (chain-dedup still correct).
- `T_steal` must exceed L1 inclusion p99 or backups steal from healthy primaries.
- Per-instance EOA gas funding + low-balance alarms (N gas tanks).
- The `/pending-sweeps` feed is edge-cached by the existing `ens-gateway`
  CloudFront (no iac change needed — `header_behavior=none` already excludes the
  auth header from the cache key).
- `resolveSweptDeposit` / the eager claim path on `BridgeService` are kept for
  sweep crash-recovery + the claim transition; not dead code.
- **`DeployListener` keying.** It uses cursor key `<chainId>:deploy`, distinct
  from `TransferListener`'s `<chainId>`. Don't collapse them — they advance
  independently. `markSwept` transitions from *any* non-swept status (incl.
  `sweeping`/`failed`) because an on-chain deploy is ground truth.

## Tech debt / follow-ups (step 1)

- **Dedup the two listeners.** `DeployListener` and `TransferListener` now share
  ~150 lines of near-identical WS-subscribe + backfill + reconnect + cursor
  machinery. Step 1 deliberately duplicated (rather than refactor the working
  detector under a load-bearing change) — extract a generic `ChainEventWatcher`
  base `(address, event, onLog, cursorKey)` and have both use it. Low risk once
  both have green anvil tests (they do).
- **Delete the eager path** (not just flag it off) once no tier sets
  `GATEWAY_EAGER_SWEEP_ENABLED=true`: `TransferListener.triggerSweep` and the
  now-redundant `sweeping` status plumbing. **`SweepPoller` is NOT simply deleted**
  — its reconcile loop is repurposed as the claim-reconcile in #2 (find
  swept-unclaimed rows, re-dispatch). Gated on #2 + #4 + the iac flip.
