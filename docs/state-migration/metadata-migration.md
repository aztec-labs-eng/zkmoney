---
title: Metadata Migration
---

# Metadata migration

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's
record to the destination's metadata registry and moves the account's funds off the retired source
portal. The wallet runs it when the destination publishes `accountMetadataRegistry`, the registry
the record update writes.

sdk owns contract interaction, front-core owns the durable flow and its persistence, and web-wallet
supplies browser signing, storage, locking and the migration dialog.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key
and resolver operator. It never reads the old record, so the destination may hold an older record or
none. The update commits to the destination record's current state and to the live registry,
controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet
prepares again.

The update is one zero-fee user operation of the registered account: Oxide's record update writes
the record and notifies the destination ClaimFPC through the NamePortal, in one call batch through
the EntryPoint. It pays no fee and no relayer payout, so it needs no funds; only a relayer that runs
operations without profit sends it. The account has at most one outstanding user operation: only the
registration run signs one, under its run lock. Once the update is published, the wallet reads its
result on L1. An update that failed, or whose nonce another operation used, or whose record no
longer holds before any refund is sent, stops the run.

## Consent

One of the account's installed passkeys signs the record update's user operation before the plan is
saved. An account with no installed passkey cannot upgrade; registration always installs one. The
approval holds only over the record state it was given for: if the record changes before the update
is published, the wallet prepares again and asks again, and the same holds when the account's nonce
moves.

## Bootstrap transaction

The first destination transaction is sponsored by the destination's ClaimFPC, through the account's
registered rail or, failing that, its one-time NameClaim rail. An identity that already spent its
NameClaim allowance on that FPC is refused; a metadata update does not renew it. The transaction
broadcasts the record update alone, and its name notification is what the registered rail's
subscription consumes. Preparing checks every binding and simulates the signed operation, and sends
nothing.

When the destination record is already current and the account has recurring sponsorship, the wallet
publishes no bootstrap and goes straight to recovering the source.

## Durable flow

A frozen source never establishes registration: it moves only funds. When the destination record is
outdated, the registration run, whose source is this version and which moves nothing, updates it
first: one queue asks for every approval of every source, the record update's first, then proves
every source, and then sends the registration run before the frozen sources, each a funds-only run
that signs no record update. When the record is current, the frozen sources run at once. A reload
reads every saved run before it resumes one: the registration run comes first, a run that needs no
user goes on in the background, and a funds-only run is never resumed alone while the registration
run it waits for waits on the user.

The migration is a saved state machine that takes at most one transaction step per pass: publish the
bootstrap, wait for the record update and the registration attestation, activate recurring
sponsorship, then send the source's funds. Once every batch is sent, the rest needs no open tab: the
wallet reconciles each batch from chain evidence, and a spent refund nullifier on L1 is the refund,
whatever its carrier transaction's receipt says. A pass the user did not start never opens a passkey
prompt: funds no saved approval covers stop the run until the user approves them with one press.
Each transaction hash is saved before submission and chain state is reconciled on every pass, so a
restart never resends a transaction whose outcome is unknown. A preparation saves its coordinates
and each batch's selection before the approval that follows, so a cancelled or refused prompt or a
reload resumes it and asks only for what is not yet approved. A plan that was never submitted is
prepared again only when the chain made it stale; any other stop keeps it. Before a user's retry
publishes a saved plan, the wallet rebuilds its proofs from the saved approvals, and closing the
dialog until then publishes nothing. After publication, a changed destination registry or controller
stops the flow before sponsorship activation. A migration starts only from the user's action and
runs under a per-account cross-tab lock. Running a completed migration again picks up funds that
reached the source after it.

The v5 source adapter keeps prepared refund proofs in memory. Its approvals are saved as a local
source's are, but after a cold restart its approval gate still stops an unsent refund before
rebuilding its proof.

## Sources

