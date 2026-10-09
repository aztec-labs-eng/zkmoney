---
title: Invites and past-user backend — port into account-service, or keep the campaign API
description: >-
  Decision note for ZKM-1396: which backend serves the wallet's "Invite a friend" and "Used
  zk.money before" free-tag routes
status: decided — Option A
---

# Invites and past-user backend

**Decision (Joe Andrews, handoff author):** port invites and the past-user check into account-service (Option A), migrate the campaign's invite and claim rows once, then delete the campaign backend. The campaign API does not stay as a second backend (Option B). ZKM-1466, ZKM-1467 and ZKM-1468 carry the migration, the decoupling and the deletion.

Without either option, a person on the wallet's choose-your-name sheet cannot take the two free routes, "Invite a friend" (frames 4b–4d) and "Used zk.money before" (frame 12). The wallet has no backend that accepts them. The campaign API has both features, but each route needs a campaign sign-in session that the wallet will never have.

**The deciding difference.** Option B is not "re-authenticate four routes". Every campaign table these routes write keys on a campaign account row, and a person who signs up in the wallet has none. Option B must therefore create campaign accounts for wallet users and carry each free tag across two databases with a best-effort retry. It must also move the prover, the circuit artifact and the 11 MB leaf file into the wallet, which Option A also does. Option B saves the server-side circuit rebuild and a one-off data migration. In exchange, it keeps a second backend, a second database and a second identity model with no removal date. At about 20K users at launch, the one-off cost is the smaller cost.

## What exists today

All claims are verified against the code unless the line says *inferred* or *assumed*.

| Fact | Evidence |
| --- | --- |
| Invite and eligibility routes need a better-auth session (`requireUserId`). | `packages/launch-campaign-web/src/api/app.ts:293-297`, `:541-671` |
| Every campaign request needs the CloudFront origin stamp. | `app.ts:259-264` |
| Only two routes accept a wallet call signed by the wallet's signup key, and both look the key up in `walletAddress` and return 404 for an unknown key. | `app.ts:685-697`, `:825-841`; `src/api/admissionVerify.ts:46-68` |
| `invite_link.user_id`, `invite_referral.invited_user_id` and `eligibility_claim.user_id` all reference `user.id`. | `migrations/postgres/0006_invite_links.sql`, `0003_eligibility_claims.sql` |
| A campaign `user` row needs a unique non-null email; SIWE synthesizes one. | `migrations/postgres/0001_init.sql`; `src/api/auth.ts:76-80`, `:175` |
| The campaign credits an inviter when the invitee reserves a tag through the campaign's reserve proxy. The wallet reserves names directly at account-service, so this credit path never fires for a wallet signup. | `src/api/reservations.ts:30-68`; `packages/front-core/src/oxide/accountServiceClient.ts:387-418` |
| One credited friend earns the free tag. | `lib/rewards/constants.ts:41` |
| The campaign pushes an earned tag to account-service through `POST /domain/entitlements` with a shared bearer token. The push is best-effort and retries only on the person's next campaign request. | `src/api/app.ts:305-331`; `src/api/registration.ts:425-455`; `packages/backend/account-service/src/services/domain/router.ts:188-206` |
| account-service has no invite or eligibility tables. Its only proof-backed entitlement write is the golden ticket, which burns a nullifier and inserts `entitlements` in one transaction. | `account-service/src/db/migrations/018_entitlements.sql`, `021_golden_tickets.sql`; `src/stores/PgGoldenTicketStore.ts:52-84` |
| The golden-ticket route authenticates with the signup-key signature, binds the proof to the signer through a public `owner` input, and verifies against a VK pinned in core. | `router.ts:131-180`; `src/goldenTicket/verifier.ts:63-79`; `packages/contracts/circuits/golden_ticket/src/main.nr:26,59-60` |
| The eligibility circuit binds no redeemer, is built with plain nargo `1.0.0-beta.20`, and is verified with bb.js `5.0.0-nightly.20260324` against a key derived at run time from the bytecode. The wallet and account-service use bb.js `v5.2.0`. | `circuits/eligibility/README.md`; `packages/launch-campaign-web/package.json:47-49`; `lib/eligibility/prover/backend.ts`; `packages/web-wallet/package.json:42`; `account-service/package.json:20` |
| The eligibility nullifier is `Poseidon2(DOMAIN_SEPARATOR, signature)` over a fixed message. A new public input does not change it; a new message invalidates every old nullifier. | `circuits/eligibility/README.md`; `lib/eligibility/constants.ts:23-30` |
| `build_contracts.sh` compiles every circuit under `packages/contracts/circuits` with `aztec-nargo`, and fails the build when a VK-pinned circuit does not compile or re-pin. | `scripts/build_contracts.sh:165-170`, `:276-289` |
| The browser downloads the packed leaf hashes (349k leaves, about 11 MB) from the campaign site's own static build output. The 15 MB address list it is built from is tracked in git. | `lib/eligibility/anchor.ts:7-10`; `scripts/lib/eligibility-artifact.ts:1-9`; `lib/eligibility/data/zkmoney-addresses.txt` |
| The account-service WAF exempts one route, `/domain/golden-ticket`, from the 8 KiB body ceiling, by regex. The exception at `waf.tf:130` belongs to the staging previews ACL, not to account-service. | `iac/modules/app-tier/waf.tf:32-37`, `:112-132`; `iac/modules/lib/waf-managed/variables.tf:74-92` |
| The account-service WAF trusts the campaign's NAT address, and the `zkmoney-app` plan fails when the campaign VPC or NAT gateway is absent. | `iac/modules/app-tier/waf.tf:18-23`; `iac/zkmoney-app/environment.tf:33-48`, `:100-102` |
| `@obsidion/contracts` is in the public export, and the export copies every tracked file under a selected package root. `launch-campaign-web` is not exported. | `public-export/manifest.json:15-28`; `public-export/build.mjs:147-148` |
| ZKM-1402 turns `launch.zk.money` into a redirect to the wallet. | Linear ZKM-1402 |

