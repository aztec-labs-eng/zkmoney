---
title: XMTP Off-chain Messaging
---
# XMTP Off-chain Messaging

The wallet uses [XMTP](https://xmtp.org) to deliver peer-to-peer messages outside the Aztec protocol. Delivery is best-effort. The messaging system has four parts:

1. **Registry-based recipient discovery** — before sending an XMTP notification, the wallet resolves a tag through the oxide Registry, then reads the recipient's signed XMTP binding from their account.
2. **Transfer notifications** — after sending a payment, the sender announces its `txHash`. The recipient verifies the corresponding transfer against their PXE before displaying it.
3. **Payment requests** — XMTP carries `request`, `request-fulfilled`, and `request-declined` lifecycle messages for requests sent to contacts.
4. **ConnectBack discovery** — a serverless QR/link packet contains the sharer's XMTP handle. The scanner returns a one-time UUID over XMTP so both users can add each other.

XMTP only transports these messages. It does not prove payments or identity. The wallet checks transfer and request-fulfilment claims against verified Aztec state. When a forward binding exists, it checks tag claims against the Registry.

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

The retired `ens-gateway` no longer registers or resolves XMTP identities. During onboarding, the sponsored signup batch writes a signed binding to the user's own L1 `OxideAccount` KV store in its final `setData` call.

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

ConnectBack provides contact discovery. It is fully serverless: there is no gateway upload, encrypted blob, lookup endpoint, or server-side revocation.

See [DESIGN.md §2.7](../../DESIGN.md#27-qr--link-contact-handshake-serverless-mode-1) for the full protocol design.

The sharer creates `{name}.zk.money/connect#<base64url-cbor>`. The fragment contains the complete packet. `packages/front-core/src/core/handshake/handshakeInlineCodec.ts` decodes it locally. The integer-keyed CBOR packet includes a format/chain version, `kind: "handshake"`, the sharer's XMTP handle, a fresh UUID, and optional L1 stealth address, L2 address, and mint time. The scanner uses the tag in `{name}` for a Registry cross-check. The name-less `zk.money/connect#…` form has lower trust and supports non-discoverable users. Decode fails closed on malformed or unknown data.

The flow is:

1. The sharer records the fresh UUID in local `IssuedConnectStorage` and renders the inline link as a QR.
2. The scanner decodes the packet offline, cross-checks a tagged link through the Registry, and adds the sharer as a contact or pending handshake. It sends the UUID to the packet's XMTP handle as `obsidion.xyz/connect-back:1.0`, encoded by `ConnectBackCodec`. If the send fails, the wallet stores it in `PendingConnectBackStorage` and retries on XMTP startup and later foreground transitions.
3. The sharer's `ConnectBackReceiver` matches the UUID against its local issued ledger and attributes the contact to the authenticated DM sender. It adds the scanner idempotently and removes the UUID. There is no server blob to revoke.

Reverse resolution remains unavailable after the gateway retirement. `packages/mobile/wallet-mobile/src/backend/xmtp/EnsGatewayXmtpClient.ts` is inert and always returns `null`. The sharer therefore stores the scanner as a non-routable `pending-handshake` contact keyed by the XMTP handle. A later Registry-backed L2 add can update the contact. A ConnectBack alone does not establish a verified payment route.

The inline packet is unencrypted and cannot be revoked. Anyone who sees a packet containing an L2 address learns that address permanently. The fragment is not sent in the HTTP request, but clients can still copy or log it, and recipients can share it.

## Transfer notifications and incoming discovery

The sender uses XMTP to announce a transfer; the recipient verifies the claim against the chain before trusting it.

### Wire format

- **Content type:** `obsidion.xyz/aztec-send-transfer:2.0`
- **Codec:** `packages/sdk/src/xmtp/AztecSendTransferCodec.ts`; UTF-8 JSON, Zod-validated on encode and decode.
- **Payload:** `senderTag`, token address, base-unit `amount`, `decimals`, `networkId`, required `txHash`, and optional `tokenSymbol` and `memo`.

AssertedToken delivers both the private note and `TransferEvent` with `MessageDelivery::onchain_constrained()`. The recipient discovers the event through PXE sync, finds it by `txHash`, and checks the decoded event against the notification claims with `TokenService.verifyTransferClaims`. The XMTP payload does not contain event ciphertext.

### Send and receive

During pre-send tag resolution, the wallet resolves the recipient's current signed binding. After `txHash` is available, it uses `TransferBroadcaster` to send the typed message with the resolved XMTP address. A missing binding, an unreachable XMTP inbox, or a transport failure does not affect the on-chain transfer.

`XmtpInboxReceiverDriver` listens to the message stream and runs periodic sweeps. It uses persisted per-conversation cursors and limits verifier work. It sends each transfer message to `TransferReceiver`, which resolves the sender tag through the Registry, checks the transaction receipt, verifies the on-chain event, checks its recipient and sender, and only then stores the incoming transfer.

The XMTP message can arrive before the transaction is mined or before the recipient's PXE has scanned its block. In that case, the receiver returns a pending receive hint to the driver. The driver stores the hint, and the poller retries verification. The wallet does not show unverified claims as completed transfers.

The repository targets Aztec v5.1.0. `HandshakeRegistry` is the upstream standard contract imported from `@aztec/standard-contracts/handshake-registry` for constrained-delivery flows; it does not provide wallet discovery. Current XMTP transfer notifications use the v2 `txHash` to identify the AssertedToken event delivered through the constrained on-chain path.

## Payment requests

Payment requests are shipped. A request is off-chain metadata plus a notification; fulfilling it performs an ordinary L2 send, with no escrow and no request contract.

### XMTP codec and lifecycle

`AztecPaymentRequestCodec` is in `packages/sdk/src/xmtp/AztecPaymentRequestCodec.ts`. Its XMTP content type is **`obsidion.xyz/payment-request:1.0`**. The `authorityId` (domain) is `obsidion.xyz`, the type is `payment-request`, the major version is 1, and the minor version is 0. The codec encodes a Zod-validated UTF-8 JSON union discriminated by `kind` and joined by `requestId`:

- `request` carries the requester tag, token, base-unit amount, decimals, network, and optional note/expiry.
- `request-fulfilled` carries the request id, fulfilment transaction hash, and network.
- `request-declined` carries the request id and network.

Fallback text is generic: `Payment request`, `Request paid`, or `Request declined`. This keeps request details out of fallback rendering for clients without the codec.

### Delivery and verification

Front-core's `RequestBroadcaster` sends announcements and lifecycle signals. On mobile, `packages/mobile/wallet-mobile/src/backend/xmtp/RequestDeliveryAdapter.ts` implements `RequestDelivery.announce`. It resolves the contact's current `xmtpAddress` through `RegistryTagResolver`, builds the announcement, and sends it through `RequestBroadcaster`. Delivery is best-effort, so a local outgoing row remains stored when resolution or delivery fails. Shareable link requests have no fixed contact, so the adapter skips them. Their request data is included in the `/request#<fragment>` link instead.

`XmtpInboxReceiverDriver` sends inbound lifecycle messages to front-core's `RequestReceiver`. The receiver accepts a request announcement only when the authenticated XMTP peer matches the claimed requester's signed Registry binding. It accepts a declined signal only when the peer matches the stored contact's binding.

A `request-fulfilled` signal is never sufficient proof of payment. `RequestReceiver` looks up the cited hash among verified incoming transfers and requires the token and amount to satisfy the outgoing request. If the transfer has not verified yet, it stores only the claimed hash. `requestFulfillmentReconciler` marks the request as fulfilled when the verified receive later arrives. For link requests without a fixed contact, this on-chain check replaces the sender-binding check.
