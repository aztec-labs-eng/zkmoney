---
title: v5 to v6 migration QA and cutover runbook
---

# v5 to v6 migration QA and cutover runbook

The checklist and runbook for the "Seamless migration from v5 to v6" project: what must be true before the cutover, the cutover itself, and the user cases QA signs off. The behavior under test is described in [Metadata migration](metadata-migration.md); this page does not restate it. Each case has an ID so a QA report can cite it, and a ticket where one exists.

Both branches are in play. `next` ships the v5 wallet and its self-freeze. `v6` ships the destination wallet, the `@obsidion/generation-v5` bundle that reads and refunds the frozen v5 rollup, and the upgrade UI.

## Timeline

| When (UTC) | What |
| --- | --- |
| Before 2026-10-26 | Preflight (below) on staging, then prod. Same-origin rehearsal on playground. |
| 2026-10-26 08:00 | v5 wallet freezes itself (`FREEZE_AT` in `packages/web-wallet/src/upgradeFreeze.ts`). Open v5 tabs reload within 15 s; every v5 load shows the maintenance page. |
| 2026-10-26 08:30 | v6 payload: the Aztec v6 network upgrade. The v6 wallet is published once the v6 network and manifest are live. |
| After the payload | Post-cutover smoke, then monitoring. |

Only a release moves or lifts the freeze. A v5 build published after 08:00 still freezes.

## Preflight

Run per tier (staging, then prod). Every box needs an owner and a yes before the freeze.

### Upstream (Oxide)

- [ ] **P1** The v6 manifest is published and pinned: Aztec 6.0.0, `updateMetadataSIPAImplementation` present (without it the wallet offers no frozen-source upgrade), forwarding table with DAI and sUSDS rows, `fea-sky-<tag>` feature with escrow factory and withdrawal executor.
- [ ] **P2** The date and order of the v5 portal freezes (DAI and sUSDS) are agreed. The wallet offers a source only once it reads the freeze; it re-checks every 30 s, so a portal that freezes while the app is open is offered without a reload (OX-2254).
- [ ] **P3** The v5 enclave stays up to co-sign refunds, and a relayer runs for the v5 rollup and for v6.
- [ ] **P4** The ClaimFPC funder is a NameRegistry beneficiary on v6. The v6 deploy only verifies this; it fails if the funder is missing.

### Build and config

- [ ] **P5** The `generation-v5` bundle for the pinned `walletCommit` is published to the `source-generations` release, and the v6 wallet build ran with `REQUIRE_SOURCE_GENERATIONS=true`. Check: `generations/v5/index.js` on the deployed origin returns JavaScript, not HTML.
- [ ] **P6** Refund circuits are compiled, not stubs. The wallet refuses to prove with a stub.
- [ ] **P7** `WEB_WALLET_V5_ARCHIVE_NODE_URL` is set for the tier, and the archive node keeps full v5 world-state history. Previews use `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL`.
- [ ] **P8** The archive node accepts the build's node API key. A gateway that rejects it answers 403, which the browser reports as a CORS error, and the wallet never reads v5.
- [ ] **P9** The first v6 profile has an immutable lineage reference to the tier's promoted v5 profile. It was not published with `no_previous_generation=true`. The v5 portals appear as supported versions in the v6 profile. Without this, no account is offered an upgrade.
- [ ] **P10** The v6 wallet is served from the same origin and passkey RP as v5. Browser storage and passkeys must carry over.
- [ ] **P11** Backend services (account-service, resolver, OIDC cron) are on v6 profiles.
- [ ] **P12** The maintenance workflow is ready: **Web Wallet Maintenance** dispatched from `next`, with a reviewer on `maintenance-production` available for prod.

### Rehearsal

