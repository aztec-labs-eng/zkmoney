---
title: Referral credit on the invitee's first deposit
description: >-
  How the backend learns that an invited friend made their first deposit, how it verifies that
  deposit, and the rules that stop a person from farming free tags
status: Proposal (ZKM-1393). Feeds ZKM-1456 and ZKM-1459. Not implemented.
---

# Referral credit on the invitee's first deposit

The wallet promises an inviter a free tag "when a friend makes their first deposit", but no server sees that deposit, so the promise cannot be kept. The decision: the backend that owns referrals checks the chain itself every 5 minutes, and credits the inviter when the invited friend's account holds a name that the friend paid the standard fee for. That name exists only after the friend's first deposit was paid in. The decision owner is the owner of ZKM-1456 (invites). That owner must also accept one copy change: the bell does not name the friend, so frame 12's "@sam deposited" becomes "A friend you invited made their first deposit".

## Answers

| Question | Answer |
| --- | --- |
| 1. Which trigger | Option 1, the backend's own L1 check, built as a poll of each pending referral's `nameOf`, not as an event subscription. It runs in whichever service owns the referral table. |
| 2. Must the inviter deposit first | No. A credit costs nothing until the inviter registers a name, and the free-tag cap applies at that moment. |
| 3. One invitee, two inviters, and a reused code | No. An invitee has one referral row. The first signed attribution stands while it is pending, and a later code does nothing. A code works for many invitees, but it earns the inviter one entitlement only. |
| 4. Retention of pending referrals | 30 days from attribution, then the pass deletes the row. Credited rows stay and keep only a keyed digest of the invitee. |
| 5. What the bell producer polls | A referral-status route that the inviter's wallet calls, signed by its bootstrap key. Polls happen on unlock, on tab show, and every 5 minutes while the tab is visible and a referral is pending. |

## What "first deposit" means

The first deposit is the registration deposit. Registration and deposit happen in one L1 transaction, so a registered name proves that the deposit was swept:

- `SIPABase.sweep` calls `RegistrationSIPA._execute`, which calls `RegistrationController.register` before the funds route to the portal (`vendor/oxide/l1-contracts/src/periphery/SIPABase.sol:87-99`, `RegistrationSIPA.sol:26-35`). If the registration reverts, the sweep reverts.
- `_checkPayment` requires a balance of at least `minDeposit + fee` (`RegistrationController.sol:236-253`).
- Only the controller can call `NameRegistry.claimName`. It sets `nameOf[owner]` from zero to the name hash, and `changeName` replaces one nonzero value with another. No function sets it back to zero (`NameRegistry.sol:22,62-93`).

So `nameOf(account) != 0` is a permanent fact: this account made its registration deposit.

The invitee's account is known before it exists. It is the CREATE2 address of the invitee's bootstrap key, which `predictAccountAddressLocally(accountFactory, bootstrap)` gives (`packages/backend/account-service/src/services/domain/domain_service.ts:122-127`). The registration checks the same derivation (`RegistrationController.sol`, `_verifyConsent`: `ACCOUNT_FACTORY.deploy(bootstrap) == owner`).

## The trigger

| Option | Who starts the check | Cost and failure |
| --- | --- | --- |
| 1. L1 check by the backend | The backend, on a timer | One `eth_call` per pending referral per pass. No client code. |
| 2. Signed report from the invitee's wallet after `registration_deposit_swept` | The invitee's wallet | The server must still read `nameOf` to verify the report. The credit is lost when the invitee's device does not report. |
| 3. Credit on reservation, with changed copy | Nobody checks a deposit | A reservation costs nothing, so each fake invitee is free. |

**Option 1 is the choice.** It differs from option 2 in one place only: who starts the check. The verification is the same `nameOf` read, so the report adds a client protocol and fixes nothing. In option 2, the person who gains (the inviter) depends on software run by a person who gains nothing (the invitee). The report needs an unlocked session, because only that session holds the bootstrap key. The reminder stop, which uses this pattern, needed a durable 30-day retry store for that reason (`packages/front-core/src/core/services/registration/CampaignClaimNotices.ts:1-17`). A cleared browser or a lost device still loses the credit, and the inviter cannot recover it.

Option 3 fails on cost. The wallet keys invitees by bootstrap address, and a person can make a bootstrap key for free. With credit on reservation, a person can earn a free tag for every key they make, until the shared free-tag cap is empty (`packages/backend/account-service/src/stores/PgNamePolicyStore.ts:452,577-582`).

