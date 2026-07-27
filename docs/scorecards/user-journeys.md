---
title: User journeys
---

# User Journeys

The end-to-end paths people take through zk.money. Each ends when the person can see and spend the
result, not when a call returns.

The **Components** column is what makes a journey useful on a scorecard: an alert that covers a
journey has to cover every group in its row.

| #   | Journey                          | Ends when                                                          | Components                                                                                       |
| --- | -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| 1   | Onboard and claim a tag          | the tag resolves and the account can send                          | client, account service, domains (passkey RP), wallet contracts, oxide `Registry`                 |
| 2   | Receive from an Ethereum address | the deposit is a spendable private note                            | client, oxide resolver + relayer + portal/pool, oxide TEE, backend (address registry)             |
| 3   | Send to a tag                    | the recipient sees the note                                        | client, wallet contracts (account, FPC), oxide resolver, oxide TEE                                |
| 4   | Create and share a paylink       | the recipient has claimed it                                       | client, wallet contracts (paylink escrow), domains (`paylink.zk.money` + AASA)                    |
| 5   | Claim an email paylink           | the claimer holds the funds                                        | client, wallet contracts (paylink email + zkJWT), backend (email-registry / JWK cron), domains    |
| 6   | Request a payment                | the payer has paid and the requester sees it                       | client, domains (`/request` universal link), wallet contracts                                     |
| 7   | Withdraw to L1                   | ETH/tokens land in the L1 account                                  | client, oxide portal + relayer + TEE, wallet contracts                                            |
| 8   | Add a contact by QR / link       | both sides can pay each other                                      | client, domains (`{name}.zk.money/connect`) — serverless, no backend                              |
| 9   | Pay a fee with no fee juice      | the tx is included                                                 | client, wallet contracts (ObsidionFPC / ClaimFPC), backend (fees, App-Attest approval)            |
| 10  | Migrate to a new generation      | the balance is spendable on the new stack and deposits route there  | client, wallet contracts, account service (`updateUserL2Address`), backend (address registry)      |
| 11  | Recover onto a new device        | the same balance and history are visible again                     | client, domains (passkey RP), local-state backup — **no shipped path on web; iCloud POC on iOS**   |

Journey 11 is the one with no owner and no implementation on either client. It is the escape hatch
behind the Tier justification on several cards, which is why the missing **Docs / Recovery Kit**
card matters.
