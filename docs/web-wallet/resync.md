---
title: Web wallet resync after a signer approval
---

# Web wallet resync after a signer approval

## Why a resync exists

The OxideToken accepts a transfer signed by any enclave whose key the L1 portal registered. The wallet side is stricter: PXE's note validation (`validate_note` in the token contract) drops every note signed by a key that is not in the token's `approved_signers` map. Nothing on chain records the drop. The `Transfer` event still arrives, so the activity feed shows a normal row while the balance does not move. This happened on mainnet with oxide v3 when enclave `0xe95e` was registered on L1 but never approved on L2 (ULT-973).

PXE persists its tag indexes for finalized blocks and never re-fetches them. Approving the signer afterwards therefore does not restore the dropped notes. The only recovery is a fresh sync from an empty PXE store, which re-runs note validation against the now-approved key.

The wallet detects the drop per synced chunk (`WalletSyncCoordinator`): when the balance moved by less than the chunk's `Transfer` events and the account's own `Withdraw` events account for, every send and receive in that chunk is flagged `noteDropped`, the row reads "Not received" or "Change lost", and a "Payment not received" notification points at the resync entry.

## What the action does

"Resync wallet" lives in Settings under "Others" and opens from the dropped-notes notification. After the confirmation it runs, in this order:

1. Runs as a user flow on the proving gate: it refuses while a payment is proving, waits out a background proof (the SIPA pool refill) and keeps a new one from starting until the reload.
2. Quiesces the chain sync (`WalletSyncCoordinator.quiesce`) and the deposit sync (`SipaDepositGateway.quiesce`): stops the running coordinator and any start still waiting on its baseline read, waits for every scanner still working (including one a tab-visibility change stopped earlier, and source calls whose timeout already failed the tick) and for the deposit scan in flight, and refuses any restart or further deposit pass until the reload, so nothing touches PXE or rewrites the deposit records afterwards. A failure after this point lifts the quiescence and asks the user to reload, since the sync does not restart on its own.
3. `resyncLocalChainState` in front-core removes the transfer-scan cursor for the active network and account, the cached balance rows of the active scope and every `noteDropped` flag (including hashes still pending a row), then records the wipe for the rollup in device-wide storage (`markPxeStoreWiped`). The PXE store is shared by every account on the browser and holds the deposit capsules `store_deposit` wrote for swept SIPA deposits, so each account, before its next deposit scan, compares that record with the wipe it last reconciled (`reconcilePxeStoreWipe`) and forgets its claim tracking: which sweep indexes were stored into PXE and how far L1 was scanned. The wipe counts as reconciled only once that reset is on disk, so a failed write is retried on the next scan. Its next scan reads every sweep since the deployment's first block (`deploymentScanRange`) instead of the reader's default look-back, and stores each deposit again; a settled deposit known only from its record, its discovery note never having arrived, is replayed the same way. The token contract refuses a deposit already stored or already spent, which the sync records as reconciled, so the replay cannot double-count. A store attempt made before PXE has synced past the sweep's block fails and is retried on the deposit sync's slow lane. The active account reconciles on its first deposit scan after the reload; another account on the same browser does so when it next signs in.
4. Deletes the OPFS PXE store this tab booted (`pxe_data_<rollup>`) through `AztecSQLiteOPFSStore.delete()` on the open store. `delete()` drains the queue, removes the database, terminates the worker and releases the pool lock; a store that was closed first ignores `delete()`, so the store is never closed beforehand.
5. Reloads the page. `PxeBoot` opens a fresh store, PXE syncs from the deploy block, and the transfer scanner rescans because its cursor is gone. The balance shows as loading until the first synced tick writes it.

## What is and is not wiped

| Reset | Kept |
| --- | --- |
| PXE store (notes, tag indexes, synced header) | Passkey and the on-chain account |
| Transfer-scan cursor of the active network and account | Wallet identity and the active-account pointers |
| Cached balance rows of the active scope | Contacts, payment requests, issued connect codes |
| `noteDropped` flags | Notifications, settings, transaction history rows |
| SIPA deposit claim tracking of every account on the browser (stored sweep indexes, L1 scan cursors), each on its next deposit scan | Deposit records themselves (history, amounts, recovery secrets) and withdrawal records |

Transaction history rows stay; the rescan re-attributes them by hash and inserts nothing twice. Deposit records keep their history and recovery secrets; only their claim tracking is reset, because a deposit's balance lives in a PXE capsule until it is spent and the wipe removes the capsule for every account on the browser. Withdrawal records are not touched.

## Single-tab constraint

The OPFS pool holds an origin-wide Web Lock, so exactly one tab can boot a PXE store. The resync only ever deletes the store this tab opened; a tab that failed to boot because another tab holds the lock has no store handle, and the action reports that nothing was reset. If the delete fails after the local rows were cleared, the page is not reloaded and the next boot rescans against the old store, which is harmless: the scanner deduplicates by hash, the balance is re-read on the first synced tick, and the deposit replay finds every deposit already stored.

## Operator note

After an enclave approval lands on the token (oxide's registrar consume, see ULT-974), every wallet that received or sent while the enclave was unapproved holds dropped notes. Those users must run "Resync wallet" once; nothing recovers the notes automatically. Wallets that never transacted with the unapproved enclave need nothing. Another account on the same browser needs nothing either: its deposits are stored again on its next sign-in. The connect-time and sign-time gates (ULT-990, ULT-991) keep new wallets from producing such transfers, so the resync is only needed for the window before the gates shipped or for a fleet that regressed after admission.