**Poll, not subscription.** The backend already knows which accounts to watch: one per pending referral. A state read of `nameOf` gives the answer directly. A subscription to `NameClaimed` needs a block cursor, gap recovery and reorg handling, and it would also process every rename (`NameClaimed` fires on `changeName` too, `NameRegistry.sol:108`). No backend service has a log reader today. account-service makes only point reads.

## The registration check

Both attribution and the pass ask one question about an invitee: is the account registered, and did the registration use a reduced schedule? One function answers it, for a batch of bootstrap addresses:

1. Predict each account with `predictAccount`.
2. Read `nameOf` for each account, in one batch.
3. For each nonzero name hash, read `reduced` from the terms ledger (`terms_grants`, one row per name, `packages/backend/account-service/src/db/migrations/017_terms_grants.sql:1-6`). The earned schedule and the golden-ticket schedule both write `reduced = true` (`domain_service.ts:452-458`, `PgNamePolicyStore.ts:452-454,464-470`). No row means the registration used the contract's own schedule, which is not reduced.

The account factory, the L1 reader and the terms ledger all live in account-service, so account-service owns this function. Under the account-service host, the referral code calls it directly. Under the campaign host, account-service exposes it as a batch route with a shared token, like `POST /domain/entitlements` (`packages/backend/account-service/src/services/domain/router.ts:183-205`). The campaign then needs no L1 RPC and no `@oxide/*` dependency.

## Verification

The invite link lands on the wallet origin under both hosts (ZKM-1456), and the wallet keeps the code. The campaign's landing cannot hand the code over, because it stores the code in an `HttpOnly` cookie on the campaign origin (`packages/launch-campaign-web/src/api/app.ts:883-890`). The invitee's wallet sends it once, after wallet creation. At attribution:

1. Verify the invitee's bootstrap-key signature with the host's gate: account-service's `requireCredential` gate (`router.ts:286-294`) or the campaign's timestamped personal-sign (`packages/launch-campaign-web/src/api/tagClaimed.ts:45-59`).
2. Refuse when the code's owner is the invitee.
3. Refuse when the invitee already has a referral row.
4. Refuse when the registration check says the account is registered. An existing user is not a new friend.
5. Store a pending row: the inviter subject, the invitee digest, the invitee's bootstrap address, and the attribution time.

At each pass (every 5 minutes):

1. Run the registration check for every pending row.
2. For each registered invitee, apply the anti-abuse rules below. Then mark the row credited with one conditional update (`where credited_at is null`), the `confirmReferral` pattern (`packages/launch-campaign-web/src/api/invites.ts:201-206`). Delete the row if a rule refuses it.
3. When the credit is the inviter's first (`FRIENDS_FOR_FREE_TAG = 1`, `packages/launch-campaign-web/lib/rewards/constants.ts:41`), grant the entitlement: subject = inviter bootstrap address, camp = `invites`. Entitlements are add-only, and the first camp stands (`packages/backend/account-service/src/db/migrations/018_entitlements.sql:6-7`, `PgNamePolicyStore.ts:292`).
4. Delete pending rows older than 30 days.

## Anti-abuse rules

Each rule names its mechanism and the test that proves it.

1. **One invitee has one referral, credited once.** Mechanism: a unique key on the invitee digest, and the conditional credit update. Test: a second attribution with another code does not change the row. A second pass after the credit writes nothing.
2. **Only a new user can be an invitee.** Mechanism: attribution step 4. Test: an attribution for a registered account is refused.
3. **No self-referral with the same key.** Mechanism: attribution step 2. Test: a key that attributes its own code is refused.
4. **Nobody can attribute another person's key.** Mechanism: the invitee's signature (attribution step 1). Test: an attribution with a signature from another key is refused.
5. **Only a standard-fee registration credits.** An invitee who registered on a reduced schedule (an invites tag, a past-user tag or a golden ticket) does not credit their inviter. Without this rule, one entitlement buys two reduced-fee tags: the holder makes a second key, attributes the first key to it, and registers both at the reduced fee. A chain of fake accounts also gets reduced-fee names from one standard-fee deposit. Mechanism: the `reduced` flag from the registration check. Test: an invitee registered under a reduced schedule of each kind credits nothing.

