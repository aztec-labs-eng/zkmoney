---
title: Payment requests and contact codes
---

# Payment requests and contact codes

A payment request, a split share, a decline and "I paid another way" are encrypted posts on the L2 `Noticeboard`. No messaging network carries them. [The proposal](../proposals/onchain-payment-requests.md) holds the message formats, the tags, the sizes and the privacy rules. This page says what the wallet does with them.

## Payment requests

A request is a message. Paying it is an ordinary L2 send, with no escrow and no request contract.

### Sending

`packages/wallet-features/src/flows/contacts/requestPosts.ts` sends a request or a decline. Each send is one Operation and one sponsored transaction with two posts: the message to the other account, and the account's own copy or a filler. The own copy brings a sent request back on a new device. The request's row is saved with its Operation, so the row shows sending, or failed with Retry, and a retry keeps the request's id. A declined request closes once its message lands, so a decline that failed leaves the request open.

### Finding new messages

The `requestScan` Task (`packages/front-core/src/engine/messaging/requestScan.ts`) runs when the wallet opens and then once a minute. Each pass reads a limited number of messages. It then makes one Registry read for each name and one split read for each share in them. It saves the position it reached in the same write as the rows it found, so the next pass reads only what is new. A request counts only when the address that sent it belongs to the tag it names. A decline counts only when it comes from the account that was asked.

### Fulfillment

Fulfillment is read on-chain and never stored. `resolveRequests` in front-core's `engine/messaging/requests.ts` reads a request as paid while its payment exists: an incoming request while a send carrying its id in `Transfer.meta` has not failed, and an outgoing request, whatever the user or the payer did to it since, while a verified receive carrying its id covers the token and amount and, for a contact request, comes from that contact. It compares request ids in the form `Transfer.meta` reads back, so a request an older build stored under a shorter spelling still meets its payment. A zero id meets it only on the installation that paid, since no send carries a zero id. A paid request cannot be cancelled or declined. Link requests accept any verified payer, and a claimed deposit to a request link's address pays one request there. A payment the network reverts leaves the request unpaid again. A receive that pays an outgoing request makes its payer a full contact. The transfer itself is discovered by the chain scan.

### Requests from non-contacts

Anyone who knows a tag can send that wallet a request. A requester whose tag is not an L2 contact the user added is a non-contact. The web wallet keeps their requests out of Activity, Home and the Send screen's recent people, and lists them on a separate page, `/requests/non-contacts`, linked from Contacts and Settings. The wallet decides who is a contact each time it draws a list, so saving the requester moves their requests to Activity. Paying a request from a non-contact saves the requester as a contact once the send lands; a cancelled, failed or unconfirmed send does not. Like Activity, the page leaves out a request that a pending or successful send already answered. While the wallet cannot read the contact book or the sends, Activity, Home and the page list no incoming requests and say they cannot be loaded, and the wallet retries the read.

The transfer scan adds the sender of an incoming transfer to the contact book with `autoAdded` set. That sender is still a non-contact, so sending funds does not let someone send requests as a contact. Paying one of their requests or a QR handshake with them clears the flag, but only when the tag matches the row's tag as well as the address. Adding a different tag at that address from search or a pay flow replaces the row; a QR handshake with a different tag leaves it flagged and adds nothing. Senders the scan added before the flag existed have no flag and count as contacts.

The Settings toggle "Allow requests from people not in your contacts" is the `allowNonContactRequests` local config key. It is on by default and applies to the device, not the account. When it is off:

- The scan drops a new request from a non-contact and moves its position past it, so turning the toggle back on does not bring the request back.
- The separate page and its links show no requests. Requests stored before the toggle was turned off appear again when it is turned back on.

If the contact book cannot be read, the scan stores the request. The page still hides it while the toggle is off.

Declining a request from a non-contact sends the same `declined` message as any other decline.

## Incoming transfers

The sender packs its bare tag (and any memo / payment-request id) into the on-chain `Transfer.meta` passthrough (`packages/sdk/src/services/token/transferMeta.ts`), and the recipient's `transferScan` Task (`packages/front-core/src/engine/transfers/transferEvents.ts`) polls the wallet's own private `Transfer` events from a persisted block cursor. Discovery needs no sender registration: the token's unconstrained delivery establishes a non-interactive handshake on the standard `HandshakeRegistry` inside the transfer transaction, and the recipient's PXE sync reads handshakes addressed to it back off the registry.

The claimed tag is display attribution only. The scanner forward-resolves it through the Registry and keeps it only when it resolves to the on-chain `Transfer.from`; otherwise the row shows the raw sender address and no contact is auto-added. The funds are credited either way — the note is real regardless of what the meta claims.

## Contact codes

A contact code is serverless: there is no upload, lookup endpoint or server-side revocation.

The sharer creates `{name}.zk.money/connect#<base64url-cbor>`. The fragment contains the complete packet, and the scanner reads no identity from the host. `packages/front-core/src/core/handshake/handshakeInlineCodec.ts` decodes it locally. The integer-keyed CBOR packet includes a format/chain version, `kind: "handshake"`, the sharer's bootstrap owner, a fresh UUID, and optional tag, L1 stealth address, L2 address and mint time. A packet with no tag has lower trust and supports non-discoverable users. Decode fails closed on malformed or unknown data.

The wallet only scans. It mints no handshake links. The scanner cross-checks a tagged packet through the Registry, and adds the sharer as a contact or pending handshake. It refuses a registered tag whose record names other addresses or another rollup, and it refuses when the Registry read fails, so the user can try again. If a stored contact under another tag has the same address or name, the scanner adds nothing and names that contact. The sharer learns nothing about the scan.

The inline packet is unencrypted and cannot be revoked. Anyone who sees a packet containing an L2 address learns that address permanently. The fragment is not sent in the HTTP request, but clients can still copy or log it, and recipients can share it.