The last two rows apply to both options. When the campaign site becomes a redirect, nothing serves the leaf file. The wallet must host it and run the prover in either option.

## Option A — port into account-service (recommended)

### Interfaces

| Change | Detail |
| --- | --- |
| New tables | `invite_codes (code PK, subject, source_type, created_at)`, `referrals (invitee_subject PK, code, inviter_subject, credited_at)`, `eligibility_claims (category, nullifier, subject NULL, merkle_root, created_at, PK (category, nullifier))`. Identity is the lowercased signup-key address, as in `golden_tickets` and `entitlements`. |
| New routes, all behind `requireCredential` with the signup-key signature | `POST /domain/invites/mine` (create or read the caller's codes and credited count), `POST /domain/invites/attribute` (the invitee names the code once, at signup), `POST /domain/eligibility/claim` (verify, burn, grant in one transaction), `POST /domain/eligibility/claims` (the caller's claimed categories). |
| Not added | A root route. The root is pinned in core beside the VK, so the wallet and the verifier cannot disagree. |
| Changed | `entitlements` receives direct inserts from the two new grant paths, as `PgGoldenTicketStore.redeem` does. |
| Moved | `circuits/eligibility` moves to `packages/contracts/circuits/eligibility`. It gains a public `owner` input bound like the golden ticket's, which changes the bytecode and the VK but not the nullifier. The VK is pinned as `ELIGIBILITY_VK_BASE64` in `@obsidion/core/constants` by a generator under `build_contracts.sh`. Prover and verifier both use bb.js `v5.2.0`. |
| WAF | `large_body_route.uri_regex` at `waf.tf:36` becomes `^/domain/(golden-ticket\|eligibility/claim)$`. |
| Public export | The circuit source becomes public with `@obsidion/contracts`. The 15 MB address list and the generated 11 MB leaf file must not move under any exported package root. They stay in a private, unexported location. The wallet build fetches the leaf file from private storage, and only the root and VK enter core. |
| Deleted at the end | `POST /domain/entitlements` and its token; the campaign package, its terraform and its workflows (see removal cost). |

### Removal cost

Option A ends with a deletion. The deletion removes:

- `packages/launch-campaign-web`: 345 tracked files, about 39,000 lines of source, 23 SQL migrations.
- `iac/launch-campaign`: 19 `.tf` files, 3,644 lines, 129 resources. These include 4 Lambdas (API, authorizer, push worker, facts forwarder), an HTTP API, Postgres 17 (Multi-AZ `db.m7g.xlarge` in prod) with RDS Proxy, a bastion, and a VPC with a NAT gateway. They also include 4 CloudFront distributions, the campaign WAF, 2 schedules, 3 SQS queues, 2 S3 buckets and 2 IAM users with static keys.
- 8 campaign-only workflows, plus edits to 6 shared workflows that name the campaign (`ci`, `ci-infra`, `ci-postgres`, `cleanup-preview-app`, `deploy-prod-release`, `deploy-desktop-download-web`).
- `POST /domain/entitlements`, `ACCOUNT_ENTITLEMENTS_TOKEN`, the campaign-NAT lookup in `iac/zkmoney-app/environment.tf:33-48` and the WAF proxy trust at `waf.tf:18-23`.