Accepted risk: **self-referral with a second key.** Nothing can detect it. Rule 5 makes it unprofitable: the second account must pay the standard fee F (`ACCOUNT_REGISTRATION_FEE`) to save the inviter F − s, where s is the earned fee (`ACCOUNT_REGISTRATION_EARNED_FEE`, default the sweep fee, `packages/backend/account-service/src/config.ts:384-390`). The fake costs more than it saves. The shared cap bounds the total.

Accepted risk: **a standard-fee deposit can lose its credit.** The terms ledger is keyed by name, and a reduced row stays reduced for that name (`PgNamePolicyStore.ts:431-436`). If the invitee holds a reduced row but registers without terms, the contract charges its own fee (`RegistrationController.sol:242-244`), and the pass still refuses the credit. Rule 2 then blocks a new attribution, so the loss is permanent. This is the safe side: the check fails closed.

Accepted risk: **the check reads the latest block.** `readNameOf` takes no block tag. If a reorg removes a registration and the sweep never lands again, the inviter keeps one credit for a deposit that did not happen. The loss is at most one fee waiver, inside the cap. Upstream limitation: `readNameOf` passes no block tag (aztec-labs-eng/oxide, `yarn-project/l1-contracts/src/name_registry.ts:66-73`). The fix adds an optional block tag in the upstream read helper and repins. Until then the risk stays as stated.

## Sequence

```mermaid
sequenceDiagram
  participant IW as Inviter wallet
  participant FW as Invitee wallet
  participant RB as Referral backend
  participant AS as account-service
  participant L1 as Ethereum L1

  Note over RB,AS: Calls between RB and AS are local when the referral backend is account-service
  IW->>RB: Get invite code, signed by inviter bootstrap key
  Note over IW,FW: Inviter shares the link and the invitee opens it
  FW->>RB: Attribute code, signed by invitee bootstrap key
  RB->>AS: Registration check for the invitee
  AS->>L1: nameOf of the predicted account
  Note over RB: Refuse when registered, self, or already attributed
  RB->>RB: Store pending referral
  FW->>L1: First deposit to the registration deposit address
  Note over L1: The relayer sweep registers the name in the same transaction
  loop Every 5 minutes
    RB->>AS: Registration check for all pending invitees
    AS->>L1: nameOf for each predicted account
    AS-->>RB: Registered and reduced flags
  end
  Note over RB: Registered, and not on a reduced schedule
  RB->>RB: Mark the referral credited, once
  RB->>AS: Grant entitlement, subject inviter, camp invites
  IW->>RB: Referral status, signed by inviter bootstrap key
  RB-->>IW: Credit ids, credit times, pending count
  IW->>IW: One bell notice per credit id
  IW->>AS: Sign terms for the chosen name
  AS-->>IW: Reduced terms while the cap has room
```

## Retention

- **Pending row:** delete it 30 days after attribution. The 30 days are about four times the 7-day name hold (`packages/backend/account-service/src/config.ts:66`), so a friend whose hold lapsed and who reserved again still credits. The limit keeps the poll set small and keeps the link between two wallets for a bounded time. After deletion, only the invitee can attribute their key again, because attribution needs their signature.
- **Credited row:** keep it. It is the record of the entitlement and the key for rule 1. Clear the invitee's bootstrap address at credit time, and keep only the keyed digest. This is the `IdentityHasher` pattern (`packages/backend/account-service/src/stores/identityHash.ts`), because the row links two wallets.
- **Refused row** (rule 5): delete it at the pass. Rule 2 blocks a new attribution for that registered account.

## Current campaign rows

The campaign credits referrals on reservation today (`packages/launch-campaign-web/src/api/reservations.ts:66`). Its rows move to this design as follows:

- **Credited rows** (`invite_referral.reserved_at` set) stand. Some of their entitlements were never pushed: `syncEntitlement` runs only on the inviter's next action, and only when the inviter has a bootstrap address (`packages/launch-campaign-web/src/api/app.ts:305-322`). The cut-over grants the entitlement for every credited inviter with a null `entitlement_camp` and a bootstrap address. Test: a legacy credited inviter with no entitlement row ends with one.
- **The reservation credit** goes in the same change that adds the deposit trigger: remove the `confirmReferral` call from `recordReservation`. If it stays, a free reservation still credits.
- **Pending rows** (`reserved_at` null) become pending rows keyed by the invitee's primary bootstrap address (the `subjectAddress` lookup, `packages/launch-campaign-web/src/api/campaignStatus.ts:84-92`). Their 30 days start at the cut-over. Delete a row whose invitee has no bootstrap address. Test: a migrated pending row reaches credited, refused or expired.
- **Under the campaign host**, `resolveCamp` (`campaignStatus.ts:30-38`) counts both the legacy reservation credits and the new deposit credits.

