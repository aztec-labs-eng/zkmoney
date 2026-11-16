---
title: Adding a backup passkey
---

# Adding a backup passkey

How the wallet adds a backup passkey, step by step, with the code that runs each step. A backup passkey is a second member of the account's passkey set. Its PRF opens an envelope that holds the master key ([secret-key.md › Backup passkeys](./secret-key.md#backup-passkeys)). Because the passkey set is part of the Aztec address preimage, adding one moves the account to a new two-key L2 address ([README.md › Multiple signing keys per account](./README.md#multiple-signing-keys-per-account)). On Ethereum the account's OxideAccount keeps its address and gains a second key.

The add is one L1 user operation, paid for by one small L2→L1 funding withdrawal, followed by L2 transfers that move the balance. The balance never goes through Ethereum.

## Phases

The rotation record (front-core `engine/backupRotations.ts`, driven by `core/rotation/backupRotationFlow.ts`) walks `created → signed → published → funded → swept → rerooted → moved → done`, with `installed`, `conflict`, `recovered` and parked states on the side. The Passkeys sheet shows the four steps users see: save the passkey, approve and pay, wait for the network, approve the move.

```mermaid
flowchart TD
  A["Plan: prepareBackupRotation"] --> B["Sign: root passkey signs the user operation"]
  B --> C["Publish: deposit record and broadcast"]
  C --> D["Fund: sponsored L2→L1 exit to the deposit address"]
  D --> E["Sweep on L1: AddPasskeySIPA runs the user operation"]
  E --> F["Settle: sweep 1 block behind the tip"]
  F --> G["Re-root to the two-key account"]
  G --> H["Move: paylink refunds, Main, Savings shares by L2 transfers"]
  H --> I["Done once an L1 checkpoint holds every transfer"]
```

## Plan