The NAT lookup and the proxy trust must go before the campaign stack. If the stack goes first, the `zkmoney-app` plan fails.

### Failure modes

| Failure | Effect | Control |
| --- | --- | --- |
| The wallet ships a circuit artifact that does not match the pinned VK. | Every past-user claim fails with an invalid-proof error. | The build fails on a stale pin (`build_contracts.sh:276-289`). A test proves in the browser stack and verifies on the server (ZKM-1463). |
| The rebuilt tree root differs from the campaign root. | Campaign nullifiers no longer block a second claim, or old proofs fail. | A parity test compares the rebuilt root and one fixture nullifier with the campaign's committed values before the campaign is deleted. |
| A proof body exceeds 8 KiB and the WAF regex was not widened. | The edge returns 403 and the claim never reaches the service. | The WAF layer merges before the wallet layer exposes the route. |
| bb.js verification is slow in the shared account-service process. | Other routes wait while a proof verifies. | *Inferred* to be acceptable, because golden-ticket verification already runs there. A burned-nullifier check runs before verification, and the route has its own rate limit, as in the campaign (`app.ts:598-602`). |
| A campaign user has no `walletAddress` row (early X sign-in accounts, `auth.ts:32-33`). | Their invite codes and credits cannot be keyed to a signup key. | The migration copies their nullifiers with `subject NULL`, so the past-user proof cannot be reused, and reports the count of dropped codes. *Assumed* to be small. Cheapest check: one count query on the campaign database. If it is large, add a claim-by-signature step for those codes. |

### Migration and rollback

Prerequisites: the account-service tables and the claim route are deployed, and the campaign API is read-only for invites and claims.

1. Take an RDS snapshot of the campaign database. Rollback for every later step: drop the copied rows; the campaign database is unchanged.
2. Run the copy in dry-run mode. It reports, per table, the rows it can key through `walletAddress` (primary first, as `subjectAddress` does at `campaignStatus.ts:85-93`) and the rows it cannot. Do not continue until the counts match the campaign's own totals.
3. Copy `eligibility_claim` → `eligibility_claims`, every row, keyed or not. Copy `invite_link` → `invite_codes` with the same codes, so links already shared keep working. Copy `invite_referral` → `referrals`, with `credited_at` from `reserved_at`.
4. Backfill `entitlements` for each person whose campaign state reaches a camp (`resolveCamp`, `campaignStatus.ts:30-38`) but whose `entitlement_camp` is null, which means the push never landed. The insert does nothing on a conflict, so a rerun is safe.
5. Keep the campaign stack and the snapshot until the wallet routes have run in production for two weeks; then delete. After the deletion, the only rollback is to restore the snapshot into a new instance.

The legacy row reaches a terminal state: a credited referral or a burned nullifier becomes an `entitlements` row, and a pending referral waits for the trigger that ZKM-1393 chooses.

### PR stack, in order

1. Invite codes and referrals: migration, store, the two invite routes, pg tests (ZKM-1458).
2. Eligibility circuit moved under `packages/contracts/circuits`, owner binding, VK and root pinned in core, parity test against the campaign root (ZKM-1463).
3. WAF regex widened for the claim route (`iac/modules/app-tier/waf.tf`).
4. Past-user claim route: verify, burn, grant in one transaction, rate limit, pg tests (ZKM-1464).
5. Referral credit trigger, as ZKM-1393 decides.
6. Wallet sheets for both routes, the prover, and leaf-file hosting (ZKM-1456, ZKM-1457).
7. One-off data migration script with its dry run, in `packages/tooling` (ZKM-1466).
8. Remove the campaign-NAT lookup and proxy trust from `zkmoney-app`, and `/domain/entitlements` (ZKM-1467).
9. Campaign deletion: package, terraform, workflows (ZKM-1468).

## Option B — keep the campaign API

### Interfaces

