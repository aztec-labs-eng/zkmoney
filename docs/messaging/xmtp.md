---
title: XMTP Off-chain Messaging
---
# XMTP Off-chain Messaging

The wallet uses [XMTP](https://xmtp.org) for peer-to-peer messaging outside the
Aztec protocol. It does two jobs today:

1. **Discovery** — sender discovery (a placeholder until the handshake contract
   lands), giving a form of non-interactive sender discovery.
2. **Transfer notifications** — when you send a payment, you send the recipient an
   "I just paid you" message over XMTP carrying the `txHash` so they can discover
   and verify the incoming transfer against their PXE.

**Future usage:** group chats, payment requests.

> Source of truth: `packages/sdk/src/xmtp/*` (codec, types),
> `packages/front-core/src/xmtp/*` (client manager, message processing), and
> `packages/cli/xmtp-bot/` (CLI). Mirrors the canonical "XMTP Spec" in the
> ZKPassport Notion workspace.

## Identity derivation

Each XMTP identity is a secp256k1 keypair deterministically derived from the
user's Aztec secret:

```
scalar     = sha256("OBSIDION_XMTP_SIGNING:" || secretBytes32) mod n
privateKey = scalar
address    = keccak256(uncompressed_pubkey[1:])[-20:]   // EIP-55 checksummed
```

Signing is local (`signEip191`). **Leaking the master secret key leaks this key
too.**

## Client lifecycle

`XmtpClientManager` is a singleton with a single in-flight init promise. Messages
are stored in encrypted async storage, managed by the XMTP React Native SDK.

## Registration

The XMTP identity is bound to the user's tag in our backend DB (this binding is
expected to change), committed to and derived during first onboarding of the app.

## Storage, persistence & backup

The XMTP SDK provides an encrypted SQL database (256-bit AES) keyed by a
`dbEncryptionKey`. Message bodies, the conversation list, and consent state all
live in that DB.

- **Identity** is recoverable on a fresh device / install because it is
  deterministically derived from the master secret.
- **Message history** is *not* — a fresh install starts with a fresh DB and needs
  to be synced. XMTP provides
  [Archive-Based Backups](https://docs.xmtp.org/chat-apps/list-stream-sync/archive-backups)
  that can be pointed at iCloud etc.

## Finding other users

The gateway owns the tag → identity mapping; today this is the ens-gateway. In the
future this can be an L1 ↔ L2 smart contract.

## Transfers & discovering incoming txs

The sender uses XMTP to tell the recipient about a transfer; the recipient
**verifies the claim against the chain before trusting it**.

### The message

One custom content type carries everything:

- **Content type:** `obsidion.xyz/aztec-send-transfer:2.0`
- **Codec:** `packages/sdk/src/xmtp/AztecSendTransferCodec.ts` (UTF-8 JSON,
  Zod-validated on both encode and decode)
- **Payload** (`AztecSendTransferContent`): `senderTag`, `token`, `amount`
  (stringified bigint), `decimals`, `networkId`, optional `tokenSymbol` / `memo`,
  and a required **`txHash`** — the hash of the on-chain tx that emitted the
  transfer. The asserted-token contract emits the `TransferEvent` with
  `MessageDelivery.ONCHAIN_UNCONSTRAINED`, so the recipient discovers it through
  normal PXE block sync (scoped by `txHash`) and verifies it against the payload
  via `TokenService.verifyTransferClaims` — there is no offchain ciphertext envelope.

### Send side

After the Aztec tx is sent to the network, the wallet sends this information to
the recipient over XMTP.

### Receive side

Receipt is **stream-fed**: `XmtpInboxReceiverDriver` subscribes to the message
stream as a fast-path "this conversation changed" signal, backed by a
per-conversation cursor + verifier budget and a periodic full sweep so nothing is
missed. Every received message flows through a message processor
(`TransferReceiver`) that verifies the on-chain `TransferEvent` is genuine before
the transfer is trusted.

### Pending-tx tracking

Because the sender broadcasts *before* the tx confirms, the recipient routinely
receives a message whose `txHash` isn't on-chain yet. These land in a dedicated
holding area instead of being dropped; the chain is checked for their status, and
they are only surfaced in the UI once confirmed. (The utility of this decreases
once pipelining is introduced in v5.)
