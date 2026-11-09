---
title: SIPA Deposits
---

# SIPA deposits

SIPA is the live L1→L2 deposit flow. A sender resolves a fresh counterfactual L1 address, transfers an accepted ERC-20 to it, and a permissionless relayer deploys and sweeps that address into the Portal of that token's row. The recipient discovers a private L2 notification, records the settled deposit locally, and consumes it in a later transfer or withdrawal.

The behavior below was verified against the current wallet implementation, including [`SIPADepositStore`](../../packages/front-core/src/core/services/deposits/SIPADepositStore.ts), [`syncSipaDeposits`](../../packages/front-core/src/oxide/sipaClaims.ts), the [SIPA claim and self-sweep builders](../../packages/sdk/src/services/sipaClaim.ts), [CCIP-Read resolution](../../packages/sdk/src/services/sipaResolve.ts), and the [`recoverERC20` implementation](../../packages/front-core/src/oxide/sipaRecovery.ts).

## End-to-end flow

```text
resolve name → counterfactual SIPA address
             → fund address on L1
             → publish the SIPA event + sweep operations on L2
             → relayer deploys + sweeps the SIPA into the Portal on L1
             → wait for an L2 block to take in the L1→L2 message
             → store_deposit simulation in the recipient PXE
             → balance visible; deposit consumed lazily by a later spend
```

Three parts have different roles in that sequence:

- The Resolver's proof check establishes which counterfactual address belongs to the recipient and the selected deployment.
- The token's private `SIPA` event tells the recipient which address to watch, and the L2 `Broadcaster` hands relayers the L1 sweep operation; neither moves the ERC-20.
- The L1 SIPA and Portal move the token and enqueue the L1→L2 message. Until that sweep succeeds, the token remains at the L1 SIPA address.

## Rows and accepted tokens

A SIPA commits to a `ForwardingTable`, not to a Portal, so one address accepts every token the table lists. Each row of the table is one bridge of the pinned deployment: a Portal for one token, its L2 token, and that token's terms. The wallet reads the pinned deployment from the manifest (schema 5 lists it as `deployments[].bridges[]`, with `forwardingTable` and `feeToken` on the deployment) through [`pinnedOxideDeployment`](../../packages/core/src/oxide/index.ts), and reads each bridge's row off L1 with [`readDeploymentTable`](../../packages/sdk/src/oxide/deploymentTable.ts): `rowFor(token, intent)` for the deposit, registration and metadata intents, and the Portal's `TX_AMOUNT_CAP()`. A row's token is its bridge's `underlying`, the asset the Portal holds; a row that names another Portal than its bridge's is refused, and a bridge the table lists for no intent has no row.

The tokens a SIPA accepts for an intent ([`depositTokenRoutes`](../../packages/front-core/src/oxide/depositTokenRoutes.ts)) are each row's own token and each token Oxide's SIPA swaps into a row's token on that chain. On mainnet a SIPA swaps USDC and USDT into DAI and reads the DAI row, so those two settle on the DAI row and a USDC or USDT row has no effect there; on other chains a SIPA swaps nothing. A deposit settles on the row of the token it funds. A registration and a metadata update settle on the fee token's row, whatever funds them, so they accept only the fee token and the tokens that swap into it. The funding detection, the pre-broadcast, the claim, the manual sweep and the recovery read this list, so a new row needs no wallet release.

Not every row credits Main. [`depositRows`](../../packages/front-core/src/oxide/depositTokenRoutes.ts) splits the table's rows by the deployment's `features`: a row whose bridge a feature binds in a role other than Main's is that feature's product row (today the Sky feature's `sUsds` row, which credits Savings; Sky binds Main's DAI as `dai`), unless it is the fee token's row, which is always Main's. Every other row is Main's. The generic deposit surfaces offer Main's rows and the tokens that swap into them ([`mainDepositTokenRoutes`](../../packages/front-core/src/oxide/depositTokenRoutes.ts)): the deposit picker, the wallet-funding form, the request pay sheet, the registration sheet, the About limits token list and the published-limit valuation. A product row is offered only by its product's UI; `depositRows(table).product` names the feature and role that bind it. So a new plain row is offered with no wallet change, and a new feature-bound row stays hidden until its product surfaces it. A product row's token sent to a deposit address is still swept and claimed, since the broadcast and the claim cover every row: sUSDS sent to a deposit address lands in Savings and shows in Activity as a Savings credit.

