---
title: Metadata Migration
---

# Metadata migration

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's record to the destination's metadata registry and moves the account's funds off the retired source portal. The destination must publish `updateMetadataSIPAImplementation`, an optional manifest field, from a factory that serves it.

sdk owns contract interaction, front-core owns the durable flow and its persistence, and web-wallet supplies browser signing, storage, locking and the migration dialog.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key and resolver operator. It never reads the old record, so the destination may hold an older record or none. The update commits to the destination record's current state and to the live registry, controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet prepares again.

The update executes when its update-metadata SIPA is funded and swept. Funding must exceed the SIPA's deposit fee plus the destination portal's funding cut, and the rest is deposited to the account. The SIPA's deposit and the metadata update execute in one public L1 transaction, so they are linkable.

## Consent

The registered account authorizes the update with a signature its contract verifies (ERC-1271) before the plan is saved. An account with no installed passkey signs with the wallet's bootstrap key. Otherwise one of its installed passkeys signs, and a cancelled or unavailable passkey never falls back to the bootstrap key.

## Bootstrap transaction

The first destination transaction is sponsored by the destination's ClaimFPC, through the account's registered rail or, failing that, its one-time NameClaim rail. An identity that already spent its NameClaim allowance on that FPC is refused; a metadata update does not renew it. The transaction carries the source's first refund when there is one, the SIPA's notification to the account, and the SIPA's deploy-and-sweep operation, which the relayer runs through the destination's deposit subsidy once the SIPA holds funds. Preparing checks every binding and signature and sends nothing.

When the destination record is already current and the account has recurring sponsorship, the wallet publishes no bootstrap and goes straight to recovering the source.

## Durable flow

The migration is a saved state machine that takes at most one transaction step per pass: publish the bootstrap, fund the SIPA, wait for the deposit and the registration attestation, activate recurring sponsorship, then recover the remaining source funds. Each transaction hash is saved before submission and chain state is reconciled on every pass, so a restart never resends a transaction whose outcome is unknown. A plan that was never submitted is prepared again after a stale-state error. After publication, a changed destination registry or controller stops the flow before funding or sponsorship activation. A migration starts only from the user's action and runs under a per-account cross-tab lock. Running a completed migration again picks up funds that reached the source after it.

## Sources

The source funds the SIPA with a first batch, then moves the rest into ordinary DepositSIPAs under recurring sponsorship, one batch at a time. A source portal must escrow the destination's underlying asset; nothing is converted. A source on another rollup moves into the profile asset whose portal escrows the same asset: a v5 DAI source into the pinned DAI deployment, and a v5 sUSDS source into the sUSDS deployment. A live source moves only into the pinned deployment. The migration completes when the destination has received every batch and a fresh scan of the source, read at its tip, finds nothing a batch can afford.

