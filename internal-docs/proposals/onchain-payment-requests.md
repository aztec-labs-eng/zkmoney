---
title: On-chain payment requests
description: Replace XMTP for payment requests, split shares and replies with encrypted posts on the L2 Noticeboard
status: Draft
---

# On-chain payment requests

Written 2026-12-21. Revised 2026-12-22. The [short version](./onchain-payment-requests-tldr.md) covers each section in a few lines.

## Summary

XMTP Labs [shuts down its hosted networks on February 1, 2027](https://blog.xmtp.org/self-hosted-xmtp/), and zk.money does not host its own. This proposal moves what XMTP carries onto Aztec. Requests, split shares and replies become encrypted posts on the `Noticeboard`, a contract the wallet already uses for account recovery. The feature keeps its shape, and no contract changes.

- **Sponsored.** Every message goes out in a sponsored transaction, with no passkey prompt. One transaction can carry many messages.
- **Two posts for a request.** One is for the payer. The other is the requester's own copy, for their next device.
- **Payments do not change.** A payment already carries its request id on chain, and that is what marks a request paid.
- **Decline stays.** It is a transaction too.
- **Reminders go away.** They are easy to include: a reminder is one more post with the same request id, at the cost of a request. We leave them out because they add little. The payer's wallet already knows what is unpaid, so it can show that itself, for example in a daily summary.

One open question decides how much of this is built. On December 22, ZKM-2800 recorded that requests become links only, with no in-app requests. This design still covers in-app requests. See [Open questions](#open-questions).

## How each case is handled

### A request to one person

```mermaid
flowchart TD
  A["Alice requests $25 from Bob"] --> B{"Is there a confirmed transfer or request between them?"}
  B -->|No| C["Use the tag of Bob's address"]
  B -->|Yes| D["Use the next tag of their shared secret"]
  C --> E["One transaction posts Bob's copy and Alice's own copy"]
  D --> E
  E --> F["Bob's wallet finds the request on its next scan"]
  F --> G{"What does Bob do?"}
  G -->|Pays| H["His transfer carries the request id"]
  G -->|Declines| I["He posts a decline to Alice, which proves it is from him"]
  G -->|Nothing| J["The request stays open"]
  H --> K["Alice's wallet shows it paid"]
  I --> L["Alice's wallet shows it declined"]
```

### How a wallet finds a new request

Bob's wallet can compute the shared secret of the two accounts as soon as it knows Alice's address. A transfer between them, in either direction, already gives it that address, and so does an earlier request. Alice then uses the next tag of their shared secret.

With no transfer or request between them, the request goes under a tag that comes from Bob's address, so his wallet can look for it without knowing Alice. Its content is encrypted to him and names her account. When Alice's wallet is not sure, for example before a new device has read its history, it uses this tag too, because Bob always reads it.

The same rule covers every message from one account to another, so a decline uses it too. Once Bob has a request from Alice, he uses a tag of their shared secret, because she kept her own copy and knows to look for his answer.

A paylink does not count, because its payment comes from the link's escrow and not from Alice's account.

```mermaid
flowchart TD
  A["Bob's wallet scans while it is open"] --> B["Read the tag of his own address"]
  A --> C["Read the next tags of each person he has a transfer, request or split with"]
  B --> D{"A first request from someone new?"}
  D -->|Yes| E["Open it, check who sent it, and show the request"]
  E --> F["Add the sender to the people it watches"]
  F --> C
  C --> G{"A new request?"}
  G -->|Yes| H["Show the request"]
```

One read of the node covers 25 people, at four tags each, so the cost grows with the number of people in Bob's history. Four tags at a time also means that a message still arrives when a reorg drops the one before it. The proposed pace is once a minute while the wallet is open, and once when it opens.

The code in this PR reads from the first message each time. `requestScan` must save where it got to, so that a scan reads only what is new. It also needs a limit on each pass, because anyone who knows Bob's address can post junk under its tag.

A stranger can send a request, as today. The non-contacts page and today's limits on incoming requests still apply. Cancel stays local.

### A split

```mermaid
flowchart TD
  A["Alice creates a split"] --> B["Publish the split's record, as today"]
  B --> C{"Who is each share for?"}
  C -->|"A zk.money tag"| D["Post the share to that person"]
  C -->|"A typed name"| E["Alice sends them the link"]
  C -->|"An open place"| E
  E --> F{"Does the split list a bank or other way to pay?"}
  F -->|Yes| G["Add a voucher for that share"]
  F -->|No| H["Nothing more to send"]
```

The record and the posts go in one transaction. A split needs no own copies: Alice's next device finds the record from her master secret, as it does today. Her wallet also reads the tags of the people named in it, so that it finds their answers.

Only the person a share is for can decline it. The decline comes from their account, and Alice's wallet checks that the account holds the tag on that share.

| Split | Transactions |
|---|---:|
| 10 people by tag | 1 |
| 16 people by tag, longest names and notes | 2 |
| 10 open places, no other way to pay | 1 |
| 10 open places, with a bank account listed | 3 |

The link works after the first transaction. Vouchers can finish in the background.

### Paying a share, and matching the payment

```mermaid
flowchart TD
  A["Someone opens their share"] --> B{"How do they pay?"}
  B -->|"zk.money balance"| C["The transfer carries the share's request id"]
  B -->|"Crypto wallet"| D["Deposit to an address of Alice's"]
  B -->|"Bank, Venmo or Revolut"| E["They tap I've paid"]
  C --> F["The share shows paid"]
  D --> G{"Is it the split's own address, used once?"}
  G -->|Yes| F
  G -->|No| H["Alice marks the share paid by hand"]
  E --> I["Their browser posts a report with the voucher"]
  I --> J["Alice confirms that the funds arrived"]
  J --> F
```

Each share has its own request id, which comes from the split's link and the share's number. That is how a transfer or a report finds its share.

A deposit carries no request id. Today XMTP reports which address a payer used. Without it, only the first deposit to the split's own address matches by itself. See [Open questions](#open-questions) for a way to match the rest.

### A payer with no account reports a bank payment

```mermaid
flowchart TD
  A["Alice's wallet derives a key from the share's request id"] --> B["It gives that key one of her sponsored transactions, as a voucher"]
  B --> C["The payer opens the link"]
  C --> D["Their browser derives the same key"]
  D --> E["They pay by bank and tap I've paid"]
  E --> F["The browser posts the report, and the voucher pays for it"]
  F --> G["Alice's wallet finds the report and asks her to confirm"]
```

The key is never deployed as an account. There is no signup and no passkey. Paylinks pay for a claim with a voucher in the same way.

- **When.** The wallet adds a voucher only when the link lists another way to pay, and the share is not for a zk.money tag.
- **Cost.** Each voucher uses one of the requester's 100 free transactions of the day, even if nobody spends it.
- **Accepted risk.** Anyone with the link can use up a voucher or report a share as paid. They gain nothing, because the requester still confirms, and can mark a share paid without a report. This does not extend to a decline, which takes effect at once. A payer with no account cannot send one.

### A new device

```mermaid
flowchart TD
  A["Alice signs in on a new device"] --> B["Read her own copies: requests she sent"]
  A --> C["Read the tag of her address: people who wrote to her"]
  A --> T["Rebuild her transfers, as today"]
  C --> D["Read the next tags of everyone found"]
  T --> D
  A --> E["Read her splits, as today"]
  B --> F["Read the replies to each request"]
  D --> F
```

None of this needs her contacts, which are not backed up. A single request link does not come back, because its key is random.

### The test for each case

Each case is one test in [`onchainRequests.e2e.ts`](../../packages/front-core/test/e2e/onchainRequests.e2e.ts), under a heading of the same name. The tests run the SDK and front-core code that the wallet would use, on a light node. Every person has their own PXE, and reads everything from the chain.

| Case | Test |
|---|---|
| First request to a stranger, found by their address | reaches a new account from someone it has no history with, by its address |
| Later request, found by the shared secret | reaches someone after an earlier request, by their shared secret |
| A transfer in either direction counts as history | reaches someone *the requester paid* before, by their shared secret, and the same for someone *who paid the requester* |
| Open, then paid | stays open until the payer answers, then shows as paid by the payer's transfer |
| Declined | shows as declined after the payer declines it |
| Split by tag | tells ten tagged people in the transaction that publishes it |
| Answers to a split, and who may decline | hears back from the people it tagged, and lets each decline only their own share |
| Split by link | opens from its link alone, for a typed name or an open place |
| Bank report with no account, on a voucher | lets a payer with no account report a bank payment, once, on the requester's voucher |
| Every way to pay a share | collects every share of a bill from six people who pay in four ways |
| New device | finds the requests the account sent, their answers, and the requests it received |
| Posts look alike | makes a first request, a later one, a decline and a bank report look the same |

In the six-person split, two people have tags and pay from their balances. One pays from an Ethereum wallet. One has an account that the requester does not know the tag of, and pays from the link. Two pay by bank and Venmo, and the requester confirms both. The test ends with every share paid in the published record.

These parts have no test here:

- The scan's schedule, notifications and screens do not exist yet.
- A test for a deposit to an address other than the split's own waits for open question 2.
- The relayer's sweep is a direct call, because the light node has no relayer.
- A new device's read of its splits is unchanged. `splits.test.ts` in `packages/wallet-features` covers it.

## What a message holds

Both objects exist today, so the design reuses their codecs. The types below are the decoded form. On chain, each one is a CBOR array, encrypted, in a private log of the `Noticeboard` or, for a split's record, the `LinkLocator`. None of them goes into the token's `Transfer` event, which carries only the request id and the note.

```ts
type Message =
  | { type: "request"; request: Request } // to the payer
  // to the requester's next device, "to" is whom the request went to
  | { type: "ownCopy"; request: Omit<Request, "requesterTag">; to: { tag: string; address: string } }
  | { type: "splitShare"; splitSeed: Uint8Array; share: number } // to each tagged payer
  | { type: "declined"; requestId: string } // to the requester, from the payer's account
  | { type: "paidAnotherWay"; method: number } // to the requester
```

The own copy keeps the payer's address, because a tag can move to another address, and the shared secret belongs to the address. It leaves out the requester's own tag to make room.

A `paidAnotherWay` report does not repeat the request id, because its tag comes from that id.

### One to one: `Request`

This is `RequestInlinePacket`, which request links carry today, without the token's symbol and decimals. A wallet accepts a request only for its own token, so it already knows both.

```ts
interface Request {
  requestId: string // the payment carries it back
  requesterTag: string // who is paid
  amountAtomic: bigint // 0 means any amount
  tokenAddress: string // gives the symbol and the decimals
  networkId: string
  note?: string
  expiresAt?: number
  payDetails?: { seed: string; methods: number[] } // bank and other ways to pay, links only
}
```

The wallet takes both from its deployment config, and the page for a payer with no account reads `decimals()` from the L1 token, as it does today. Only builds that are already released are a concern: they read a link with no decimals as 6, and DAI has 18. Request links therefore get a new format number, so that those builds refuse the link and do not show a wrong amount. Posts are new, so no released build reads them.

### One to many: `Split`

The record is published once, under the split's link, and does not change from today. Each tagged person gets only `splitSeed` and `share`, and their wallet reads the rest from the record.

```ts
interface Split {
  createdAt: number
  note: string
  token: { address: string; decimals: number; symbol: string }
  // The address guards against the tag moving to someone else. The name is optional, for payers who do not know the tag.
  requester: { tag: string; address?: string; name?: string }
  mineAtomic: bigint // the requester's own part
  shares: {
    payer: { tag: string } | { name: string } | { open: true }
    amountAtomic: bigint
    state: "owed" | "paid" | "paidOutside"
  }[]
  payDetails?: { seed: string; methods: number[] }
  deposit?: { address: string; deployment: string }
  cancelled: boolean
}
```

A tagged payer can therefore open the whole split. Today they get only their own share, while anyone with the link sees everything.

### Sizes

| Message | Typical | Longest | Room |
|---|---:|---:|---:|
| Request to a person | about 160 bytes | 307 bytes | 355 bytes |
| Own copy | about 195 bytes | 343 bytes | 355 bytes |
| Split share | 23 bytes | 24 bytes | 355 bytes |
| Declined | 39 bytes | 39 bytes | 355 bytes |
| Paid another way | 4 bytes | 5 bytes | 355 bytes |
| Split record, 3 people | 224 bytes | | 1,380 bytes over 4 parts |
| Split record, 10 people | 385 bytes | | 1,380 bytes over 4 parts |

Every post is padded to the same length, so its size says nothing about its type.

### Tags

| Message | Its tag comes from |
|---|---|
| Request, share or decline to someone with no transfer or request between them | The recipient's address |
| Any other request, share or decline | The shared secret of the two accounts, and a counter |
| Own copy | The requester's master secret and a counter, as split links do today |
| Paid another way | The request id |
| Split record | The split's link, as today |

The own copy does not use the tag that a transfer's own copy uses. The PXE computes that one, from the account's shared secret with itself. The `Noticeboard` takes finished tags, so the wallet computes them.

## Benchmarks

Measured on December 22, 2026, on an Apple M5 Pro, except the two comparison rows, which come from an earlier run on a busier machine. Each time is the median of 3 runs after a warm-up, and covers execution, witness generation and the proof. It leaves out the network and the wait for a block.

| Transaction | Native, 8 threads | Browser engine, 8 threads | Browser engine, 4 threads |
|---|---:|---:|---:|
| Request to one person | 1.7 s | 2.7 s | 3.4 s |
| Bank payment report, on a voucher | 1.7 s | 2.7 s | 3.4 s |
| Request link with a voucher | 1.9 s | 3.0 s | 3.9 s |
| Split with 10 people by tag, padded | 2.8 s | 3.9 s | 5.0 s |
| Vouchers for 5 shares | 3.0 s | 5.2 s | 6.2 s |
| Short link, for comparison | 2.0 s | 3.8 s | 3.6 s |
| Transfer, for comparison | 3.1 s | 6.6 s | 6.8 s |

The browser engine is the WebAssembly prover that the web wallet uses, run in Node. A real browser tab, a phone, and the first page load of a payer with no account are not measured.

| Transaction | Gates | DA gas | L2 gas |
|---|---:|---:|---:|
| Request to one person | 209,055 | 1,888 | 488,700 |
| Bank payment report, on a voucher | 209,055 | 1,888 | 488,700 |
| Request link with a voucher | 237,401 | 2,528 | 525,600 |
| Split with 10 people by tag, padded | 406,948 | 10,592 | 528,700 |
| Vouchers for 5 shares | 397,048 | 4,288 | 569,900 |
| Short link, for comparison | 204,155 | 1,344 | 486,200 |
| Transfer, for comparison | 449,655 | 4,224 | 595,300 |

All are under the sponsor's limit of 16,000 DA gas and 2,450,000 L2 gas. A split whose record fits one log is a little cheaper: 380,200 gates and 2.6 s native, for 10 people with short names. To repeat the runs, from `packages/front-core`:

```shell
BENCH=1 BENCH_BB=NativeUnixSocket pnpm test:e2e:onchain-requests --disableConsoleIntercept
BENCH=1 BENCH_THREADS=4 pnpm test:e2e:onchain-requests --disableConsoleIntercept
```

## Privacy

XMTP shows its operator who talks to whom, when, and on how many devices. A post shows none of that: it has no sender or recipient, and a request, a decline and a paid report look the same on chain. A first message carries a one-time public key in the open, so the wallet picks keys and encrypts the other messages in a way that leaves no visible difference. The security review should cover this too.

What still shows:

- **First requests to one person share a tag.** Someone who knows an address can count the first requests to it, but not read them or see who sent them.
- **A link with a voucher** looks different from one without.
- **A split's size** shows as a range, 1 to 8 people or 9 to 16, if we pad it.
- **The Aztec node** that serves a wallet can group the tags it asks for.

## What changes in the app

- A request takes a few seconds to prove and then a block. The form closes at once, and the row shows sending, then sent, or failed with a retry.
- `RequestBroadcaster` and `RequestReceiver` keep their steps and stop using XMTP. A `requestScan` **Task** replaces the XMTP inbox.
- A paid link can show as a paid request in both people's chats, from the request id in the payment. Today both chats show it as a plain payment.
- Notifications come from the scan. Each side has a post to find, so each side can be told.
- The XMTP client, device sync, connect-back message, reminders and deposit address reports go away, on web and mobile.
- Web and mobile should change in the same release, before February 1, 2027. A build with XMTP and one without do not see each other's requests.

## Alternatives considered

- **Only the `LinkLocator`.** It carries one record per call, so a split needs up to 4 transactions, and a stranger's request cannot be found.
- **The handshake contract for a first request.** A handshake tells the recipient who will write to them, under a tag that comes from their address. A first request does that itself, so a separate handshake adds a step and a contract change but no privacy. The handshake that a transfer opens cannot be reused as it is: the registry gives each contract its own version of the secret, and the token's version does not fit the `Noticeboard`.
- **A new requests contract.** It adds a contract, and it makes requests easy to tell apart on chain.

## Open questions

1. **Links only?** ZKM-2800 says that requests become links, with no in-app requests. If so, requests to a person, their own copies and declines go away, and people named in a split get the link. Split records, vouchers and bank payment reports stay.
2. **Matching deposits.** Three choices: confirm by hand, give each share its own address, or put digits of the request id in the exact amount asked. The last needs no message, but fails when a payer types the amount.
3. **Pay with a wallet, for signed-in users.** Today they pay from their balance or add funds first. The pay screen exists for payers with no account. The work is to offer it, and to add a reply that carries the deposit address, so that the payment matches.
4. **Expense currency.** Should a request show the original amount, such as €20, beside the dollars? The proposal is to fix the rate when the request is made and store it in the request. Both codecs then need a new format, because today's builds refuse fields they do not know.
5. **Padding.** Is hiding the size of a split worth 3,264 more DA gas for 10 people? The benchmarks include it.
6. **Security review.** Who reviews the encryption of a first request, and how it proves its sender? It must not ship before that.
7. **Default expiry.** Should an unanswered request close by itself?

## Proposed stack

1. SDK and front-core: the messages, their tags and codec, and the tests above. This PR. Nothing in the app calls them yet.
2. Front-core: `RequestBroadcaster` and `RequestReceiver` over posts, and `requestScan` with its saved position and limits.
3. Wallet-features: requests and declines.
4. Wallet-features: split shares in the split's own transaction.
5. SDK and wallet-features: vouchers and bank payment reports. `findLinkPayloads` must also page, because a split stops updating after 20 logs.
6. Removal of XMTP and reminders.