`prepareBackupRotation` (sdk `services/passkeyRotation.ts`) requires an account with exactly one installed key and calls oxide's `buildAddPasskeySipa` (`@oxide/oxide-client/add_passkey.js`). That gives the add-passkey intent: the new L1 user record, which changes only `l2Address` to the two-key address derived from the MSK and `[sign-up key, backup key]`; the EntryPoint nonce; and the deposit address's deploy arguments. The backup's key entry (`backupKeyEntry`, `backupKeyPayload`) carries oxide's metadata prefix, the 62-byte envelope that seals the MSK, and the raw credential id ([secret-key.md › Backup passkey envelope](./secret-key.md#backup-passkey-envelope)). The plan also fixes the funding amount (see [Cost](#cost)).

## Sign

The sign-up passkey signs the ERC-4337 user operation (`signAccountUserOp`, front-core `oxide/accountUserOp.ts`). The wallet refuses unless the session key is the account's first key. Before funding, the sdk checks the signature with the L1 account's rule ([README.md › The off-chain signature check](./README.md#the-off-chain-signature-check)).

## Publish

`publishRotation` moves the record to `published`. `publishRotationAddress` (web-wallet `features/backupPasskey/rotationPublish.ts`) writes the add-passkey deposit address to the session's SIPA deposit store, enqueues its broadcast and waits until the broadcast lands ([bridge/sipa-deposits.md › Publishing a SIPA](../bridge/sipa-deposits.md#publishing-a-sipa)). Oxide's relayer acts on that broadcast.

## Fund

The funding is the add's only L2 transaction before the sweep, and its only crossing to Ethereum. `fundRotation` records the funding entry and calls the runtime's `fund` (web-wallet `backupPasskeyRuntime.ts`), which runs `TokenService.exitToL1PrivateSponsored` (sdk `services/token/TokenService.ts`) from the one-key account to the deposit address. That builds a ClaimFPC-sponsored private exit: `planWithdrawal` gives the `withdraw` call, its broadcasts and the plain-withdrawal finalization; `authorizeSponsoredBatch` takes one passkey signature for `authorize_intents`; `buildSponsoredTeeOperation` assembles `[authorize_intents, withdraw, escrow run?, finalization request, publish_da]`. The record moves to `funded` when the transaction hash arrives (`onTxHash`), before the node accepts it. The Fund step's speed choice is in [bridge/withdrawals.md › Faster withdrawals](../bridge/withdrawals.md#faster-withdrawals).

## Sweep

The withdrawal is released through the portal to the deposit address. The relayer deploys the `AddPasskeySIPA` clone there and sweeps it. The clone's address commits to its implementation, the intent hash, a recovery commitment, the rollup version, the resweepable flag (false) and the forwarding table. The clone builds one user operation from the intent and runs it through the EntryPoint only at the intent's nonce:

1. `OxideAccount.addAuthKey(key, metadata)` installs the backup key after the sign-up key and emits `AuthKeyAdded`. The sealed master key is public and permanent from here on.
2. `AccountMetadataRegistry.setUserRecord(owner, record)` points the user record at the two-key address. Every other field is copied.
3. `NamePortal.notify(owner, twoKeyAddress, rollupVersion)` sends the L1→L2 message that moves the tag to the two-key account.

The clone then requires the record to equal the intent's (`AddPasskeySIPA__RecordNotSet`), pays the forwarding row's sweep tip to the relayer and any beneficiary fee, and deposits what is left, 1 base unit, to the two-key account. Oxide's design is in `engineering-design-docs/l1_user_account_management.md` (AddPasskey SIPA).

## Settle

The wallet counts the sweep once its block is one block behind the tip and re-reads it until it is 32 blocks deep; it never waits for Ethereum finality ([l1-settled-depth.md](./l1-settled-depth.md)). The add counts as applied when the EntryPoint nonce is one higher, the account's keys are the sign-up key and the backup entry, and the record matches.

## Re-root

The wallet derives the two-key account, commits the secret under the new signer set and rewrites its identity. The re-root is never undone.

## Move

Open payment links are refunded first, one sponsored refund and one passkey prompt each. Then Main's L2 token and each Savings holding's L2 share token move to the two-key account by sponsored private L2 transfers (`sendTokenSponsored`). Savings shares move as shares; nothing is redeemed. Each transfer needs one approval with the sign-up passkey.

`planMove` (front-core `core/rotation/planMove.ts`) cuts the balance into transfers. A transfer spends at most 18 notes and 18 stored L1→L2 deposits. That limit is the sponsored transaction's gas budget, not a contract limit: the token spends 2 notes and 2 deposits in its first call and up to 8 of each per recursion, and the sdk budgets two recursions (`SPEND_LADDER`, `SPONSORED_SPEND_RECURSIONS` in `claimFpcGasModel.ts`). Each transfer is also capped at the token's portal limit. The token reports notes and deposits only as one total, so the wallet can't list the deposits; when one transfer carries the notes and the deposits behind them (`fundingFits`), they go together. A small leftover deposit, such as a golden ticket's 0.01 remainder, no longer costs a second approval.

A row reads "Sent. Confirming on Ethereum…" while its transfer is sent but no L1 checkpoint holds its L2 block. The funds stay on Aztec; the line refers to the rollup's settlement on Ethereum.

## Done

The add finishes only once an L1 checkpoint holds every move transfer and the one-key account reads empty. Before the checkpoint the sequencer can still drop a block; the flow resends or replans a dropped transfer while it runs. At `done` the record drops the signature, the envelope and the salt, and nothing watches the one-key account again: funds that land there later show only through Settings → Account history → "Check for old funds" ([README.md › The previous account](./README.md#the-previous-account)). Marking done at inclusion could lose a dropped transfer from Home without notice.

## Cost

A backup add costs its fee and nothing more: the withdrawal executor's fee, the prover tip, the relayer tip, the add-passkey sweep tip (0.35 DAI on v6-prod), any beneficiary fee, and 1 base unit, the least the portal accepts as a deposit, which lands on the two-key account (`fundingAmount` in sdk `passkeyRotation.ts`). These charges are fixed once the funding is sent: the executor's fee is immutable and a forwarding table can't change a listed intent.

Until 12 Nov 2026 (#3926) the funding also left a "temporary hold" of 1.50 DAI on the two-key account: oxide's deposit-subsidy `minCreditedAmount` (1 DAI), the least a sweep must credit for the subsidy to pay its relayer, plus a 0.50 DAI margin. Oxide stopped subsidizing the add-passkey sweep on v6-prod and v6-staging (OX-2391), so the hold bought nothing and was removed. An add an older build saved still shows its hold and Total rows on the pay step until it finishes.

## Turning it on and measuring it

The add is behind the build flag `VITE_BACKUP_PASSKEY_SETTINGS` and must stay off in production until it takes turns with the upgrade's record update ([state-migration/metadata-migration.md › Limits](../state-migration/metadata-migration.md#limits)). How to turn it on: [iac/docs/web-wallet-hosting.md](../../iac/docs/web-wallet-hosting.md). Events and the Backup passkey dashboard: [analytics/dashboards.md › 7b. Backup passkeys](../analytics/dashboards.md#7b-backup-passkeys).

## Code map

| Step | Code |
| --- | --- |
| Plan, key entry, funding amount, applied check | `packages/sdk/src/services/passkeyRotation.ts` |
| Phase machine | `packages/front-core/src/core/rotation/backupRotationFlow.ts`, `packages/front-core/src/engine/backupRotations.ts` |
| Runtime (plan, sign, fund, move) | `packages/web-wallet/src/features/backupPasskey/backupPasskeyRuntime.ts` |
| Funding exit | `packages/sdk/src/services/token/TokenService.ts` (`exitToL1PrivateSponsored`) |
| Move planner | `packages/front-core/src/core/rotation/planMove.ts` |
| L1 user operation | `vendor/oxide/l1-contracts/src/periphery/AddPasskeySIPA.sol`, `vendor/oxide/yarn-project/oxide-client/src/add_passkey.ts` |