- **No source funds:** the user funds the SIPA from L1.
- **Live portal:** a sponsored private withdrawal into the SIPA through the source's plain withdrawal executor. Each exit pays the relayer tip and the source portal's funding cut. A live source must share the destination's rollup.
- **Frozen portal:** refunds of the account's frozen notes and deposits, proven in the browser, authorized by the account's passkey and co-signed by the source deployment's enclave. Each refund pays only the relayer tip. Proving a batch takes one passkey prompt, repeated if the wallet restarts before publishing it. The first refund rides in the bootstrap transaction, and each later one with its DepositSIPA. Notes batch within the circuit's note limit and the portal's amount cap: a batch takes the covering set of notes with the smallest total, so later batches stay affordable, then fills its free slots with the smallest notes. A deposit is refunded alone. Whatever no batch can afford after the relayer tip and the next deposit fee stays on the source and does not hold up completion. The wallet finds deposits from chain data alone (the source rollup's `SIPA` events, registration and metadata-update SIPAs included, and the L1 `Sweep` and `Deposit` logs), and Oxide's `classifyDepositRefund` decides at the freeze archive which of them the portal refunds: a deposit claimed on L2 before the freeze refunds through its notes, one claimed after still refunds as a deposit. A deposit the freeze archive never absorbed refunds from the portal's own record of its message, which the portal accepts only from a final L1 block. Until its L1 block is final, the deposit is listed as waiting. A failed scan or classification leaves the migration incomplete, never empty. The wallet refuses a stub refund circuit (`pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles them) and refunds only from a source on the Aztec release it is built for. Open paylinks on a frozen portal are not refunded.

## Source proof systems

The included runtime serves the pinned generation. Another source generation must keep its own pinned toolchain and artifacts, with recorded provenance, and run behind `FrozenMigrationRuntime` in its own runtime. Its dependencies and generated files must not resolve through the destination's `vendor/oxide` or be shared between worktrees through symlinks.

An Aztec v5 source runs in `@obsidion/generation-v5`. Its build checks out the v5 wallet commit pinned in `packages/generation-v5/source.json` in its own worktree, builds that commit with the Aztec v5 toolchain, and compiles a thin adapter there into a bundle with a manifest of the commits and file digests. The web wallet serves the bundle at `generations/v5/` and starts it in its own worker only when a source node runs Aztec 5, so the v5 PXE and prover stay off the page's thread. Only plain data crosses the boundary, as `@obsidion/core/types` `SourceGenerationModule` declares, as versioned messages that `sourceGenerationWire.ts` checks. A passkey prompt and a deposit read cross back to the page as callbacks, and a session or refund runtime stays in the worker behind a handle: the bundle opens its own PXE over the store this browser kept for the v5 rollup, derives the account's v5 address, reads the `SIPA` events and refundable funds, and proves refunds. The page signs every passkey prompt, and the destination chooses the recipient and the tip recipient and checks each refund on L1 before it broadcasts it. A build without the bundle cannot read a v5 rollup. `packages/generation-v5/pin.json` pins the bundle by the sha256 of its manifest, and the manifest records the boundary's protocol version. `REQUIRE_SOURCE_GENERATIONS=true` makes a missing or unpinned bundle a build failure, and the page refuses a bundle of another protocol.

## Detection

When the pinned deployment publishes `updateMetadataSIPAImplementation`, the wallet moves every source through this flow; otherwise it keeps the intra-rollup migration. At boot it probes each retired deployment it can reach for residual funds and offers to continue an unfinished saved migration. On a frozen portal it counts what is still refundable, not the token balance, since a refund pays on L1 and leaves the L2 notes in place; an incomplete scan is reported as incomplete, not empty. It offers to move a frozen source only when one refund batch clears the fee the next step charges, read on chain: the metadata fee before the destination record settles, the ordinary deposit fee after. A smaller residual is listed instead. With no retired deployment, an account whose destination record is outdated is offered an externally funded migration.

## Another rollup

A retired deployment on another rollup is reachable when a supported version in the active profile names its portal; that version's node is the source node. The deployment is read from the active manifest, or from the version's own manifest when that is another one, as for an earlier Aztec generation. On the same Aztec major version as the active node, the wallet opens a second PXE on the source node, over the store this browser kept for that rollup, and reads and refunds the source there; on another major version, the source generation's bundle does. The destination stays on the active wallet. Only a frozen source migrates across rollups, since a live withdrawal needs the destination's rollup. Before a source of another generation freezes, the wallet shows only its balance, as funds that move once it freezes, and checks its portal's freeze every 30 seconds; the freeze turns it into a frozen source the wallet offers to move. A deployment on a rollup with no node in the profile is not detected, though its account can still sign in. On another generation's rollup the account has another address, so sign-in checks a name record there against the address that generation derives. A source in another generation's profile document is not supported.

## Limits

The wallet encodes only the current record schema, so a destination registry with another layout is not supported. Settlement is tested between rollups of one Aztec version, and from Oxide's v5 release on Aztec 5.2.0 to a v6 destination. The v5 test refunds deposits only: frozen v5 notes and sUSDS portals are not yet tested. Compatibility with other historical releases is tracked in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

## Tests

`pnpm test:e2e:metadata-bootstrap` and `pnpm test:e2e:metadata-settlement` in `packages/front-core` run against `aztec start --local-network` and Oxide's relayer, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. `metadataSettlement.e2e.ts` describes the settlement modes. Its `v5-frozen` mode runs Oxide's pinned v5 source runner from `vendor/oxide/migration/sources.json` and the v5 bundle in a headless browser. It needs `gh` access to Oxide's private `migration-sources` release and Playwright's Chromium (`pnpm exec playwright install chromium-headless-shell` in `packages/front-core`).
