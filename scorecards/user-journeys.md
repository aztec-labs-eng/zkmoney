---
title: User journeys
---

# User Journeys

> **Dated snapshot (2026-08-13).** Since this audit the address-registry server was decommissioned: the config profile is now the only boot source and `packages/backend/address-registry` is the deployed-contracts ledger alone. The findings below describe the system as it was at the audit date.

These are the end-to-end paths that people take through zk.money. Each journey ends when the person
can see and spend the result, not when a call returns.

The **Components** column makes a journey useful on a scorecard: an alert that covers a journey must
cover every group in its row. See [`glossary.md`](glossary.md) for any unfamiliar term.

| #   | Journey                          | Ends when                                                          | Components                                                                                       |
| --- | -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| 1   | Onboard and claim a tag          | the tag resolves and the account can send                          | client, account service, domains (passkey [RP](glossary.md#rp-relying-party)), wallet contracts, oxide `Registry`                 |
| 2   | Receive from an Ethereum address | the deposit is a spendable private note                            | client, oxide resolver + relayer + portal/pool, oxide [TEE](glossary.md#tee-trusted-execution-environment), backend (address registry)             |
| 3   | Send to a tag                    | the recipient sees the note                                        | client, wallet contracts (account, FPC), oxide resolver, oxide TEE                                |
| 4   | Create and share a paylink       | the recipient has claimed it                                       | client, wallet contracts (paylink escrow), domains (`paylink.zk.money` + [AASA](glossary.md#aasa-apple-app-site-association))                    |
| 5   | Claim an email paylink           | the claimer holds the funds                                        | client, wallet contracts (paylink email + [zkJWT](glossary.md#zkjwt)), backend (email-registry / [JWK](glossary.md#jwk-and-jwks) cron), domains    |
| 6   | Request a payment                | the payer has paid and the requester sees it                       | client, domains (`/request` universal link), wallet contracts                                     |
| 7   | Withdraw to L1                   | ETH/tokens land in the L1 account                                  | client, oxide portal + relayer + TEE, wallet contracts                                            |
| 8   | Add a contact by QR / link       | both sides can pay each other                                      | client only — the `{name}.zk.money/connect` payload is decoded on-device; no DNS, no backend       |
| 9   | Pay a fee with no fee juice      | the tx is included                                                 | client, wallet contracts (ClaimFPC)                                                               |
| 10  | Migrate to a new generation      | the balance is spendable on the new stack and deposits route there  | client, wallet contracts, account service (`updateUserL2Address`), backend (address registry)      |
| 11  | Recover onto a new device        | the same balance and history are visible again                     | client, domains (passkey RP), local-state backup — **no shipped path on web; iCloud POC on iOS**   |

Journey 11 has no owner and no implementation on either client. Several cards use it as the recovery
path in their Tier justification. This is why the missing **Docs / Recovery Kit** card matters.
