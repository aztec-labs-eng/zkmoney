---
title: XMTP Off-chain Messaging
---
# XMTP Off-chain Messaging

The wallet uses [XMTP](https://xmtp.org) to deliver peer-to-peer messages outside the Aztec protocol. Delivery is best-effort. The messaging system has three parts:

1. **Registry-based recipient discovery** — before sending an XMTP notification, the wallet resolves a tag through the oxide Registry, then reads the recipient's signed XMTP binding from their account.
2. **Payment requests** — XMTP carries `request` and `request-declined` lifecycle messages for requests sent to contacts; fulfilment is joined from the on-chain transfer `meta`. Shared pots and group ledgers ride the same content type — see `docs/paylink/split-links.md` and `docs/paylink/groups.md`.
3. **ConnectBack discovery** — a serverless QR/link packet contains the sharer's XMTP handle. The scanner returns a one-time UUID over XMTP so both users can add each other.

Transfers themselves never ride XMTP — see "Incoming transfers are chain-native" below. XMTP only transports these messages. It does not prove payments or identity. When a forward binding exists, the wallet checks tag claims against the Registry.

> Source of truth: `packages/sdk/src/xmtp/*` (identity, bindings, codecs, and builders), `packages/front-core/src/core/services/RegistryTagResolver.ts` (tag and binding reads), `packages/front-core/src/core/handshake/*` (serverless link codec and flow), `packages/front-core/src/xmtp/*` (transport ports, broadcasters, receivers, and inbox driver), and `packages/mobile/wallet-mobile/src/backend/xmtp/*` (React Native client and adapters).

## Identity derivation

The wallet deterministically derives each XMTP secp256k1 keypair from the user's Aztec secret:

```
scalar     = sha256("OBSIDION_XMTP_SIGNING:" || secretBytes32) mod n
privateKey = scalar
address    = keccak256(uncompressed_pubkey[1:])[-20:]   // EIP-55 checksummed
```

The wallet signs locally with `signEip191`. Anyone with the master secret can also derive the XMTP key.

## Client ownership and lifecycle

The mobile `XmtpClientManager` implementation is in `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts`. It is a singleton with one initialization promise shared by concurrent callers. A cold start uses `Client.create`; a warm start uses `Client.build` with the cached `xmtp.v2.inboxId`.

Front-core does not implement the client. It owns the platform-neutral `XmtpClientManagerLike` interface in `packages/front-core/src/xmtp/types.ts` and `XmtpInboxReceiverDriver` in `packages/front-core/src/xmtp/inboxDriver.ts`. The mobile manager implements this interface structurally. Its sender and receiver adapters connect the React Native XMTP SDK to the front-core code.

The SDK encrypts its local message database with a 32-byte `dbEncryptionKey` derived from the master secret under the `xmtp-store` domain. It does not persist this key. It caches the inbox id in AsyncStorage. The master secret can recreate the identity, but it does not restore local message history or installation state.

## Signed per-account binding

During onboarding, the sponsored signup batch writes a signed binding to the user's own L1 `OxideAccount` KV store in its final `setData` call.

The slot is `XMTP_KV_KEY = keccak256("OBSIDION_XMTP_BINDING")`, pinned in `@obsidion/core/oxide`. The v1 value is a fixed 86-byte envelope:

```
version      1 byte
xmtpAddress 20 bytes
signature   65 bytes (EIP-191 r || s || v)
```

The deterministic XMTP EOA signs:

```
OBSIDION_XMTP_BINDING:<version>:<chainId>:<lowercase OxideAccount address>
```

`buildXmtpBinding` constructs the envelope. `readXmtpBinding` reads `OxideAccount.getData` and accepts the binding only when the recovered signer equals the packed XMTP address. Including the account and chain in the signed message prevents foreign inbox substitution and cross-account or cross-chain replay.

For forward discovery, `RegistryTagResolver` resolves the tag to the oxide Registry `User` record and then reads that account's XMTP slot. If the binding is absent, malformed, unverifiable, or temporarily unreadable, `xmtpAddress` is `null`, but the tag and L2 address can still resolve. Accounts created before this publish step cannot receive tag-addressed XMTP notifications until they publish a binding.

This binding is forward-only: tag → account → XMTP address. It does not provide XMTP address → tag reverse resolution. It is public account data, and `DataChanged` logs keep the history of overwritten values.

## ConnectBack QR/link discovery

ConnectBack provides contact discovery. It is fully serverless: there is no server upload, encrypted blob, lookup endpoint, or server-side revocation.

The sharer creates `{name}.zk.money/connect#<base64url-cbor>`. The fragment contains the complete packet. `packages/front-core/src/core/handshake/handshakeInlineCodec.ts` decodes it locally. The integer-keyed CBOR packet includes a format/chain version, `kind: "handshake"`, the sharer's XMTP handle, a fresh UUID, and optional L1 stealth address, L2 address, and mint time. The scanner uses the tag in `{name}` for a Registry cross-check. The name-less `zk.money/connect#…` form has lower trust and supports non-discoverable users. Decode fails closed on malformed or unknown data.

The flow is:

1. The sharer records the fresh UUID in local `IssuedConnectStorage` and renders the inline link as a QR.
2. The scanner decodes the packet offline, cross-checks a tagged link through the Registry, and adds the sharer as a contact or pending handshake. It sends the UUID to the packet's XMTP handle as `obsidion.xyz/connect-back:1.0`, encoded by `ConnectBackCodec`. If the send fails, the wallet stores it in `PendingConnectBackStorage` and retries on XMTP startup and later foreground transitions.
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

- `request` carries the requester tag, token, base-unit amount, decimals, network, and optional note/expiry. A pot or group invite is the same kind with `invite: "split-pot"` plus the pot's `potMode`, `potKind` and display-only `potName`.
- `request-declined` carries the request id and network.
- `request-accepted` is the tx-free join signal for an invite — joining moves no money, so there is nothing to fulfil. It carries the joiner's pot-signing pubkey and their own L2 address, plus `joinerTag` when the join came from an invite link rather than an announced invite.
- `pot-signature` gossips one member's off-chain Schnorr approval of a pot payout, so any member can execute it. Detail in `docs/paylink/split-links.md`.
- `group-expense`, `group-expense-void`, `group-settlement` and `group-settled` are the group ledger's signed entries. No money moves on any of them but the last, which reports a settling transfer's hash. Detail in `docs/paylink/groups.md`.

On the request lifecycle kinds `requestId` is a `0x`-hex BN254 field, so it fits the on-chain reference entry. Fulfilment has no XMTP message: the fulfilling L2 send carries the request id as the on-chain `Transfer.meta` reference entry. The pot and group-ledger kinds mint a bounded dedupe string instead, since no transfer ever fulfils one.

Fallback text is generic: `Payment request` or `Request declined`. This keeps request details out of fallback rendering for clients without the codec.

### Delivery and verification

Front-core's `RequestBroadcaster` sends announcements and lifecycle signals. On mobile, `packages/mobile/wallet-mobile/src/backend/xmtp/RequestDeliveryAdapter.ts` implements `RequestDelivery.announce`. It resolves the contact's current `xmtpAddress` through `RegistryTagResolver`, builds the announcement, and sends it through `RequestBroadcaster`. Delivery is best-effort, so a local outgoing row remains stored when resolution or delivery fails. Shareable link requests have no fixed contact, so the adapter skips them. Their request data is included in the `/request#<fragment>` link instead.

`XmtpInboxReceiverDriver` sends inbound lifecycle messages to front-core's `RequestReceiver`. The receiver accepts a request announcement only when the authenticated XMTP peer matches the claimed requester's signed Registry binding. It accepts a declined signal only when the peer matches the stored contact's binding.

Fulfilment is joined on-chain. When a verified incoming transfer lands, `requestFulfillmentReconciler` reads the request id from its `Transfer.meta`, finds the pending outgoing row with that id, and marks it fulfilled when the token and amount satisfy the request — and, for a contact request, when the verified sender is that contact. Link requests accept any verified payer. The transfer itself is discovered by the chain scan.
