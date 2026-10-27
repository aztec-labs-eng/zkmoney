---
title: Automatic recurring pulls
description: Why recurring requests stay payer-confirmed, and what an automatic option would need
status: Draft
---

# Automatic recurring pulls

[Recurring requests](../messaging/recurring-requests.md) ship as payer-confirmed payments: each period is a reminder, and the payer sends each payment. This proposal records why an authwit-based automatic pull is not built, and what a safe automatic option would need.

## Authwit pulls do not fit private balances

An Aztec authwit lets one account authorize another to call a specific function with specific arguments. A pull would be `transfer_in_private(from = payer, to = payee, amount, nonce)` called by the payee, with the payer's pre-made authwit per period.

- **The payee cannot spend the payer's private notes.** A private transfer reads and nullifies the payer's notes. Only the payer's PXE holds those notes and the nullifier key. An authwit authorizes the call, but the payee's PXE still cannot build the proof.
- **A public authwit leaks the relationship.** A public authwit registered in the AuthRegistry, or a public balance, puts the payer, the payee, the amount and the cadence on chain. That defeats the product's privacy goal.
- **Spends need the payer's device anyway.** The wallet's token spends need fresh spend metadata from the payer's side, and every transaction is signed by the payer's passkey entrypoint. A pull would still need the payer online, which is what a confirmed payment already does.
- **Pre-signed authwits are hard to revoke.** Each pre-made authwit stays valid until its nonce is used or the payer spends a cancel transaction. A lost or leaked set authorizes every remaining period.

An authwit pull is therefore not clearly safe, and it does not remove the payer's step.

## A possible automatic option: a funded standing order

A standing order could follow the paylink escrow model:

1. The payer funds an escrow contract with N periods' amounts in one private transaction.
2. The escrow releases one period's amount to the payee per interval. The payee claims each release with a key the escrow commits to.
3. The payer can reclaim the unreleased balance at any time.

This keeps the payment private and lets the payee collect without the payer online. It locks the payer's funds up front, needs a new Noir contract with time-based release and refund paths, and needs its own audit. It is a separate feature with its own scope decision.

## Open questions

- Do payers accept locking N periods of funds for an automatic option?
- Should a standing order release by L2 timestamp or by block number?
- Who pays the claim transaction's fee each period?