The profile's `assets` name and order rows they match by Portal. They add and remove no token: a row the profile omits is still listed, after the named ones, and an asset with no row adds nothing.

## Resolution and proof verification

For the CCIP-Read path, the sender calls the L1 `Resolver`'s ENSIP-10 `resolve` (the manifest's `sipaResolver`). The Resolver looks up the name's owner in `NameRegistry`, loads the user and resolver-operator records from `AccountMetadataRegistry`, checks that the operator's portal serves the user's rollup version, and reverts with the standard EIP-3668 `OffchainLookup` carrying the operator's URL. Viem performs the HTTP lookup and calls `resolveWithProof(response, extraData)` automatically.

The contract does not trust the gateway response. `Resolver.resolveWithProof` decodes a proof and public inputs, calls the configured verifier on chain, checks that the proof's day is within the boundary-grace window, binds the proven user public key and L2 address to the user record, binds the proven resolver public key to the resolver-operator record, and only then predicts the counterfactual SIPA address from the deposit implementation `SIPAFactory.implementationFor(operator portal, Deposit)` serves, requiring it to equal the address the gateway returned. A gateway can withhold a response and observe resolution traffic, but it cannot make the callback accept an invalid proof or an address derived from different registered keys.

The wallet rejects a zero result and resolves a fresh address for each deposit rather than caching a previously published address. The wallet's own receive, registration and migration addresses do not go through the resolver at all: `SipaSelfResolver` derives their salt from the self-SIPA key, a key held only by the wallet, and publishes the SIPA itself in one ClaimFPC-sponsored, subscription-gated L2 transaction. It publishes the same `SIPA` event and sweep operations as the resolver; the Resolver's proof rules for external CCIP-Read clients do not change. Because the resolver's salts are an ECDH against the user's registry stealth key, the resolver could replay them for any day and nonce; the self-SIPA key is never registered, so the resolver cannot reproduce or enumerate the wallet's own addresses. Receive and intra-rollup migration addresses salt from a sequential nonce alone (`deriveSequentialSelfSipaSecret`), counting up from 0 for the account's life with no day: a device with no local counter derives nonces from 0 against its own `SIPA` events and takes the one after the last broadcast, tolerating `NONCE_GAP_LIMIT` unbroadcast nonces in a row. Registration and metadata-migration addresses keep their persisted `(day, nonce)` coordinates under a separate salt. So do the deposit addresses of v5 wallets and of v6 wallets before sequential nonces, at per-day nonces counting down from `MAX_NONCE - 1` (`perDaySelfSipaNonce`): a cached or owed one re-derives exactly at its stored `(day, nonce)` when its sequential nonce does not reproduce it.

The wallet derives every key from its master secret under a distinct label: the L1 bootstrap EOA, the registry stealth key the resolver and the `legacy-eoa` recovery address build on, the self-SIPA key, and the escrow salts. Nothing on chain checks a salt's origin: the token emits it as a plain field, `store_deposit` recomputes the deposit message from it, and the L1 SIPA commits to its recipient and recovery hashes, so resolver-issued and self-derived SIPAs are discovered, swept, claimed and recovered through the same path. An address the wallet derived under an earlier key or salt scheme no longer re-derives from its nonce; its broadcast publishes from the record written when the address was shown. A pending registration re-derives from the salt seeded when its address was shown, for its broadcast and its manual sweep; one whose address no seeded salt reproduces holds for manual recovery while funds sit at it.

At boot, `setupSipaDiscovery` reads resolver-operator records from `AccountMetadataRegistry`, chooses the record whose portal (and resolver gateway URL, when the manifest names one) matches the live manifest, registers that resolver's L2 address, plus the sponsoring ClaimFPC when given, as PXE senders, and registers the generation-correct `Broadcaster` instance and artifact so the wallet can broadcast its own SIPAs. It must not select a stale resolver record from an older deployment only because that record still exists on chain.