- [ ] **P13** Same-origin rehearsal on playground (`docs/named-deployments.md` "Same-origin migration" on `v6`): fund a v5 deployment, freeze its portals, deploy v6 at the same deployment name, reload without clearing storage, and run cases D1–D10, E1–E6 and F1–F6. Keep a second deployment on v5 as a control.
- [ ] **P14** Automated suites are green on `v6` (see [Automated coverage](#automated-coverage)).

## Cutover

1. Before 08:00, confirm that the v6 build, profile and bundle are staged and preflight is signed off.
2. 08:00: confirm that an open v5 tab reloads into the maintenance page and a fresh v5 load shows it (A1, A2). Optionally turn the maintenance swap on with an "Expected back by" time.
3. Confirm that Oxide has frozen the v5 portals (`Frozen` event on each portal; see **Verify the payout independently** in [sandbox runbook §6b](../sandbox-e2e-runbook.md#6b-worked-example-migrate-from-a-frozen-portal-one-rollup) for the `cast logs` form).
4. After the 08:30 payload, once the v6 network serves blocks: publish the v6 profile and the v6 wallet, then turn maintenance off. Open tabs on the maintenance page reload every 60 s and pick up v6.
5. Run the [post-cutover smoke](#post-cutover-smoke).

### Rollback

A v5 build stays frozen after 08:00, so rolling the wallet back to v5 is not an option. If v6 breaks for everyone: turn the maintenance page on, then fix forward or roll back to an earlier v6 build or profile ([roll back the wallet](../../iac/docs/operations.md#roll-back-the-wallet), [roll back the config profile](../../iac/docs/operations.md#roll-back-the-config-profile)). Migration state is durable in the browser and on chain: a later build resumes saved runs, and already-published refunds settle on L1 regardless.

### Post-cutover smoke

On prod, with a funded internal v5 account per shape:

- [ ] **S1** DAI-only account: the banner appears, the upgrade runs, the funds land (D1).
- [ ] **S2** DAI plus Savings account: both move in one upgrade (D8).
- [ ] **S3** Account with an open payment link: the link's escrow refunds with no prompt (D6).
- [ ] **S4** New account created on v6: no banner and no gate (B8).
- [ ] **S5** Error reports and analytics show no new spike of migration errors (unhandled rejections, `StalePlanError`, bundle import failures).

## QA cases

Mark each case pass/fail with build, tier, browser and device.

### A. v5 freeze

- [ ] **A1** A v5 tab open across 08:00 reloads within about 15 s and shows the maintenance page. Queued writes are flushed first: nothing set just before the freeze is lost after the v6 load. (OX-2244)
- [ ] **A2** A new v5 load after 08:00 shows the maintenance page, with or without the maintenance swap.
- [ ] **A3** A laptop asleep across 08:00 freezes on wake. The check polls; it does not rely on one long timer.
- [ ] **A4** v6 builds and local dev never freeze.

### B. Detection and offer

- [ ] **B1** A funded v5 account opens v6 on the same browser: Home shows the old balance and the **Upgrade to keep using zk.money** banner with **Upgrade now**, and nothing opens by itself. (OX-2160, OX-2253)
- [ ] **B2** The banner also shows on the Savings tab. Its glow is off under reduced motion. (OX-2253)
- [ ] **B3** Opening the upgrade shows fees and approvals, not the amount, and the keep-open caution. (OX-2138, OX-2245)
- [ ] **B4** A portal that freezes while v6 is open is offered without a reload. (OX-2254)
- [ ] **B5** The archive node fails or times out: the status reads failed with a retry, never "nothing to upgrade", and the wallet does not offer the deposit-to-upgrade path.
- [ ] **B6** **Maybe later** closes the sheet; the banner stays.
- [ ] **B7** A notification after a complete scan lists what can't move now and why (dust, deposits waiting on L1 finality, other sources).
- [ ] **B8** An account created on v6 in this browser, or one a complete check found current, sees no banner and no gate.
- [ ] **B9** A v6 deployment with no source versions in its profile makes no v5 reads. Unrelated portals are not probed.

### C. Sign-in

- [ ] **C1** Same browser, existing session: v6 opens straight to Home with the upgrade offer.
- [ ] **C2** Same browser, no v6 session: `/claim` → **Log in** → tag → passkey. The tag resolves against the v6-derived address, and the old balance appears.
- [ ] **C3** A new device with a synced passkey signs in, and the upgrade reads v5 history through the archive node.
- [ ] **C4** A device with no v5 browser store: payment links found only from funding transfers still refund (D6). A link found only in another browser's rows is not refunded here; record what the user sees.
- [ ] **C5** Each passkey provider in use (iCloud Keychain, Google Password Manager, 1Password, Proton Pass, hardware key) signs the consent and the batch approvals.

### D. Fund shapes

Prepare each shape on v5 before the freeze.

- [ ] **D1** DAI notes only, below the per-operation cap: one batch.
- [ ] **D2** DAI above the per-operation cap: several batches, one approval each; Home and Activity count each batch at what it lands.
- [ ] **D3** A deposit claimed on L2 before the freeze: it refunds with the notes.
- [ ] **D4** A deposit swept but not claimed when the portal froze: it refunds alone as a frozen deposit.
- [ ] **D5** A deposit the freeze never absorbed (unprocessed): it is listed as waiting until its L1 block is final, then refunds. (OX-2077)
- [ ] **D6** An open payment link at freeze time: its escrow refunds in its own batch, with no prompt. A link claimed on v5 after the freeze is worth nothing; check that its creator is refunded. (OX-1985)
- [ ] **D7** Savings (sUSDS) notes: they land in v6 Savings, not Main. Savings is preserved through the upgrade. (Not covered by the automated v5 test.)
- [ ] **D8** DAI and Savings together: one upgrade, one registration leader, approvals for both asked up front, no late prompt.
- [ ] **D9** An unclaimed Savings move deposit (moved in or out just before the freeze): found from the withdrawal memos without browser records, and refunded.
- [ ] **D10** Dust below the relayer tip plus the deposit fee: stays on v5, listed with its amount, and does not block completion.
- [ ] **D11** No funds on v5 and an outdated record: the wallet asks for a deposit to keep the tag. The deposit screen funds the upgrade's own address at the update's fee; the upgrade finishes once it lands. (OX-2162)
- [ ] **D12** Record already current with recurring sponsorship: no bootstrap; it goes straight to refunds.
- [ ] **D13** An identity that already spent its NameClaim allowance on the v6 ClaimFPC is refused with a clear message.
- [ ] **D14** An account with no installed passkey: the bootstrap key signs the consent, with no prompt.
- [ ] **D15** Funds that reach v5 after a completed upgrade (a late deposit): running the upgrade again picks them up.

### E. Approvals and proving

- [ ] **E1** The dialog counts **Approve k of N**: the consent when a passkey signs it, plus one per batch of the account's own funds. Payment links add none.
- [ ] **E2** Cancel a prompt mid-way: the run stops, and **Continue approving (k of N)** asks only for the rest. A cancelled passkey never falls back to the bootstrap key.
- [ ] **E3** Close the dialog during the last proof: nothing is published. The banner reopens it, and **Continue upgrade** asks for nothing.
- [ ] **E4** Reload mid-approval: saved approvals are reused, with no repeat prompt.
- [ ] **E5** Cold restart (close the browser fully) after approvals and before every refund is sent. The v5 adapter keeps prepared proofs in memory, so the run may stop for approval before rebuilding a proof. Record what the user sees; this is a known gap.
- [ ] **E6** Once the last approval is proven, the dialog closes into the bell. (OX-2002, OX-2139)

### F. Running and sending

- [ ] **F1** While closing the app would stop the run, a **Keep zk.money open** caution shows above every screen, not only in the dialog. (OX-2245, OX-2250)
- [ ] **F2** Home's banner reads **Processing your upgrade** throughout, and changes only for a stop that needs the user. (OX-2248)
- [ ] **F3** Mobile: lock the phone or switch apps mid-run, then come back. The run resumes or stops for the user, and resends nothing.
- [ ] **F4** Close the tab before every batch is sent: the bell keeps the run, and a reload continues it with no prompt.
- [ ] **F5** Close the tab after every batch is sent: a later reload finishes the upgrade on its own.
- [ ] **F6** Two tabs on the same account: only one runs (cross-tab lock), and the other starts no second run.
- [ ] **F7** L1 gas rises above a planned refund's tip: the plan and its approvals are kept and the send retries once gas falls; the batch is planned again only after an hour. (OX-2255)
- [ ] **F8** Start a send of your own on v6 during the background run: the background step waits, and neither transaction fails.
- [ ] **F9** A transient failure retries by itself a few times. A reverted transaction, another account, or a mismatched deposit address stops at once with a message.

### G. Balances and activity

- [ ] **G1** From the run's start, Home shows Main at what the upgrade will land, less the quoted fees and dust. Nothing is counted twice, and the balance does not jump at completion.
- [ ] **G2** Savings shows its own balance throughout and after.
- [ ] **G3** Activity shows one **Upgrade** row over its batches, the first included, each paired with its arrival and valued in the credited asset. (OX-2137, OX-2142, OX-2161)
- [ ] **G4** The bell reports the upgrade once, when every batch has arrived.
- [ ] **G5** CSV export includes the upgrade batches.
- [ ] **G6** After completion, retired-version funds that are left are no longer counted in the balance.

### H. Action gate

For each action, before the upgrade is done, the matching sheet opens ("Upgrade to send", and so on) and the action screen stays closed. (OX-2140, OX-2141, OX-2170)

- [ ] **H1** Send
- [ ] **H2** Receive
- [ ] **H3** Deposit: goes only to the upgrade's own address.
- [ ] **H4** Withdraw
- [ ] **H5** Create a payment link
- [ ] **H6** Pay a request
- [ ] **H7** Claim a link
- [ ] **H8** Savings move in or out
- [ ] **H9** A press made while the check is still running waits in the dialog and goes ahead once nothing needs upgrading.
- [ ] **H10** A deposit owed by registration stays open whatever the upgrade's state.

### I. Completion

- [ ] **I1** Reload after completion: no prompt, no banner, and every action opens normally.
- [ ] **I2** The upgrade is not offered again after a run ends, even before the next scan answers. (OX-2249)
- [ ] **I3** Independent payout check: v6 receives the notes, deposits and link escrows, less one relayer tip per batch, the metadata fee and a deposit fee per later batch ([sandbox runbook §6b](../sandbox-e2e-runbook.md#6b-worked-example-migrate-from-a-frozen-portal-one-rollup)).

### J. Browsers and devices

- [ ] **J1** Desktop Chrome, Safari and Firefox.
- [ ] **J2** iOS Safari and Android Chrome, including the installed PWA if it is offered.
- [ ] **J3** The Electron desktop launcher (`web-wallet-desktop`) after it picks up the v6 build.
- [ ] **J4** A low-memory phone proves every batch without the tab being killed. If it is killed, record whether F4 applies.

## Known gaps

Decide for each whether it blocks the release, and record the decision here.

- The automated v5 test refunds deposits only. Frozen v5 notes and sUSDS portals are covered only by manual QA (D1, D2, D7, D8).
- The v5 adapter keeps prepared refund proofs in memory, so a cold restart can ask again (E5). Durable source authorization reuse is a separate follow-up.
- An unprocessed deposit waits on L1 finality (D5).
- A retired deployment whose rollup has no node in the profile is not detected, though its account can still sign in.
- Compatibility with other historical releases: [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

## Automated coverage

| Suite | Where | Covers |
| --- | --- | --- |
| Unit tests | `pnpm test` in `packages/sdk`, `packages/front-core`, `packages/web-wallet` on `v6` | Detection, quotes, batching, upgrade lock, action gate, banner, freeze guard |
| Frozen-source settlement | `METADATA_FROZEN_SOURCE=1 pnpm --filter @obsidion/front-core test:e2e:metadata-settlement` | One-rollup frozen refunds |
| v5 source settlement | `METADATA_V5_SOURCE=1 pnpm --filter @obsidion/front-core test:e2e:metadata-settlement` (needs `GH_TOKEN` and Chromium) | v5 runner to v6 destination, deposits only |
| Two-rollup browser QA | `pnpm --filter @obsidion/web-wallet test:e2e:qa:two-rollup` | The user path in [sandbox runbook §6c](../sandbox-e2e-runbook.md#6c-cut-over-to-a-second-rollup-with-the-source-frozen) |
| Local v5 to v6 stack | "Local migration setup" in `packages/tooling/sandbox-env/README.md` on `v6` | Manual runs of D–I against a real v5 source |

## Tickets referenced

OX-1985, OX-2002, OX-2077, OX-2137–OX-2142, OX-2159–OX-2162, OX-2170, OX-2244, OX-2245, OX-2248–OX-2250, OX-2253–OX-2255, ULT-966. Reconcile this list with the Linear project before sign-off: any open issue there that has no case here needs one.
