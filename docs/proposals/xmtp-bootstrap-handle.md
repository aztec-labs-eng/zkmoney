---
title: XMTP over the bootstrap handle
description: Make the bootstrap EOA the wallet's messaging address so XMTP reachability needs no L1 write and no KV binding
status: Draft
---

# XMTP over the bootstrap handle

Decouple XMTP reachability from oxide state. A wallet's messaging address becomes its bootstrap EOA (`deriveBootstrapKey(msk).address`), which oxide already fixes at registration (`OxideAccount.bootstrapOwner()`, and the account address itself is CREATE2 of it). The wallet creates its XMTP inbox with that key as the signer. Nothing about XMTP is written to L1; the signed KV binding, `XMTP_KV_KEY`, and oxide #688 go away.

## Invariant

- **Sender:** `NameRegistry` name → account → `bootstrapOwner()` → hand that address to XMTP (`canMessage`, `newDmWithIdentifier`). Two L1 reads, both existing.
- **Recipient:** inbox created with the bootstrap key as its only identity, so it is also the recovery identifier. One key, one address, no link step.
- **Receiver-side proof of sender:** the DM peer inbox lists the bootstrap address that `bootstrapOwner(resolvedAccount)` returns. Replaces "peer's first identifier equals the KV-published address".

Registration has no XMTP dependency and the association has no L1 dependency. A user is reachable the moment the sweep deploys their account, provided their client has started once.

## Steps

### 1. sdk

- `registryUserResolver.readUserByNameHash`: add `bootstrapOwner: Address` to `RegistryUserRecord`, read via `getBootstrapOwner(publicClient, account)` after the `hasUserRecord` probe (a record implies a deployed account, so no revert path to special-case).
- Delete `xmtp/xmtpBinding.ts`, `services/xmtpBindingRead.ts`, their `index.ts` exports, and tests `xmtpBinding.unit.test.ts`, `xmtpBindingRead.test.ts`.

### 2. core

- Delete `XMTP_KV_KEY` and its comment from `oxide/index.ts`.

### 3. front-core

- `RegistryTagResolver`: `xmtpAddress: record.bootstrapOwner`; drop the try/catch, `readXmtpBinding` import, and `chainId` from `RegistryTagResolverConfig` and `RegistryTagResolutionOpts`.
- Port `XmtpClientManagerLike.getDmPeerAddress(conv): string | null` → `getDmPeerAddresses(conv): string[]` (every Ethereum identifier on the peer inbox). `inboxDriver` passes `senderXmtpAddresses: string[]`.
- `ConnectBackReceiver`, `claimedTagVerifier`, `RequestReceiver` gates: accept when the resolved `xmtpAddress` is in the list (lowercase compare). Handle-only contact row and the self-send check use the list too.
- `shareCore` `ownXmtpHandle` is caller-supplied; callers pass the bootstrap address (step 4).
- Tests: `RegistryTagResolver.test` (record carries `bootstrapOwner`, no binding mock), `claimedTagVerifier.test` (membership), `inboxDriver` tests for the list shape. The sdk's `registryUserResolver.test` stubs the extra `bootstrapOwner` read.

### 4. web-wallet

- `WebXmtpClient.create`: the signer is `deriveBootstrapKey(msk)` wrapped as an XMTP `Signer` (EIP-191 `signMessage`); `Client.create` / `Client.build` take it directly. The warm-start cache is keyed by the bootstrap address.
- `WebXmtpClient.xmtpAddress` → the bootstrap address (feeds `ownXmtpAddress` in the driver). `getDmPeerAddress` → `getDmPeerAddresses`.
- `myCode.ts`: `ownXmtpHandle = deriveBootstrapKey(masterSecret).address`; drop `deriveXmtpSigner` import.
- `registryResolution.ts`: drop `chainId`.
- No onboarding-screen change. `XmtpMount` runs inside `WalletGate` as soon as the wallet unlocks at the end of sign-up; the first leader client registers the inbox. That is the "sign-up step".

### 5. mobile

- `XmtpClientManager.ensureClient`: cold and warm start take the bootstrap signer (`createBootstrapSigner`); `XmtpIdentityService` returns the bootstrap address; the manager's peer-address port method returns the list.
- `platform/oxide/registryTagResolution.ts`: drop `chainId`.

### 6. xmtp-bot

- The bot's XMTP key already is its OxideAccount's bootstrap owner, so it needs no link step. `register-sandbox` existed only to publish the binding; delete the command, its test, and its README rows. `NodeXmtpClient` implements `getDmPeerAddresses`.

### 7. docs and upstream

- `docs/messaging/xmtp.md`: replace the binding section with the invariant above.
- Oxide #688 closes as unnecessary; #687's large-payload tier is no longer needed by messaging.

## Verify before building

- Two installs of one wallet on sandbox converge on one inbox (`Client.create` with the same signer on a second device).
- `Client.canMessage([bootstrapAddress])` returns true from a third client right after the first start.
- `getInboxStates` identifier casing matches `canMessage` keys (existing code compares lowercase; keep that).

## Why one key

XMTP lets any wallet member of an inbox add installations, so a second, messaging-only key would not isolate the inbox from the bootstrap key; both derive from the MSK regardless. A two-key split (derived XMTP key creates the inbox, bootstrap key linked later) buys only a separate recovery identifier, and costs a link step, a per-inbox storage flag, and receivers that cannot tell which of a peer's identities is the messaging address. One key removes all three: the peer's only identity is the bootstrap address. Pre-release fresh installs mean no inbox migration.
