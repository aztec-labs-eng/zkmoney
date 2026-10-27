---
title: XMTP Off-chain Messaging
---
# XMTP Off-chain Messaging

The wallet uses [XMTP](https://xmtp.org) to deliver peer-to-peer messages outside the Aztec protocol. Delivery is best-effort. The messaging system has three parts:

1. **Registry-based recipient discovery** — before sending an XMTP notification, the wallet resolves a tag through the oxide Registry to the recipient's account, then reads that account's `bootstrapOwner()`. That address is the recipient's messaging address.
2. **Payment requests** — XMTP carries `request` and `request-declined` lifecycle messages for requests sent to contacts; fulfilment is joined from the on-chain transfer `meta`.
3. **ConnectBack discovery** — a serverless QR/link packet contains the sharer's XMTP handle. The scanner returns a one-time UUID over XMTP so both users can add each other.

Transfers themselves never ride XMTP — see "Incoming transfers are chain-native" below. XMTP only transports these messages. It does not prove payments or identity. The wallet checks tag claims against the Registry.

> Source of truth: `packages/sdk/src/xmtp/*` (identity, codecs, and builders), `packages/front-core/src/core/services/RegistryTagResolver.ts` (tag reads), `packages/front-core/src/core/handshake/*` (serverless link codec and flow), `packages/front-core/src/xmtp/*` (transport ports, broadcasters, receivers, and inbox driver), and `packages/web-wallet/src/platform/xmtp/*` (browser client and lifecycle).

## Identity derivation

The wallet's XMTP identity is its bootstrap EOA, `deriveBootstrapKey(masterSecret)` in `packages/front-core/src/oxide/oxideAccountKeys.ts`: a secp256k1 key domain-separated from the master secret, and the key oxide fixes at registration as `OxideAccount.bootstrapOwner()`. It is the inbox's only identity, so it is also the inbox's recovery identifier. The wallet signs XMTP identity messages locally with EIP-191. Anyone with the master secret can derive the key.

The xmtp-bot derives its own key with `deriveXmtpSigner` in `packages/sdk/src/xmtp/xmtpCrypto.ts`; that key is also its account's bootstrap owner.

## Client ownership and lifecycle

The web client is `WebXmtpClient` in `packages/web-wallet/src/platform/xmtp/WebXmtpClient.ts`, over the XMTP browser SDK. A cold start uses `Client.create`; a warm start uses `Client.build` with the per-account cached `xmtp.v2.inboxId.<xmtpAddress>`. The browser SDK's OPFS database allows a single connection, so `packages/web-wallet/src/platform/xmtp/xmtpLifecycle.ts` lets one visible tab own the client.

Front-core does not implement the client. It owns the platform-neutral `XmtpClientManagerLike` interface in `packages/front-core/src/xmtp/types.ts` and `XmtpInboxReceiverDriver` in `packages/front-core/src/xmtp/inboxDriver.ts`. `WebXmtpClient` implements this interface.

The SDK encrypts its local message database with a 32-byte `dbEncryptionKey` derived from the master secret under the `xmtp-store` domain. It does not persist this key. It caches the inbox id in local storage. The master secret can recreate the identity, but it does not restore local message history or installation state.

## The bootstrap EOA is the messaging address

A wallet's messaging address is its bootstrap EOA (`deriveBootstrapKey(msk)`), the key oxide already fixes at registration: the `OxideAccount` is CREATE2 of it and exposes it as `bootstrapOwner()`. Nothing about XMTP is written to L1.

On the recipient side, the client is created with the bootstrap EOA as its signer, so the inbox's only identity is the address senders resolve. There is no link step and no per-inbox state beyond the cached inbox id.

For forward discovery, `RegistryTagResolver` resolves the tag to the account and returns `bootstrapOwner()` as `xmtpAddress`. `canMessage` is false until the recipient's wallet has started once, and the sender then skips the notification (the on-chain event still delivers the transfer).

Receivers prove a sender's tag by membership: the DM peer inbox's identities (`getDmPeerAddresses`) must include the bootstrap address the tag resolves to. A wallet inbox carries one identity, but XMTP lets an inbox hold several, so the check is on the list. A leaked bootstrap key can read the inbox; the key derives from the MSK, so this is the same compromise surface as the account itself.

## ConnectBack QR/link discovery

ConnectBack provides contact discovery. It is fully serverless: there is no server upload, encrypted blob, lookup endpoint, or server-side revocation.

The sharer creates `{name}.zk.money/connect#<base64url-cbor>`. The fragment contains the complete packet. `packages/front-core/src/core/handshake/handshakeInlineCodec.ts` decodes it locally. The integer-keyed CBOR packet includes a format/chain version, `kind: "handshake"`, the sharer's XMTP handle, a fresh UUID, and optional L1 stealth address, L2 address, and mint time. The scanner uses the tag in `{name}` for a Registry cross-check. The name-less `zk.money/connect#…` form has lower trust and supports non-discoverable users. Decode fails closed on malformed or unknown data.

The flow is:

1. The sharer records the fresh UUID in local `IssuedConnectStorage` and renders the inline link as a QR.
2. The scanner decodes the packet offline, cross-checks a tagged link through the Registry, and adds the sharer as a contact or pending handshake. If a stored contact under another tag has the same address or name, the scanner adds nothing, sends no ConnectBack and names that contact. Otherwise it sends the UUID to the packet's XMTP handle as `obsidion.xyz/connect-back:1.0`, encoded by `ConnectBackCodec`. If the send fails, the wallet stores it in `PendingConnectBackStorage` and retries on XMTP startup and later foreground transitions.
3. The sharer's `ConnectBackReceiver` matches the UUID against its local issued ledger and attributes the contact to the authenticated DM sender. It adds the scanner idempotently and removes the UUID. There is no server blob to revoke.

The wallet cannot reverse-resolve an XMTP address to a tag or L2 address. The sharer therefore stores the scanner as a non-routable `pending-handshake` contact keyed by the XMTP handle. A later Registry-backed L2 add can update the contact. A ConnectBack alone does not establish a verified payment route.

The inline packet is unencrypted and cannot be revoked. Anyone who sees a packet containing an L2 address learns that address permanently. The fragment is not sent in the HTTP request, but clients can still copy or log it, and recipients can share it.

## Incoming transfers are chain-native (no XMTP)

Transfers carry no XMTP message. The sender packs its bare tag (and any memo / payment-request id) into the on-chain `Transfer.meta` passthrough (`packages/sdk/src/services/transferMeta.ts`), and the recipient's `TransferEventScanner` (`packages/front-core/src/core/services/transactions/TransferEventScanner.ts`) polls the wallet's own private `Transfer` events from a persisted block cursor. Discovery needs no sender registration: the token's unconstrained delivery establishes a non-interactive handshake on the standard `HandshakeRegistry` inside the transfer transaction, and the recipient's PXE sync reads handshakes addressed to it back off the registry.

The claimed tag is display attribution only. The scanner forward-resolves it through the Registry and keeps it only when it resolves to the on-chain `Transfer.from`; otherwise the row shows the raw sender address and no contact is auto-added. The funds are credited either way — the note is real regardless of what the meta claims.

## Payment requests

Payment requests are shipped. A request is off-chain metadata plus a notification; fulfilling it performs an ordinary L2 send, with no escrow and no request contract.

### XMTP codec and lifecycle

`AztecPaymentRequestCodec` is in `packages/sdk/src/xmtp/AztecPaymentRequestCodec.ts`. Its XMTP content type is **`obsidion.xyz/payment-request:1.0`**. The `authorityId` (domain) is `obsidion.xyz`, the type is `payment-request`, the major version is 1, and the minor version is 0. The codec encodes a Zod-validated UTF-8 JSON union discriminated by `kind` and joined by `requestId`:

- `request` carries the requester tag, token, base-unit amount, decimals, network, and optional note/expiry.
- `request-declined` carries the request id and network.

`requestId` is a `0x`-hex BN254 field. Fulfilment has no XMTP message: the fulfilling L2 send carries the request id as the on-chain `Transfer.meta` reference entry.

Fallback text is generic: `Payment request` or `Request declined`. This keeps request details out of fallback rendering for clients without the codec.

### Delivery and verification

Front-core's `RequestBroadcaster` sends announcements and lifecycle signals. In the web wallet, `announceOutgoingRequest` in `packages/web-wallet/src/features/contacts/requestFlow.ts` resolves the contact's current `xmtpAddress`, builds the announcement, and sends it through `RequestBroadcaster`. Delivery is best-effort, so a local outgoing row remains stored when resolution or delivery fails. Shareable link requests have no fixed contact, so they are not announced. Their request data is included in the `/request#<fragment>` link instead.

`XmtpInboxReceiverDriver` sends inbound lifecycle messages to front-core's `RequestReceiver`. The receiver accepts a request announcement only when the claimed requester's Registry bootstrap address is on the authenticated XMTP peer's inbox. It accepts a declined signal only when the stored contact's bootstrap address is.

Fulfilment is read on-chain and never stored. `resolveRequests` in front-core's `engine/requests.ts` reads a request as paid while its payment exists: an incoming request while a send carrying its id in `Transfer.meta` has not failed, and an outgoing request, whatever the user or the payer did to it since, while a verified receive carrying its id covers the token and amount and, for a contact request, comes from that contact. A paid request cannot be cancelled, declined or reminded. Link requests accept any verified payer, and a claimed deposit to a request link's address pays one request there. A payment the network reverts leaves the request unpaid again. A receive that pays an outgoing request makes its payer a full contact. The transfer itself is discovered by the chain scan.

### Requests across the account's devices

Each device saves its request rows locally, so front-core's `RequestSync` copies them between the account's XMTP installations. The rows travel in the account's self-group: a group named `zk.money request sync` whose only member is the account's own inbox, so every installation of the inbox receives it. `WebXmtpClient.sendRequestSync` posts to the oldest such group and creates one when none exists. Two devices that create one at the same time post to the older one after their next sync.

The content type is **`obsidion.xyz/request-sync:1.0`** (`RequestSyncCodec` in `packages/sdk/src/xmtp/RequestSyncCodec.ts`). It carries up to 50 saved request rows. Its fallback text is `Payment request sync`, and it never asks for a push.

The `requestSync` runtime task runs every 15 seconds while the page is visible. It sends each saved row whose content differs from its sync mark, then marks the batch. The marks live in the requests store's `requestsSynced` records. A run with no live XMTP sender sends nothing, and a failed send leaves its rows for the next run.

`XmtpInboxReceiverDriver` passes each request-sync message to `RequestSync.process` with the sender's inbox. Copies from any other inbox are ignored, so only the account's own devices write its rows. Invalid rows are skipped. `Requests.merge` inserts missing rows and applies the `sync` event of `requestTransition` to known ones. The higher saved status wins in the order pending, cancelled, declined, paid. The earliest `createdAt` and the later reminder win, and `unlisted` and `shortLink` keep a value once one device sets it. `payerApproved` is not synced, because it records that this device made the payer a contact. Every other field keeps the saved value. The result does not depend on the order in which copies arrive, so every device ends with the same rows. A merged row saves with its sync mark in one batch. A device whose row kept state the copy lacked leaves its row unmarked, so it sends that row. A new installation receives earlier copies through the XMTP history archives.

Each device reads whether a request is paid from the chain, so the sync carries no payments. It also does not change what the other person sees: a decline reaches the requester only through the `request-declined` signal, which needs the requester's tag to resolve.

### Requests from non-contacts

Anyone who knows a tag can send that wallet a request. A requester whose tag is not an L2 contact the user added is a non-contact. The web wallet keeps their requests out of Activity, Home and the Send screen's recent people, and lists them on a separate page, `/requests/non-contacts`, linked from Contacts and Settings. The wallet decides who is a contact each time it draws a list, so saving the requester moves their requests to Activity. Paying a request from a non-contact saves the requester as a contact once the send lands; a cancelled, failed or unconfirmed send does not. Like Activity, the page leaves out a request that a pending or successful send already answered. While the wallet cannot read the contact book or the sends, Activity, Home and the page list no incoming requests and say they cannot be loaded, and the wallet retries the read.

The transfer scan adds the sender of an incoming transfer to the contact book with `autoAdded` set. That sender is still a non-contact, so sending funds does not let someone send requests as a contact. Paying one of their requests or a QR handshake with them clears the flag, but only when the tag matches the row's tag as well as the address. Adding a different tag at that address from search or a pay flow replaces the row; a QR handshake with a different tag leaves it flagged and adds nothing. Senders the scan added before the flag existed have no flag and count as contacts.

The Settings toggle "Allow requests from people not in your contacts" is the `allowNonContactRequests` local config key. It is on by default and applies to the device, not the account. When it is off:

- `RequestReceiver` drops a new request from a non-contact with `sender-not-admitted`, before the Registry binding check. The inbox driver advances past the message, so turning the toggle back on does not bring the request back.
- The separate page and its links show no requests. Requests stored before the toggle was turned off appear again when it is turned back on.

If the contact book cannot be read, the receiver stores the request. The page still hides it while the toggle is off.

Declining a request from a non-contact sends the same `request-declined` signal as any other decline.
