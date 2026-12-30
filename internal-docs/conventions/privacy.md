---
title: Privacy invariants
---

# Privacy invariants

What zk.money may show the world about its users. Our promise to them is in [Privacy](../../packages/docs/content/privacy.md). A change that breaks an invariant here is a bug, even when no funds are at risk. Cite its ID in a review or a triage.

A value is **public** when anyone can read it on L1 or L2: in a transaction's calldata, in an event, in storage, or as the address of a contract. It counts even when it does nothing, such as the recipient of a zero tip.

A value **names a user** when anyone can get from it to their tag. The user's L1 account does: `NameRegistry.nameOf` returns the hash of its tag. So do their bootstrap key's address, their tag hash and their Aztec address.

## PI-1 The user's L1 account stays out of L1 transactions

An L1 transaction names the user's own account only when it:

- registers their tag, or changes the account's keys or records
- pays a withdrawal that the user sends to that account
- recovers funds, which the account signs for

One more case exists: a bridge-out that v0.1.36 burned with the account as its Across depositor. The burn already published the account on L2 and fixed the release's payload, so the user may still release it. The exception ends when no such burn waits for its release.

Anywhere else, use a value that names nobody. A commitment salted per use hides a recovery account. A single-use escrow takes a refund. The fee jar takes a tip whose recipient is not known yet.

Two checks enforce this invariant. `buildMultiStepWithdrawal` refuses a payload that holds the recovery account in the clear, unless it is the recipient. The page's `platform.l1` refuses to send a transaction that names the user's account, unless the channel lists it in `publishes`. Adding an address to `publishes` is a privacy decision, so say in the PR why it is public.

The checks do not see a transaction that the connected wallet sends without `platform.l1`, such as a deposit, or one that a service sends.

## PI-2 Nothing public links two actions of one user

A salt, nonce or escrow serves one action. A public value that repeats across a user's actions links them, even when it names nobody.

## PI-3 A public value is one the user chose or cannot avoid

A withdrawal shows its amount, token, destination and time, because it cannot work without them. It shows nothing else about the user. When a contract or a third party needs an address, it does not get the user's by default.

## PI-4 A server learns no more than its job needs

A request to a service carries no tag, account or L1 address that the service can do without. Logs, analytics and error reports hold none of them.

## PI-5 Tests assert what is private

A test never asserts that a user's account is public, outside the exceptions in PI-1. A flow that publishes something new has a test that the user's identifiers are not in it.

## Reviewing a change

List each value that the change makes public, or sends to a server that did not get it before. For each one, answer:

1. Where does it appear, and who can read it?
2. Does it name the user, alone or together with other public data?
3. Does it repeat across the user's actions?
4. Which invariant allows it?

A value that no invariant allows blocks the merge. The fix is to hide it, not to explain it in the PR.