## Publishing a SIPA

A SIPA is published in one L2 transaction. `OxideToken.notify_sipa_recipient` delivers a private `SIPA` event `{ shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo }` to the recipient, and for each token the SIPA's forwarding table accepts for its intent the L2 `Broadcaster` publishes one L1 operation: one `DepositSubsidy.deployAndSweepForSubsidy` call, through the subsidy of the row the token settles on, that deploys the SIPA if it has no code and sweeps it, with a `Balance` condition so relayers execute it once the SIPA holds that token. Operations that fit the 2k tier ride two per `broadcast_l1_operation_pair_2k` call and any other in the smallest `broadcast_l1_operation_*` tier that fits, because a sponsored transaction carries at most five calls: one event and up to eight sweeps. Relayers never rewrite an operation, so a token the broadcast leaves out stays at the address until recovery. The wallet sends its event on the pinned bridge's L2 token, where it reads its own SIPA events back; the resolver service sends one on the L2 token of each portal a sweep reaches. A deposit sweeps every deposit row (on mainnet also USDC and USDT, which settle on the DAI row); a registration or user operation sweeps the fee token's row alone. The rows are read from the table the SIPA commits to, so an address handed out before a table repoint still publishes the earlier table's sweeps. Each subsidy derives the SIPA from its own portal, factory and rollup version, so the wallet checks on chain, per row, that the subsidy serves that row's portal and that its derivation lands on the address it shows before it publishes. A legacy SIPA is deployed and swept through Multicall3 instead. The resolver service sends this transaction from its own L2 account; a self-deposit sends it through ClaimFPC. The event lets the recipient derive the same recipient commitment, recovery credentials, and counterfactual L1 address offline, and its intent hash tells a deposit SIPA from the other intents. A registration and a user operation both carry intent data only their sender holds, so the wallet tells them apart on chain: an event is a user operation once its address on a blessed user-op implementation has emitted a `Sweep`, which a clone holding a registration's intent hash cannot do. Anyone can deploy a SIPA, so code alone decides nothing, and an event reads as a registration until that sweep. A deposit and another intent are tracked apart even under one salt.

The wallet keeps one self-deposit address published ahead of need, so Receive and payment links hand one out without proving. Each pooled address and each fill still being proven is stamped with the rollup version and portal it was broadcast on, since only that deployment's relayer learns of it, and the wallet hands out only the pinned deployment's. Once the pin moves and the account is registered on the new rollup (its first sponsored broadcast there), the wallet drops every other deployment's pooled addresses, whichever forwarding table keyed them and whichever rollup's wallet database holds them, and abandons their unshown fills without proving them. An address already shown keeps its broadcast owed.

Neither contract holds, transfers, approves, sweeps, or bridges ERC-20s. A successful broadcast therefore does not mean the deposit is funded or bridged. Conversely, funding can arrive before the recipient's PXE discovers the event; the funds remain on the counterfactual L1 address until a relayer sweeps them or the recovery path moves them out.

## Deposit phase machine

The normal successful order is:

```text
resolved → funding → funded → broadcast → sweeping → pendingClaim → claimed
```

The persisted phase meanings are exact:

| Phase | Meaning | Transition evidence |
| --- | --- | --- |
| `resolved` | This device resolved the name to a SIPA address. Self-initiated deposits only; the record remains hidden until an observable transfer starts. | A non-zero address returned by resolution. |
| `funding` | The sender's L1 ERC-20 transfer was broadcast and is awaiting its receipt. Self-initiated deposits only. | The connected wallet returned a funding transaction hash. |
| `funded` | The sender's L1 transfer receipt succeeded. Self-initiated deposits only. | Successful L1 receipt. |
| `broadcast` | The recipient's PXE discovered the `SIPA` event the resolver or a self-broadcast sent. This is the first record for a normal third-party deposit. | Decoded private `SIPA` event on the token from a registered sender. |
| `sweeping` | The SIPA has a positive balance inside the sweep window and no matching completed sweep has been claimed yet. Any relayer, or the recipient, can deploy and/or sweep it. | L1 balance, fee and cap reads of the row the held token settles on show `depositFee < balance` and `balance - depositFee <= TX_AMOUNT_CAP()`. |
| `pendingClaim` | A `Sweep(index, netAmount)` and matching Portal `Deposit` event were found, but no L2 block has taken in the resulting L1→L2 message yet. | Sweep log, inbox index, message key, and an unready settlement read. |
| `claimed` | `store_deposit` succeeded in the recipient's PXE and the net amount is balance-visible. This is terminal unless an explicit reorg demotion returns it to `pendingClaim` for another claim attempt. | Successful utility simulation for the settled inbox index, or reconciliation showing that deposit already stored. |
| `failed` | The deposit ended before it became sweep/claim-recoverable, currently used for a reverted self-initiated funding transaction. This is terminal. | Definitive funding receipt failure. Transient discovery, RPC, settlement, or claim errors are retried instead. |
| `recoverable` | Tokens remain at the SIPA but the normal sweep cannot proceed, notably because the balance is outside the sweep window. `recoverERC20` is the exit. | Positive L1 balance with `balance <= depositFee` or `balance - depositFee > TX_AMOUNT_CAP()`, or another condition that requires recovery. |
| `recovered` | `recoverERC20` confirmed and moved the SIPA's entire token balance to the selected L1 target. This is terminal. | Successful L1 recovery receipt. |

The phases are ordered, but a record may skip some phases. Third-party records start at `broadcast`. Self-initiated receipt and discovery callbacks can race. The two funding receipt handlers write `funded` only while the current phase is `resolved` or `funding`; they ignore a late receipt after sync advances the record. A relayer may also sweep before the recipient's next sync, so the recipient may first observe `pendingClaim` or `claimed`.

An L1→L2 message is consumable once an L2 block inserts it, normally the block of the slot after the sweep lands (front-core `depositArrivalSeconds` estimates the wait on that basis).

`claimed` is retained as the UI/store phase name, but it is not an L2 claim transaction. There is no relayer-submitted claim. `TokenService.claimSweptDeposit` runs the utility `store_deposit` simulation locally—no transaction, gas, or proving—and `balance_of` includes the stored deposit. The token contract consumes and nullifies that deposit only when a later transfer or withdrawal needs it. This is the lazy-claim/lazy-spend model.

## Sweep economics and recovery

Every SIPA commits to a `ForwardingTable`, and the table's row for the swept token and the SIPA's intent names the Portal the sweep deposits into, a `sweepTip` and a `beneficiaryFee`, in raw token units. The deposit and registration intents have their own rows, so they price their sweeps apart — the registration one registers a name on the way through and charges more. At the committed Oxide pin, a sweep pays the tip to the `relayer` it names, the beneficiary fee to the table's beneficiary, and deposits the rest straight into `OxidePortal.deposit`; a `DepositSubsidy` subsidy is paid to the relayer from the subsidy contract's own balance and never touches the deposit. The wallet calls the tip plus the beneficiary fee the deposit fee. The Portal takes no cut: it credits the whole deposit and requires it to be positive, so the sweep floor is the deposit fee and the amount credited on L2 is `gross - depositFee`. That credited figure is what the `Sweep` event carries, and it must not exceed the Portal's `TX_AMOUNT_CAP()`, so a SIPA is sweepable exactly when `depositFee < balance` and `balance - depositFee <= TX_AMOUNT_CAP()`. The table's owner can change a row, so the wallet reads the row when it prices a deposit rather than keeping it for the life of the address. Each row has its own fee and its own Portal cap, both in its token's base units, so the wallet prices each token a SIPA holds on the row that token settles on, in that row's units: a 6-decimal row's fee and cap are never scaled into another row's. Only a token the SIPA swaps (the mainnet USDC and USDT, into DAI) is converted, by decimals at parity, into the units of the row it swaps into. UI and records therefore use the gross amount before a sweep is known and the credited amount once the `Sweep` event is available, and a deposit's record persists the fee (`fee`) of its latest sweep's row, and each sweep its own row's, so the credit reconstructs from the record alone.