A frozen source moves only funds, through the destination's migration executor, once the record
update has settled. A source portal must escrow the destination's underlying asset; nothing is
converted. A source on another rollup moves into the profile asset whose portal escrows the same
asset: a v5 DAI source into the pinned DAI deployment, and a v5 sUSDS source into the sUSDS
deployment. Each arrival is a direct portal deposit on the destination row of the asset it moves,
recorded and claimed on that row's portal and L2 token, with no fee. The migration completes when
every batch's deposit has settled on the destination, credited or not (one recovered to Ethereum
brings nothing), and a fresh scan of the source, read at its tip, finds nothing a batch can afford.

- **No source funds:** the run moves nothing and asks for no deposit; it only updates the account's
  registration.
- **Frozen portal:** refunds of the account's frozen notes and deposits, proven in the browser,
  authorized by the account's passkey and co-signed by the source deployment's enclave. Each refund
  goes through the migration executor that the destination deployment publishes as a feature for the
  source portal: the executor deposits the refunded amount straight into the destination portal
  under the account's recipient commitment, with no SIPA and no relayer tip, and the refund's L1
  operation calls the feature's `MigrationSubsidy`, which pays the relayer. The wallet sends a
  refund only when a fresh read shows that the subsidy pays its relayer. The same L2 transaction
  announces the deposit to the account, so the deposit rail of any of its browsers finds the deposit
  by its commitment and claims it. A frozen source whose destination lists no usable feature is not
  offered: it is listed as waiting until the new version is ready, and the wallet reads the manifest
  again every 30 seconds, so the feature's arrival offers the source with no reload. This route
  serves a v5 source too. Preparing plans and proves every batch before anything is sent, one
  passkey prompt for each batch of the account's own funds. Every prompt comes before any proof: the
  passkey signs a fixed message over a batch's selection and destination before the batch is proven,
  so an approval pass builds each batch only until its approval is saved, and the proofs follow. The
  wallet saves each approval once it is signed, keyed by its challenge, so a restart or a retry
  rebuilds the proof without asking again. The refunds are sent one after another, each once the
  previous one is included, since each spends the subscription note the previous one re-inserts;
  none waits for a refund on L1. A refund whose transaction reverts or is dropped is sent again,
  byte for byte, and the refunds after it go on; one that fails on every send stops the run for the
  user once the rest are sent. Notes batch within the circuit's note limit and the portal's amount
  cap: a batch takes the covering set of notes with the smallest total, so later batches stay
  affordable, then fills its free slots with the smallest notes. A deposit is refunded alone.
  Whatever no batch can move, below the subsidy's minimum, stays on the source and does not hold up
  completion. The wallet finds deposits from chain data alone (the source rollup's `SIPA` events,
  registration SIPAs included, and the L1 `Sweep` and `Deposit` logs), and Oxide's
  `classifyDepositRefund` decides at the freeze archive which of them the portal refunds: a deposit
  claimed on L2 before the freeze refunds through its notes, one claimed after still refunds as a
  deposit. A deposit the freeze archive never absorbed refunds from the portal's own record of its
  message, which the portal accepts only from a final L1 block. Until its L1 block is final, the
  deposit is listed as waiting. A failed scan or classification leaves the migration incomplete,
  never empty. The wallet refuses a stub refund circuit
  (`pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles them) and refunds only from
  a source on the Aztec release it is built for. The account's open payment links refund too, one
  link's escrow per batch, authorized by the creator's fallback key with no prompt. The wallet finds
  them from the funding transfers the account sent on the source rollup and from this browser's link
  rows, for a link no transfer announces; a link found neither way, or one whose own material does
  not rebuild its escrow, is not refunded. A link's batch comes after any affordable deposit, since
  it asks no approval. A frozen refund ignores the claim window, and a claim made on the old network
  after the freeze is worth nothing on L1.

## Source proof systems

The included runtime serves the pinned generation. Another source generation must keep its own
pinned toolchain and artifacts, with recorded provenance, and run behind `FrozenMigrationRuntime` in
its own runtime. Its dependencies and generated files must not resolve through the destination's
`vendor/oxide` or be shared between worktrees through symlinks.

An Aztec v5 source runs in `@obsidion/generation-v5`. Its build checks out the v5 wallet commit
pinned in `packages/generation-v5/source.json` in its own worktree, builds that commit with the
Aztec v5 toolchain, and compiles a thin adapter there into a bundle with a manifest of the commits
and file digests. The web wallet serves the bundle at `generations/v5/` and imports it only when a
source node runs Aztec 5. Only plain data crosses the boundary, as `@obsidion/core/types`
`SourceGenerationModule` declares: the bundle opens its own PXE over the store this browser kept for
the v5 rollup, derives the account's v5 address, reads the `SIPA` events and refundable funds, and
proves refunds. The page signs every passkey prompt. The destination builds the `MigrationExecutor`
call of each refund itself, hands it to the bundle, and checks each refund on L1 before it
broadcasts it. The bundle proves the refund to the call it gets, and the proof binds the executor
and the sha256 of the user payload. This route pays no relayer tip, so there is no tip to check
against the refund amount. The protocol also keeps the call of the source's plain withdrawal
executor, because only the bundle knows the payload encoding of that executor. That call is for a
self-refund to an L1 address, not for a migration. The page hands the bundle the account's link rows
for the source, read for the account the scan started with, and the bundle rebuilds and refunds each
link's escrow itself. A build without the bundle cannot read a v5 rollup. The manifest records the
boundary's protocol version, and the published bundle's name holds the wallet commit, that version
and a hash of the bundle inputs, so an adapter change gets a new name.
`packages/generation-v5/pin.json` pins the bundle by the sha256 of its manifest.
`REQUIRE_SOURCE_GENERATIONS=true` makes a missing or unpinned bundle a build failure, and the page
refuses a bundle of another protocol.

## Detection

When the pinned deployment publishes `accountMetadataRegistry`, the wallet moves every source
through this flow; otherwise it keeps the intra-rollup migration. At boot it probes only source
portals selected by supported profile versions or their `previousGenerationProfile` chain for
residual funds and offers to continue an unfinished saved migration; one whose batches are all sent
finishes without asking, and so does the registration run once its record update is signed and its
bootstrap sent. That run sends what is left, which needs no prompt, in the background, one
transaction at a time and never while the user's own transaction proves, and it stops for the user
rather than prepare again or broadcast a bootstrap. Activity shows an upgrade as one row over its
refund batches, each opening the deposit it brings, and the bell reports it once, when every batch
of every run has arrived. A device that holds none of the run's records reads the same row off
chain: only a migration executor deposits under a commitment with no SIPA, and each deposit's
announcement records it on every device of the account, so its direct deposits are the batches of an
upgrade per destination portal, named for the account it pays into as a saved run is. Each deposit's
record takes the portal of the token that announced it, so it joins the right upgrade before it
lands. The bell reports such an upgrade only when its last deposit arrives while the wallet is open,
so discovering history reports nothing. For a frozen source the dialog counts the approvals as it
asks for them and closes into the bell once the last one is proven; the bell keeps a run that
stopped for the user, or that a closed tab left unsent, until it moves on. A frozen source's run,
whose later passes never open a prompt, tries a failed step again by itself, a few times with
growing waits, before it stops for the user; a closed passkey prompt, a stale plan, a needed
approval, or a stop a retry soon repeats (another account, a refund that failed on every send, or a
deposit address that no longer matches its approval) stops it at once. On a frozen portal it counts
what is still refundable, not the token balance, since a refund pays on L1 and leaves the L2 notes
in place; an incomplete scan is reported as incomplete, not empty. It offers to move a frozen source
only when a batch reaches its migration subsidy's minimum. What a run moves is quoted from chain by
the same rules, and a published refund is counted until it executes on L1. For a frozen source the
quote also gives the approvals the run asks for, one per batch of the account's own funds; its
batches pay no fee. The dialog shows the approvals, not the amount, which Home's balance already
counts. A run saves them as it starts, so a resumed run, which keeps the selections it saved, shows
the same figures. Everything else on a retired version is listed beside it with its amount: what no
batch affords, deposits in transit or waiting, open payment links, and other sources. After each
complete scan a notification names what can't move now, and opening it shows the dialog's list of
those funds and why each stays. When a complete scan finds no unfinished migration, an account whose
destination record is outdated upgrades with no deposit: the sheet counts the record update's
approval beside its frozen sources' batches, and its tag moves first. A failed balance read or scan
never leads there. Until the upgrade is done every action waits for it: sending, receiving,
depositing, withdrawing, payment links, paying a request, claiming a link and Savings moves open the
dialog titled for the action instead ("Upgrade to send"). While the check is still running, or after
it failed, an action waits too, unless the account is known to be current on this version: it was
created in this browser on this version, or a complete check here found nothing for it to upgrade. A
press made while the check runs waits in the dialog and goes ahead once nothing needs upgrading.
From a run's start until a complete scan finds nothing left to upgrade, the account holds an upgrade
lock: Home shows Main at what the upgrade will land, the balance and what retired versions hold less
the dust and waiting deposits the dialog quoted, and nothing from the new version, so no balance is
counted on both. Activity likewise counts each batch at what it will land. A run finishes only once
a balance read holds everything it imported; once the lock opens, what is left on a retired version
is no longer counted.

Unclaimed deposits from Savings moves also enter the frozen-source refund scan. The wallet reads the
source account's withdrawal recovery events. It verifies each memo's escrow, derives the deposit
salt, and checks the source account's recipient commitment. The escrow factory identifies the
destination portal for each direction. Matching L1 deposit events supply the refund inputs. The
existing refund classifier excludes deposits claimed before the freeze or refunded on L1. Discovery
does not require saved browser move records. A memo whose recipient commitment this device's master
secret does not reproduce was written with another key: its deposits are counted and shown as
unmovable from this device, and the rest of the source still scans. A failed lookup leaves the
source scan incomplete.

## Withdrawal instead of upgrade

While a frozen source holds refundable funds and no upgrade run holds them, Withdraw refunds all of
them to the user's own L1 address. The withdrawal uses the upgrade's source runtime and saved
approvals, with no relayer tip, and needs no migration route on the destination. The user's L1
wallet is the recipient and tip recipient, and it submits each batch to the source portal and pays
its gas. An account that has not upgraded has no sponsorship on the destination, so it cannot
broadcast there. Deposits waiting for a final L1 block and notes above the portal's cap stay on the
source.

## History from a retired rollup

Each rollup has its own wallet database in the browser, so a cutover to another rollup opens an
empty activity list. At boot, once per account and after the residual probe has read the rows as
they were, the wallet reads the account's part of every other rollup's database this browser kept
and carries it into the active one: its transaction rows, its deposit and withdrawal records that
settled there, and those withdrawals' Savings moves (`importHistoricActivity`). A row already held
by hash, or a link row by link, is skipped. An imported Savings move is marked `retired`, and its
record replaces a move this rollup adopted from the burn alone. A retired move that was neither
claimed nor recovered did not finish before its rollup closed, so its funds stay there. A Withdraw
refund names the Inbox leaf index and amount of each deposit it returns, and the v5 generation
reports them too. Once the refund runs on L1, the retired move with that deposit is marked
recovered. A leaf index names a deposit only within one rollup's Inbox, so the amount must match
too. Nothing on this rollup can finish a retired rollup's row, so an unfinished one lands failed
with that reason and loses its queue handle, and a deposit or withdrawal still moving there stays,
for the upgrade to report. Every record keeps its network stamp, or takes the network the account
scanned in that database, so this network's reorg and claim reconcilers leave it alone; a settled
deposit or withdrawal whose network cannot be told stays too. A database another tab holds fails the
read and leaves no marker, so the next boot tries again. Only this browser's databases are read: a
new device gets nothing from here. For a frozen source of another generation, the probe's session
rebuilds the same database from chain (`SourceGenerationSession.history`): the source wallet's own
sync, as it runs on boot, files the account's transfers, payment links, withdrawals and deposits
into a store of its own, and the wallet imports that store as one more retired database, under a
marker of its own per network and token. A sync that reads short leaves no marker. A frozen refund
pays a link's escrow out on L1 and leaves its L2 note unspent, so the source's link rescan reads it
as open. An open link funded inside the freeze archive keeps a refundable note until L1 refunds it,
so the session reads one whose escrow Oxide finds no refundable note in as refunded
(`SourceGenerationSession.refundedLinks`). The replay marks those links migrated as it files them,
and every probe, once both imports are in, marks the source's open links in the active store the
same way, so a link the upgrade refunds later, or one carried over from this browser's database,
reads migrated too. This is what a new device gets, as long as the source node still serves the
history.

## Another rollup

A retired deployment on another rollup is selected by a supported version in the active profile or
its `previousGenerationProfile` chain; that version supplies the source node, unless the build names
a v5 archive node or the user saved an old-network node in the endpoint editor, each of which stands
in for every such version ([custom endpoints](../web-wallet/custom-endpoints.md)). The deployment is
read from the active manifest, or from the version's own manifest when that is another one, as for
an earlier Aztec generation. On the same Aztec major version as the active node, the wallet opens a
second PXE on the source node, over the store this browser kept for that rollup (a custom source
node gets its own store, as a custom active node does), and reads and refunds the source there; on
another major version, the source generation's bundle does, with that version's artifact manifest,
so a payment link escrow created under a class the version later replaced still rebuilds and
refunds. The destination stays on the active wallet. Only a frozen source migrates across rollups,
since a live withdrawal needs the destination's rollup. Before a source of another generation
freezes, the wallet shows only its balance, as funds that move once it freezes, and checks its
portal's freeze every 30 seconds; the freeze turns it into a frozen source the wallet offers to
move. A deployment on a rollup with no node in the profile is not detected, though its account can
still sign in. On another generation's rollup the account has another address, so sign-in checks a
name record there against the address that generation derives.

## Limits

A record update that failed or was replaced stops the run; recovering it needs an operator to notify
the account's name again, which the wallet does not drive. The record update is the account's only
user operation while adding a backup passkey stays off: that rotation is another user operation on
the same nonce and writes the same record, so it must take turns with the record update before it
ships.

The wallet encodes only the current record schema, so a destination registry with another layout is
not supported. Settlement is tested between rollups of one Aztec version, and from Oxide's v5
release on Aztec 5.2.0 to a v6 destination. The v5 test refunds deposits only: frozen v5 notes and
sUSDS portals are not yet tested. Compatibility with other historical releases is tracked in
[ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

## Tests

`pnpm test:e2e:metadata-bootstrap` and `pnpm test:e2e:metadata-settlement` in `packages/front-core`
run against `aztec start --local-network` and Oxide's relayer, after `pnpm build-contracts` and
`pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. `metadataSettlement.e2e.ts`
describes the settlement modes. Its `v5-frozen` mode runs Oxide's pinned v5 source runner from
`vendor/oxide/migration/sources.json` and the v5 bundle in a headless browser. It downloads the
runner from Oxide's private `migration-sources` release through the GitHub REST API, so it needs
`GH_TOKEN` or `GITHUB_TOKEN` with access to that release. It also needs Playwright's Chromium
(`pnpm exec playwright install chromium-headless-shell` in `packages/front-core`).
