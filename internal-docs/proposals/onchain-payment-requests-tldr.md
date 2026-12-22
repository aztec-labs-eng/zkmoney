---
title: On-chain payment requests, in short
description: The proposal to replace XMTP with encrypted posts on the L2 Noticeboard, in two minutes
status: Draft
---

# On-chain payment requests, in short

A short version of the [full proposal](./onchain-payment-requests.md).

## Summary

XMTP Labs shuts down its hosted networks on February 1, 2027. Requests, split shares and replies become encrypted, sponsored posts on the `Noticeboard`. Payments and contracts do not change, and reminders go away. ZKM-2800 may remove in-app requests.

## How each case is handled

| Case | What happens on chain |
|---|---|
| Request to one person | One transaction posts the payer's copy, under the pair's next shared-secret tag, and the requester's own. |
| First request to a stranger | The payer's copy uses a tag from their address. |
| Decline | The payer posts it to the requester from their account. Nobody else can decline for them. |
| Split by tag | One transaction publishes the split and posts to up to 10 people. |
| Split by link | One transaction publishes the split. |
| Paying from a zk.money balance | The transfer carries the request id, which marks it paid. |
| Paying from an Ethereum wallet | Only the first deposit to the split's own address matches by itself. |
| Paying by bank with no account | The payer's browser posts a report. The requester confirms the funds arrived. |
| A new device | The wallet finds requests, replies and splits, but not single request links. |

If a link lists a bank, each untagged share needs a voucher. It uses one of the requester's 100 free daily transactions, even if unspent.

## What a message holds

A request holds what a request link holds today. A split share points to the split's record, so tagged payers can open the whole split.

## Benchmarks

| Transaction | Browser engine, 8 threads |
|---|---:|
| Request to one person | 2.7 s |
| Split with 10 people by tag | 3.9 s |
| Transfer, from an earlier run on a busier machine | 6.6 s |

These are proving times in Node on an Apple M5 Pro. The network, block time, real browser tabs, phones and a new payer's first page load are not measured.

## Privacy

A post shows no sender or recipient. Anyone who knows an address can count its first requests. The Aztec node can group a wallet's tags.

## What changes in the app

An open wallet scans once a minute. Web and mobile should change in one release, because builds with and without XMTP do not see each other's requests.

## Alternatives considered

The `LinkLocator` alone cannot reach strangers. A handshake adds a contract change but no privacy. A new contract makes requests easy to tell apart.

## Open questions

1. Are requests links only, as ZKM-2800 says?
2. Do we match other deposits by hand, an address per share, or digits in the amount?
3. Can signed-in users pay from an Ethereum wallet?
4. Does a request show its original currency, at a fixed rate?
5. Is hiding a split's size worth more DA gas?
6. Who does the security review that first-request encryption still needs?
7. Does an unanswered request close by itself?

## Proposed stack

The order is SDK, front-core, requests, splits, vouchers, then XMTP removal. The SDK message module and front-core codec exist, but the app still uses only XMTP.

Each case has a test in `packages/front-core/test/e2e/onchainRequests.e2e.ts`. One has six people pay off a split in four ways. Run `pnpm test:e2e:onchain-requests`.