If the balance is equal to or below that floor, the sweep reverts and the wallet marks the record `recoverable` instead of retrying forever. A balance whose credit exceeds the Portal's `TX_AMOUNT_CAP()` cannot sweep either and is recoverable the same way. At the pin a SIPA commits to a recovery commitment derived from the shared secret salt and the recipient's L1 recovery account, and `recoverERC20(sharedSecretSalt, account, signature, target, token, nonce)` requires that derivation to match and an ERC-1271 signature from the account over `keccak256(abi.encode(SIPA, chainId, target, token, nonce))`. A SIPA of a `legacy-eoa` deployment (the manifest's `sipaRecoveryProtocol`) commits to a recovery address instead: the recipient derives its private key from the stealth private scalar plus the shared secret salt and signs the EIP-191 form of the same digest. Either way the SIPA consumes the nonce once and transfers its entire token balance to `target`, and an undeployed SIPA is deployed and recovered in one call. Anyone may submit the signed call; the submitter only pays gas and cannot redirect the signed target.

## Permissionless processing and self-sweep

Oxide's relayers normally execute the broadcast sweep, but they are not required. The SIPA's `sweep` and `DepositSubsidy.sweepForSubsidy` are permissionless. If relaying is delayed, the recipient can use [`buildSipaSweepCall`](../../packages/sdk/src/services/sipaClaim.ts) and an external L1 wallet to process the same address:

- If the SIPA is still counterfactual, the call uses Multicall3 to deploy it and sweep it atomically.
- If code already exists at the SIPA, the call invokes `sweep` directly.
- The caller names its own L1 address as the sweep's `relayer`, so the deposit fee returns to it, and pays the transaction gas.
- Success still produces the same SIPA `Sweep` and Portal `Deposit` events, so the ordinary sync path advances through `pendingClaim` and `claimed`.

A relayer sweeps an address once per publish. Its pending operation settles after the sweep, and only a broadcast from a later L2 block reopens it (`upsertPendingL1Operation` in the relayer's `sqlite_store.ts` at the pin). So a second payment to a swept address waits until the address is published again. The wallet keeps scanning known addresses; when a claimed SIPA holds new funds, `syncSipaDeposits` moves its record back to `sweeping` with a fresh start time and calls `onSweptAddressFunded`, and the web wallet reopens the address's landed broadcast job so the ledger publishes it again. A SIPA created without `resweepable` refuses a second sweep, so its new funds go straight to `recoverable`. If no new sweep follows, the record turns stuck after the usual wait and offers the self-sweep and recovery exits. Claims deduplicate by inbox index. The record tracks the latest payment, and only an address this wallet derived has a broadcast job to reopen; an address from the resolver relies on the stuck exits. Fresh resolution remains the default because reusing an address makes its L1 transfers easier to link.

## Discovery and retry edge cases

`syncSipaDeposits` reads the recipient's `SIPA` events off the L2 token of every row of the pinned table, each SIPA once, derives each address offline, and scans bounded L1 ranges for `Sweep` events. A `Sweep` does not name its token, so the wallet finds each sweep's row by the Portal whose `Deposit` in the sweep transaction carries the sweep's inbox index (inbox indexes are unique across the rollup's Inbox), waits for settlement, and stores the deposit on that row's L2 token. The wallet's own broadcast notifies the pinned bridge's L2 token and the resolver's notifies each portal's, so reading every row finds a SIPA either way, and a fresh device rebuilds every sweep, whichever rows they went through.

A record is keyed by its SIPA address. Its ledger (`sweeps`) holds each claimed sweep with the Portal and L2 token of its row, the token it credited with that token's symbol and decimals, and the row's fee; the record's own amount and token fields describe its latest sweep. Funds sent to one address in two tokens are two sweeps through two rows, and the activity feed lists each token an address credited as a deposit of its own. Records are written at version 2. A version 1 record was claimed through the pinned bridge alone, so the wallet stamps its sweeps with that bridge's row once (`migrateSweepRows`), and a record of another network stays at version 1.

The sync's cursor keeps a reorg overlap and does not advance beyond the oldest unresolved sweep; claimed inbox indexes make overlap reads idempotent. The wallet scans active `sweeping` and `pendingClaim` records often and scans settled or old inactive records less often. An error for one SIPA, RPC response, or not-yet-indexed log is retried without affecting unrelated deposits.

The SIPA address and shared secret salt are required for recovery. A self-initiated SIPA's record holds both from derivation; a third-party deposit is known only through its `SIPA` event. A resolver, broadcast, or PXE sender-registration failure means the recipient cannot discover the deposit; it does not mean the ERC-20 moved elsewhere.

## Portal caps and launch configuration

At the committed Oxide pin, `Caps.sol` implements a refillable token bucket in raw token units. `TX_AMOUNT_CAP`, `RATE` and `GLOBAL_LIMIT` are constructor immutables with public getters, so each portal has its own cap; the counterfactual token's `maxNoteAmount` equals its portal's cap. The bucket starts with `$cachedAvailable = GLOBAL_LIMIT`; `getCurrentAvailable()` returns `min(cachedAvailable + elapsedSeconds × RATE, GLOBAL_LIMIT)`. A deposit calls `_markUsage` with the credited amount, which first enforces the per-transaction `TX_AMOUNT_CAP`, then requires enough current bucket capacity, records the update time, and subtracts the amount. Normal withdrawals and the post-freeze refund functions enforce the per-transaction cap separately and do not reduce this deposit bucket at that revision.

Each Oxide bridge seed (`environments/deployments/seeds/<environment>/bridges/`) sets `txAmountCap`, `rate` and `globalLimit` in raw token units. They are deployment inputs, not a dollar-denominated launch policy. The live limits depend on the deployed token's decimals, chosen constructor inputs, and current bucket state. This document does not state a dollar cap.

For each launch or redeploy, operators must set and review the rate and global limit in deployment configuration, record the intended raw-unit values and token decimals, and verify the live deployment. Do not copy these values from documentation. At minimum:

1. Confirm each bridge's token, Portal and `depositSubsidy`, and the deployment's `forwardingTable`, `feeToken`, `registry`, `sipaResolver`, SIPAFactory, and `l2Broadcaster` addresses all belong to the same deployment and rollup version, that `SIPAFactory.approvedTable(forwardingTable)` holds, that `SIPAFactory.implementationFor(…)` serves the deposit and registration implementations, that each row names its bridge's Portal, and that the fee token has a bridge. The wallet's mainnet gate refuses a deployment with two bridges for one token or no bridge for its fee token.
2. Read the deployed Portal's `TX_AMOUNT_CAP()`, `RATE()`, `GLOBAL_LIMIT()`, `getCurrentAvailable()`, `$cachedAvailable()`, and `$lastUpdatedTime()` at a recorded block and compare them with the approved deployment inputs.
3. Confirm the manifest's `l2Token` is the address the Portal's token immutables derive (`readOxideTokenImmutables`: its `TeeRegistry`, its underlying's name, symbol and decimals, and `TX_AMOUNT_CAP()` as `maxNoteAmount`); the wallet refuses to store immutables that do not give the token's address.
4. Test raw token amounts around the intended per-transaction and bucket limits in the launch environment, including refill behavior when `RATE` is non-zero.
5. Verify the table's live `rowFor(token, intent)` for every row, for the deposit and registration intents separately. A fee and a cap are independent controls, and both affect whether a funded SIPA can sweep.

## Trust summary

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| Resolver gateway | Availability and privacy of resolution traffic; producing a proof promptly. | Choosing an arbitrary accepted address—the Resolver verifies the proof and record bindings on chain. Reproducing the wallet's self-derived addresses—their salts hash from a key the resolver never sees. |
| `notify_sipa_recipient`, `Broadcaster`, and resolver L2 account | Delivering the recipient's private `SIPA` event and publishing the sweep operations. | Custody or movement of the ERC-20. |
| Relayers | Convenient, timely sweep submission. | Exclusive sweep rights; anyone can sweep. |
| L1 Resolver/SIPA/Portal | Address commitment, recovery authorization, fee/cap enforcement, escrow, and L1→L2 message creation. | Recipient-side event availability. |
| Recipient wallet/PXE | Keeping the stealth key and shared secret salt, discovering events, storing the settled deposit, and later spending it. | L1 processing exclusivity. |

For the L2→L1 flow, see [Withdrawals](./withdrawals.md).
