---
title: XMTP Off-chain Messaging
---
# XMTP Off-chain Messaging

The wallet uses [XMTP](https://xmtp.org) for best-effort peer-to-peer delivery outside the Aztec protocol. Four paths are shipped:

1. **Forward notification discovery** — a tag resolves through the oxide Registry to an account whose signed XMTP binding supplies the recipient inbox address.
2. **Transfer notifications** — after sending a payment, the sender announces its `txHash`; the recipient verifies the corresponding transfer against their PXE before displaying it.
3. **Payment requests** — request, fulfilled, and declined lifecycle messages travel over XMTP for contact requests.
4. **ConnectBack discovery** — a serverless QR/link packet gives the scanner the sharer's XMTP handle, and the scanner returns a one-time UUID over XMTP so both sides can add each other.

XMTP is notification and coordination transport, not the source of truth for payments or identity. Transfer and request-fulfilment claims are checked against verified Aztec state, and tag claims are checked against the Registry where a forward binding exists.

> Source of truth: `packages/sdk/src/xmtp/*` (identity, bindings, codecs, and builders), `packages/front-core/src/core/services/RegistryTagResolver.ts` (tag and binding reads), `packages/front-core/src/core/handshake/*` (serverless link codec and flow), `packages/front-core/src/xmtp/*` (transport ports, broadcasters, receivers, and inbox driver), and `packages/mobile/wallet-mobile/src/backend/xmtp/*` (React Native client and adapters).

## Identity derivation

Each XMTP identity is a secp256k1 keypair deterministically derived from the user's Aztec secret:

```
scalar     = sha256("OBSIDION_XMTP_SIGNING:" || secretBytes32) mod n
privateKey = scalar
address    = keccak256(uncompressed_pubkey[1:])[-20:]   // EIP-55 checksummed
```

Signing is local through `signEip191`. Leaking the master secret leaks the XMTP key too.

## Client ownership and lifecycle

The concrete `XmtpClientManager` implementation lives at `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpClientManager.ts`. It is a singleton with one shared in-flight initialization promise. A cold start uses `Client.create`; a warm start uses `Client.build` with the cached `xmtp.v2.inboxId`.

Front-core does not implement the client. It owns the platform-neutral `XmtpClientManagerLike` port in `packages/front-core/src/xmtp/types.ts` and the `XmtpInboxReceiverDriver` in `packages/front-core/src/xmtp/inboxDriver.ts`. The mobile manager satisfies that port structurally, while its sender and receiver mounts adapt the React Native XMTP SDK to front-core orchestration.

The SDK's local message database is encrypted with a 32-byte `dbEncryptionKey` derived from the master secret under the `xmtp-store` domain; the key itself is not persisted. The inbox id is cached in AsyncStorage. The deterministic identity can be recreated from the master secret, but local history and installation state are separate and must not be treated as recovered merely because the identity is recoverable.

## Signed per-account binding

The retired `ens-gateway` no longer registers or resolves XMTP identities. Onboarding instead publishes a signed binding into the user's own L1 `OxideAccount` KV store as the trailing `setData` call in the sponsored signup batch.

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

`buildXmtpBinding` constructs the envelope. `readXmtpBinding` reads `OxideAccount.getData` and accepts it only when the recovered signer equals the packed XMTP address. Naming the account and chain in the signed message prevents a foreign inbox substitution and cross-account or cross-chain replay.

For forward discovery, `RegistryTagResolver` resolves the tag to the oxide Registry `User` record and then reads that account's XMTP slot. An absent, malformed, unverifiable, or temporarily unreadable binding degrades only `xmtpAddress` to `null`; the tag and L2 address can still resolve. Existing accounts that predate this publish step are not forward-discoverable by tag for XMTP notification delivery until they publish a binding.

This binding is forward-only: tag → account → XMTP address. It does not provide XMTP address → tag reverse resolution. It is also public account data; `DataChanged` logs retain the history of overwritten values.

## ConnectBack QR/link discovery

ConnectBack is the shipped contact-discovery flow. It is fully serverless: there is no gateway upload, encrypted blob, lookup endpoint, or server-side revocation.

The sharer creates `{name}.zk.money/connect#<base64url-cbor>`. The fragment contains the complete packet and is decoded locally by `packages/front-core/src/core/handshake/handshakeInlineCodec.ts`. The integer-keyed CBOR packet includes a format/chain version, `kind: "handshake"`, the sharer's XMTP handle, a fresh UUID, and optional L1 stealth address, L2 address, and mint time. The tag in `{name}` is used for a Registry cross-check; the name-less `zk.money/connect#…` form is accepted as a lower-trust, non-discoverable form. Decode fails closed on malformed or unknown data.

The flow is:

1. The sharer records the fresh UUID in local `IssuedConnectStorage` and renders the inline link as a QR.
2. The scanner decodes the packet offline, cross-checks a tagged link through the Registry, adds the sharer as a contact or pending handshake, and sends the UUID to the packet's XMTP handle.
3. The UUID travels as `obsidion.xyz/connect-back:1.0`, encoded by `ConnectBackCodec`. A failed send is persisted in `PendingConnectBackStorage` and retried on a later foreground/connectivity transition.
4. The sharer's `ConnectBackReceiver` matches the authenticated DM sender and UUID against its local issued ledger, adds the scanner idempotently, and removes the UUID. There is no server blob to revoke.

Reverse resolution remains intentionally unavailable after the gateway retirement: `packages/mobile/wallet-mobile/src/backend/xmtp/EnsGatewayXmtpClient.ts` is inert and always returns `null`. Consequently, the sharer normally stores the scanner as a non-routable `pending-handshake` contact keyed by the XMTP handle until a later Registry-backed L2 add can enrich it. A ConnectBack alone must not be treated as a verified payment route.

Because the inline packet is unencrypted and cannot be revoked, anyone who sees a packet containing an L2 address learns that address permanently. The fragment is not sent in the HTTP request, but it can still be copied, logged by clients, or shared by its recipient.

## Transfer notifications and incoming discovery

The sender uses XMTP to announce a transfer; the recipient verifies the claim against the chain before trusting it.

### Wire format

- **Content type:** `obsidion.xyz/aztec-send-transfer:2.0`
- **Codec:** `packages/sdk/src/xmtp/AztecSendTransferCodec.ts`; UTF-8 JSON, Zod-validated on encode and decode.
- **Payload:** `senderTag`, token address, base-unit `amount`, `decimals`, `networkId`, required `txHash`, and optional `tokenSymbol` and `memo`.

The asserted-token contract emits `TransferEvent` with `MessageDelivery.ONCHAIN_UNCONSTRAINED`. The recipient discovers the event through normal PXE block sync, scopes verification by `txHash`, and checks the decoded event against the notification claims with `TokenService.verifyTransferClaims`. No off-chain event ciphertext is carried in the XMTP payload.

### Send and receive

After the Aztec transaction is submitted, the wallet resolves the recipient's current signed binding and hands the typed message to `TransferBroadcaster` for best-effort delivery. A missing binding, an unreachable XMTP inbox, or a transport failure does not affect the on-chain transfer.

On receipt, `XmtpInboxReceiverDriver` combines a message-stream fast path with persisted per-conversation cursors, bounded verifier work, and periodic sweeps. It dispatches the message to `TransferReceiver`, which resolves the sender tag through the Registry, probes the receipt, verifies the on-chain event, checks its recipient and sender, and only then stores the incoming transfer.

The XMTP message can arrive before the transaction is mined or before the recipient's PXE has scanned its block. In that case the receiver writes a pending receive hint and the poller retries verification; unverified claims are never surfaced as completed transfers.

The repository targets Aztec v5.1.0. `HandshakeRegistry` is the upstream standard contract imported from `@aztec/standard-contracts/handshake-registry` for constrained-delivery flows; it does not provide wallet discovery. Current XMTP transfer notifications use the v2 `txHash` plus the asserted token's on-chain unconstrained event described above.

## Payment requests

Payment requests are shipped. A request is off-chain metadata plus a notification; fulfilling it performs an ordinary L2 send, with no escrow and no request contract.

### XMTP codec and lifecycle

`AztecPaymentRequestCodec` lives at `packages/sdk/src/xmtp/AztecPaymentRequestCodec.ts`. Its XMTP content type is **`obsidion.xyz/payment-request:1.0`**: `authorityId` (domain) `obsidion.xyz`, type `payment-request`, major version 1, minor version 0. It encodes a Zod-validated UTF-8 JSON union keyed by `requestId`:

- `request` carries the requester tag, token, base-unit amount, decimals, network, and optional note/expiry.
- `request-fulfilled` carries the request id, fulfilment transaction hash, and network.
- `request-declined` carries the request id and network.

Fallback text is deliberately generic (`Payment request`, `Request paid`, or `Request declined`) so clients without the codec do not receive request details through fallback rendering.

### Delivery and verification

Front-core's `RequestBroadcaster` sends announcements and lifecycle signals. On mobile, `packages/mobile/wallet-mobile/src/backend/xmtp/RequestDeliveryAdapter.ts` is the concrete seam behind `RequestDelivery.announce`: it resolves the contact's current `xmtpAddress` through `RegistryTagResolver`, builds the announcement, and sends it through `RequestBroadcaster`. Delivery is best-effort and a local outgoing row remains stored when resolution or delivery fails. Shareable link requests have no fixed contact, so this adapter skips them; their request data travels inline in the `/request#<fragment>` link instead.

Inbound lifecycle messages are dispatched by `XmtpInboxReceiverDriver` to front-core's `RequestReceiver`. A request announcement is accepted only when the authenticated XMTP peer matches the claimed requester's signed Registry binding. Declined signals are similarly binding-gated against the stored contact.

A `request-fulfilled` signal is never sufficient proof of payment. `RequestReceiver` looks up the cited hash among verified incoming transfers and requires the token and amount to satisfy the outgoing request. If the transfer has not verified yet, it stores only the claimed hash; `requestFulfillmentReconciler` completes the join when the verified receive later arrives. Link requests without a fixed contact can rely on this on-chain verification in place of a sender binding.