| Change | Detail |
| --- | --- |
| Changed routes | `/api/invites/mine`, `/api/eligibility/claim`, `/api/eligibility/claims` accept the signup-key signature in place of the session, like `/api/admission/verify`, with CORS open for the wallet origin. |
| New route | An attribute-at-signup route that records the invitee's code. |
| New identity path | A wallet signup has no campaign `user` row, so the signed routes must create one: a better-auth `user` with a synthesized email and a `walletAddress` row, outside better-auth's own sign-in. The current signed routes return 404 for this person (`admissionVerify.ts:65`). |
| New credit path | The campaign credits on its own reserve proxy, which wallet signups do not use. The ZKM-1393 trigger must report to the campaign, then the campaign pushes to `/domain/entitlements`. |
| Edge | The CloudFront distribution must keep `/api/*` reachable with the origin stamp while ZKM-1402 redirects the rest of `launch.zk.money`. |
| bb.js | The wallet proves with bb.js `v5.2.0`. Either the campaign verifier moves off the nightly, or the wallet bundles a second bb.js. *Assumed:* the nightly and `v5.2.0` produce compatible UltraHonk proofs for this circuit. Cheapest check: verify a `v5.2.0` browser proof with the campaign verifier. If false, Option B needs a circuit and verifier upgrade too. |
| Unchanged | The circuit stays in the campaign package with a run-time VK; no data migration. |

### Removal cost

Nothing is removed. Option B keeps everything in the Option A deletion list with no end date. That includes the 129 terraform resources, the Multi-AZ prod database, the NAT gateway, 8 workflows, better-auth, the facts forwarder, the origin-stamp secret, `/domain/entitlements` and its token. It also keeps the `zkmoney-app` dependency on the campaign NAT. A later deletion still pays the full Option A migration, with more rows.

### Failure modes

| Failure | Effect |
| --- | --- |
| The `/domain/entitlements` push fails after the campaign records the grant. | The wallet asks `/domain/sign` for a name and gets the full price, although the person earned a free tag. The campaign retries only when the wallet next calls a campaign route (`app.ts:305-331`). |
| The created campaign account collides with an existing SIWE account for the same key. | Two campaign users for one person split their codes and claims. Needs a lookup-before-create rule and a test. |
| The origin-stamp secret rotates or the CloudFront carve-out is lost in the ZKM-1402 redirect. | Every wallet invite and claim call returns 403. |
| bb.js mismatch between the wallet prover and the campaign verifier. | Every past-user claim fails. |
| The campaign stack is under-maintained after launch. | Security patches, secret rotation and cost for a service that serves two buttons. |

### Migration and rollback

No data migration. Each layer reverts with its PR. A revert of layer 1 leaves the campaign accounts it created for wallet users; they are inert without the signed routes. The campaign keeps owning the rows.

### PR stack, in order

1. Campaign: signed-route auth, wallet-user creation, attribute route, CORS, tests.
2. Campaign: bb.js alignment with the wallet, owner binding (ZKM-1463 still applies).
3. Terraform: CloudFront path carve-out for `/api/*` beside the ZKM-1402 redirect.
4. Referral credit trigger, as ZKM-1393 decides, forwarded to the campaign.
5. Wallet sheets for both routes, the prover, and leaf-file hosting.

## Comparison

| | Option A | Option B |
| --- | --- | --- |
| PRs before both wallet routes work | 6 | 5 |
| PRs after that | 3 (migration, decoupling, deletion) | 0 |
| One-off server work | Circuit rebuild and VK pin; data migration | Wallet-user account creation; bb.js alignment in the campaign |
| Identity models after the change | One: the signup-key address | Two: better-auth `user.id` and the signup-key address, joined by `walletAddress` |
| Free-tag grant | One transaction in one database | Two databases, best-effort push |
| Backends to run, patch and pay for | One | Two, indefinitely |
| Leaf file, prover, bb.js alignment in the wallet | Needed | Needed |

Option B makes both wallet routes work with one PR fewer and no migration. It does not avoid new identity work, it does not avoid the wallet-side prover work, and it leaves every campaign cost in place.

## Referral credit trigger

Both options adopt the trigger, the verification and the anti-abuse rule that ZKM-1393 decides. This note does not decide them. The trigger lands in account-service under Option A and is forwarded to the campaign under Option B.

## Open items

- Whether a campaign user with no `walletAddress` row keeps their invite codes. The answer depends on the count query in the Option A failure table.
- Where the wallet build gets the leaf file without the address list entering the public export.
