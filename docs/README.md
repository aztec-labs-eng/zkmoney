---
title: zk.money Docs
---
# zk.money Docs

Engineering docs for the wallet, organized by subsystem. These are the
**self-contained source of truth** in this repo; the upstream design space lives
in the ZKPassport Notion workspace ("zk.money protocol docs" hub), which is where
new specs are drafted before being pulled down here.

> Product naming is mid-rebrand: **Obsidion → zk.money → "Ultra"**. You'll see all
> three across docs and code.

## Map

| Area            | Doc                                                                      | What it covers                                                                                                                 |
| --------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **Account**     | [`account/README.md`](account/README.md)                                 | `ObsidionAccountAlpha` — non-modular account contract, entrypoints, key management, master-key recovery                        |
|                 | [`account/cancel-retry.md`](account/cancel-retry.md)                     | Cancel & speed-up (same-nonce tx racing), tx lifecycle                                                                         |
|                 | [`account/private-state-security.md`](account/private-state-security.md) | Security analysis behind the no-disable / multiple-keys decision                                                               |
|                 | [`account/benchmark.txt`](account/benchmark.txt)                         | Account contract gate benchmarks                                                                                               |
| **Bridge**      | [`bridge/stealth-bridge.md`](bridge/stealth-bridge.md)                   | L1↔L2 CREATE2 stealth deposit + withdrawal stack (contracts, ENS gateway, relayer, L2 bridge) — **the bridge source of truth** |
|                 | [`bridge/ens-resolution.md`](bridge/ens-resolution.md)                   | ENS CCIP-Read stealth-address resolution on Sepolia                                                                            |
|                 | [`bridge/tee-operations.md`](bridge/tee-operations.md)                   | TEE signer operator runbook (oxide)                                                                                            |
| **Fees**        | [`fees/fpc.md`](fees/fpc.md)                                             | ObsidionFPC ZK-sponsored fee payment (`fee_entrypoint_sponsor_zk`, `sponsor_call_zk`)                                          |
| **Paylink**     | [`paylink/paylinks.md`](paylink/paylinks.md)                             | Paylink escrow system — 2 flavours (direct/email)                                                                              |
|                 | [`paylink/paylink-contracts.md`](paylink/paylink-contracts.md)           | On-chain escrow contracts — shared note + library, deposit, per-flavour claim, refund, nullifier model                         |
|                 | [`paylink/zkjwt-proof-caching.md`](paylink/zkjwt-proof-caching.md)       | Caching + reuse-validating the email flavour's zkJWT proof (registry re-check, TTLs, claim flow)                               |
| **Messaging**   | [`messaging/xmtp.md`](messaging/xmtp.md)                                 | XMTP off-chain messaging: discovery + transfer notifications                                                                   |
| **Scorecards**  | [`../scorecards/README.md`](../scorecards/README.md)                     | Per-component state of the system — CI/CD, security, observability, scalability, resilience; the zk.money half of oxide's exercise (top-level `scorecards/`, mirroring oxide) |
| **Conventions** | [`conventions/sequence-diagrams.md`](conventions/sequence-diagrams.md)   | Authoring GitHub-renderable Mermaid sequence diagrams                                                                          |
| **Proposals**   | [`proposals/`](proposals/)                                               | Forward-looking, not-yet-built ideas (clearly labeled)                                                                         |

## Proposals

Speculative / not-yet-implemented designs live under `proposals/` so they aren't
mistaken for shipped behavior:

- [`proposals/deposit-from-l2.md`](proposals/deposit-from-l2.md) — extending deposits to EVM L2s (Arbitrum/Base).
- [`proposals/paylink-ideas.md`](proposals/paylink-ideas.md) — universal payment links, auto-portal addresses, UltraTag, offramp integrations, claim-flow UX tree.

## Conventions for this tree

- One folder per subsystem; specs live next to the related ops/guide docs.
- Deprecated/superseded material is **deleted**, not archived in place — git
  history preserves it.
- When a doc reflects a Notion spec, keep the repo copy authoritative and accurate
  to the code; note the Notion source at the top.
