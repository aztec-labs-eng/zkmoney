---
title: Per-account SIPA implementations
description: Decouple the SIPA implementation allowlist; behavior moves to the account, farm safety to subsidy pricing, and the list is deleted
status: Draft
---

# Per-account SIPA implementations

## Problem: tight coupling

One global list, `isSIPAImplementation`, couples three unrelated concerns: **admission** (which clones may call `Pool.relayedDeposit`), **farm safety** (which implementation the subsidy's gas model is calibrated against), and **behavior** (which implementations exist for accounts to receive on). Only farm safety is a real security concern, and it never needed a list, it needed the `DepositSubsidyManager`'s constants priced right. The coupling is what made the list look load-bearing.

The coupling has a real cost because the implementation is the behavior of the deposit address: today's `SIPA` sweeps only tokens the deposit pool has a route for, and anything else (arbitrary ERC20s, raw ETH) waits on the recovery key via `recoverERC20` / `recoverETH`. Every new inbound behavior, accepting an unrouted token via a swap, wrapping and depositing ETH, binding a new pool or rollup version, queues behind a domain-owner blessing whose only actual purpose was protecting the subsidy.

## Solution: decouple, then delete the list

Each concern moves to the component that owns it:

- **Behavior moves to the account.** The inbound implementation is designated per account under a reserved key in the account's own `kvStore`; the account's write is the authorization. Any account, any implementation, permissionlessly. A rogue designation is harmless: custody is per-clone, so it only touches that account's own inbound funds.
- **Farm safety moves to pricing.** The manager keeps its shape (view-only `depositSubsidy`, owner-set `setDepositConfig`, basefee pricing through the ETH/USD feed); the per-token gas constants are re-measured at the unavoidable floor, so the farm proof holds for every implementation with no identity check.
- **Registration keeps its own gate.** `registrationSIPAImplementation`, already independent of the set, unchanged.
- **Admission is deleted.** Gating who may sweep defends nothing; `Pool.relayedDeposit` accepts any caller and nothing in the sweep path consults the registry.

The list has no remaining job and is removed.

## Mechanism

- `AccountRegistry.deploySIPAContract` drops the blessed-implementation check. The create2 derivation is unchanged, since it already commits to the implementation.
- `Pool.relayedDeposit` drops the registry-clone check. The fee is always paid: a fee is a wash in a self-farm and carries no farm risk.
- The floor is the Pool-side gas from `relayedDeposit` entry to exit with every slot warm, measured by the existing `DepositSubsidyManager.sweepGas.fork.t.sol`.
- Resolution ships in two phases. v1 keeps `resolveWithProof` on `depositSIPAImplementation`: zero gateway change, every existing name resolves byte-identically. v2 turns the designation on, contract and gateway in lockstep: `resolveWithProof` binds the deposit to the account it already resolves from the `nameHash` (`userByNameHash[nameHash]` is the account), staticcalls that account's `kvStore` for its designated implementation (falling back to the default), and computes the SIPA against it, while the resolver gateway sources the same value for the expected SIPA. The `sipa == expectedSIPA` guard forces the lockstep, since either half alone reverts every deposit to a designating account. The resolver circuit is untouched: the implementation is an L1-state lookup, not a proof input.

## Security

The self-farm nets `subsidy - real_gas` per sweep (the fee cancels, since the farmer is both depositor and relayer). With the constants priced at the unavoidable floor, `real_gas >= modeled` for every implementation, so every self-farm nets at most `approximateMinProfit - fee <= 0`. The proof is caller-independent and needs no identity check anywhere. The cost is that an honest sweep's overhead above the floor shifts from the subsidy to the fee, the same treatment the manager already gives the roughly 1.8x deploy-and-sweep regime. The load-bearing calibration is the floor measurement; getting it wrong leaks at most `max` per sweep and is corrected by an owner config update.

## Trust and blast radius

A malicious designated implementation is contained to that account's own inbound payments, inside the existing "you trust the name you pay" model, and its sweeps may cost more than the floor-priced subsidy covers; the gap is the payee's (through the fee), not the pot's. The sweep path itself trusts nobody: just the manager's owner-set config and the price feed, unchanged from today.

## Deploy and compatibility

Ships as a fresh coordinated deploy, like the intent rebuild it builds on. Existing clones are immutable bytecode and stay untouched. v1 changes no resolution behavior at all, and in v2 `resolveWithProof` falls back to `depositSIPAImplementation` when an account has designated nothing, so every existing name resolves byte-identically and the deposit-equivalence gate holds with zero per-account writes. The one new artifact is the floor measurement feeding the repriced constants.
