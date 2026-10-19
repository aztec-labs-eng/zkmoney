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

The migration is a saved state machine that takes at most one transaction step per pass: publish the bootstrap, fund the SIPA, wait for the deposit and the registration attestation, activate recurring sponsorship, then send the remaining source funds. Once every batch is sent, the rest needs no open tab: the wallet reconciles each batch from chain evidence, and a spent refund nullifier on L1 is the refund, whatever its carrier transaction's receipt says. A pass the user did not start never opens a passkey prompt: funds no saved approval covers stop the run until the user approves them with one press. Each transaction hash is saved before submission and chain state is reconciled on every pass, so a restart never resends a transaction whose outcome is unknown. A preparation saves its coordinates and each batch's selection before the approval that follows, so a cancelled or refused prompt or a reload resumes it and asks only for what is not yet approved. A plan that was never submitted is prepared again only when the chain made it stale; any other stop keeps it. Before a user's retry publishes a saved plan, the wallet rebuilds its proofs from the saved approvals, and closing the dialog until then publishes nothing. After publication, a changed destination registry or controller stops the flow before funding or sponsorship activation. A migration starts only from the user's action and runs under a per-account cross-tab lock. Running a completed migration again picks up funds that reached the source after it.

## Sources

The source funds the SIPA with a first batch, then moves the rest into ordinary DepositSIPAs under recurring sponsorship. A source portal must escrow the destination's underlying asset; nothing is converted. The migration completes when the destination has received every batch and a fresh scan of the source, read at its tip, finds nothing a batch can afford.

- **No source funds:** the user funds the SIPA from L1.
- **Live portal:** a sponsored private withdrawal into the SIPA through the source's plain withdrawal executor. Each exit pays the relayer tip and the source portal's funding cut, and takes at most the portal's per-operation amount cap, so a larger balance moves in several batches. A live source must share the destination's rollup.
- **Frozen portal:** refunds of the account's frozen notes and deposits, proven in the browser, authorized by the account's passkey and co-signed by the source deployment's enclave. Each refund pays only the relayer tip. Preparing plans and proves every batch before anything is sent, one passkey prompt each. The wallet saves each approval once it is signed, keyed by its challenge, so a restart or a retry rebuilds the proof without asking again. The first refund rides in the bootstrap transaction, and each later one with its DepositSIPA. The later ones are sent one after another, each once the previous one is included, since each spends the subscription note the previous one re-inserts; none waits for a refund on L1. Notes batch within the circuit's note limit and the portal's amount cap: a batch takes the covering set of notes with the smallest total, so later batches stay affordable, then fills its free slots with the smallest notes. A deposit is refunded alone. Whatever no batch can afford after the relayer tip and the next deposit fee stays on the source and does not hold up completion. The wallet finds deposits from chain data alone (the source rollup's `SIPA` events, registration and metadata-update SIPAs included, and the L1 `Sweep` and `Deposit` logs), and Oxide's `classifyDepositRefund` decides at the freeze archive which of them the portal refunds: a deposit claimed on L2 before the freeze refunds through its notes, one claimed after still refunds as a deposit. A deposit the freeze archive never absorbed refunds from the L1 Inbox, but only once its Inbox tree has closed: the portal checks the Inbox's live root, so a later message into an open tree would make a published refund unexecutable. Until the old network closes that tree, the deposit is listed as waiting ([OX-2077](https://linear.app/aztec-labs/issue/OX-2077)). A failed scan or classification leaves the migration incomplete, never empty. The wallet refuses a stub refund circuit (`pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles them) and refunds only from an Aztec 5.2.0 source. Open paylinks on a frozen portal are not refunded.

## Source proof systems

The included runtime serves the pinned generation. Another source generation must keep its own pinned toolchain and artifacts, with recorded provenance, and run behind `FrozenMigrationRuntime` in its own runtime. Its dependencies and generated files must not resolve through the destination's `vendor/oxide` or be shared between worktrees through symlinks.

## Detection

When the pinned deployment publishes `updateMetadataSIPAImplementation`, the wallet moves every source through this flow; otherwise it keeps the intra-rollup migration. At boot it probes each retired deployment it can reach for residual funds and offers to continue an unfinished saved migration; one whose batches are all sent finishes without asking. Activity shows an upgrade as one row over its refund batches, each opening the deposit it brings, and the bell reports it once, when every batch has arrived. For a frozen source the dialog counts the approvals as it asks for them and closes into the bell once the last one is proven; the bell keeps a run that stopped for the user, or that a closed tab left unsent, until it moves on. A frozen source's run, whose later passes never open a prompt, tries a failed step again by itself, a few times with growing waits, before it stops for the user; a closed passkey prompt, a stale plan, a needed approval, or a stop a retry soon repeats (another account, a reverted transaction, or a deposit address that no longer matches its approval) stops it at once. On a frozen portal it counts what is still refundable, not the token balance, since a refund pays on L1 and leaves the L2 notes in place; an incomplete scan is reported as incomplete, not empty. It offers to move a source only when its first batch clears the fee the next step charges, read on chain: the metadata fee, or, for a frozen source once the destination record settles, the ordinary deposit fee. The dialog's amount is what a run moves from the source it runs, quoted from chain by the same rules: the first batch at that fee, every later one at the ordinary fee, and a published refund counted until it executes on L1. For a frozen source the same quote gives the fees its batches pay, each one's relayer tip and deposit fee, and the approvals the run asks for: the consent when a passkey signs it, and one per batch. A resumed run shows only its amount, since it keeps the selections it saved. Everything else on a retired version is listed beside it with its amount: what no batch affords, deposits in transit or waiting, open payment links, and other sources. After each complete scan a notification names what can't move now, and opening it shows the dialog's list of those funds and why each stays. When a complete scan finds nothing to move and no unfinished migration, an account whose destination record is outdated is asked to update its registration through an externally funded migration; a failed balance read or scan never leads there. A sponsored action that waits on that registration offers the same dialog.

## Another rollup

A retired deployment on another rollup is reachable when the active manifest still lists it and a supported version in the active profile names its portal; that version's node is the source node. The wallet opens a second PXE on it, over the store this browser kept for that rollup, and reads and refunds the source there; the destination stays on the active wallet. Only a frozen source migrates across rollups, since a live withdrawal needs the destination's rollup. A deployment on a rollup with no node in the profile is not detected, though its account can still sign in. A source in another generation's profile document is not supported.

## Limits

The wallet encodes only the current record schema, so a destination registry with another layout is not supported. Settlement is tested on Aztec 5.2.0 only; cross-version and historical-release compatibility is tracked in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

## Tests

`pnpm test:e2e:metadata-bootstrap` and `pnpm test:e2e:metadata-settlement` in `packages/front-core` run against `aztec start --local-network` and Oxide's relayer, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. `metadataSettlement.e2e.ts` describes the settlement modes.