## The bell

The wallet's notification store has no server feed. Producers watch local stores only (`packages/front-core/src/core/services/notifications/AppNotificationStore.ts`, `packages/web-wallet/src/features/notifications/NotificationsMount.tsx:38-69`). The bell needs:

- **Route:** the referral-status route on the referral backend, behind the same bootstrap-key gate as attribution. The answer gives the credit ids, the credit times, the pending count, and whether the inviter earned the tag. Only the inviter can read it, because it shows when their friends deposited.
- **Producer:** a front-core producer, because it is HTTP plus a data transform with no contract calls. Register it in `NotificationsMount`. It runs only in an unlocked session, because only that session holds the bootstrap key. Each credit id mints one notice with `sourceId` = the credit id. The store keeps dismissed rows, so a replay cannot mint the notice again (`AppNotificationStore.ts:83`).
- **Cadence:** poll on unlock and on tab show. While the tab is visible and the last answer had a pending referral, poll every 5 minutes, the pass interval. With that cadence, a credit reaches the bell within about two pass intervals of the registration.
- **Privacy rule:** the referral backend does not store or return the invitee's plaintext tag. The friend never agreed to show their tag to the inviter, and the chain gives the backend a name hash only (`NameRegistry.sol:11,22`). So the bell does not name the friend.
- **Cap:** "Your own tag is free" is true only while the free-tag cap has room. An entitlement holds no cap slot. The slot is taken when the inviter's terms are signed (`PgNamePolicyStore.ts:452`). The sheet shows the price from the signed terms, so a full cap shows the standard price.

## Host neutrality (ZKM-1396)

The rules, the registration check, the routes and the row fields stay the same under both ZKM-1396 options. Only the host's plumbing changes:

| Need | account-service host | Campaign API host |
| --- | --- | --- |
| Registration check | A local call | A shared-token batch route on account-service |
| Wallet auth for attribution and status | `requireCredential` (`router.ts:286-294`) | Timestamped personal-sign (`tagClaimed.ts:45-59`), CORS-open like `/api/admission/verify` (`app.ts:685-697`) |
| 5-minute pass | A new timer, like the 10-minute retention timer (`packages/backend/account-service/app.ts:52,262-266`) | A scheduled Lambda, like the reminders at `rate(5 minutes)` (`iac/launch-campaign/reminders.tf:8`) |
| Entitlement write | A local insert into `entitlements` in the credit transaction | `POST /domain/entitlements` with the `syncEntitlement` retry stamp (`packages/launch-campaign-web/src/api/app.ts:305-330`) |
| Referral table | A new table | A migration of `invite_referral` (`migrations/postgres/0006_invite_links.sql`) to bootstrap-address keys |

ZKM-1429 asks for one PostHog event per referral credit. The credit time in this note is the time of that event.

## Evidence labels

| Claim | Label |
| --- | --- |
| Registration and the first deposit happen in one transaction, and no user path clears `nameOf` | Verified at the vendored Oxide pin `37b9dac` |
| A registered name always means a swept deposit | Assumed: the registry owner can replace the controller (`NameRegistry.sol:56-60`). The rule holds while the registry owner installs no controller that registers without a deposit. |
| The invitee's account is predictable from the bootstrap key | Verified (`domain_service.ts:122-127`, `_verifyConsent`) |
| Earned and golden-ticket terms write `reduced = true` | Verified (`domain_service.ts:452-458`, `PgNamePolicyStore.ts:452-454,464-470`) |
| A sweep removed by a reorg normally lands again | Inferred. Cheapest check: confirm that the relayer retries a sweep whose receipt disappears. If it does not, read at a finalized block before credit (the upstream fix above). |
| A pass over all pending rows fits in 5 minutes at the planned launch size of about 20,000 users | Inferred: at most one batched `eth_call` per pending row. Cheapest check: time a 20,000-read batch against the production RPC. If it is slow, increase the interval. ZKM-1459's "one poll interval" bound changes with it. |
