---
title: XMTP over the bootstrap handle
description: Make the bootstrap EOA the wallet's messaging address so XMTP reachability needs no L1 write and no KV binding
status: Draft
---

# XMTP over the bootstrap handle

Decouple XMTP reachability from oxide state. A wallet's messaging address becomes its bootstrap EOA (`deriveBootstrapKey(msk).address`), which oxide already fixes at registration (`OxideAccount.bootstrapOwner()`, and the account address itself is CREATE2 of it). The wallet associates that address with its XMTP inbox at first client start. Nothing about XMTP is written to L1; the signed KV binding, `XMTP_KV_KEY`, and oxide #688 go away.

## Invariant

- **Sender:** `NameRegistry` name → account → `bootstrapOwner()` → hand that address to XMTP (`canMessage`, `newDmWithIdentifier`). Two L1 reads, both existing.
- **Recipient:** inbox created with the derived XMTP key as today; the bootstrap key is added once as a second identity (`unsafe_addAccount`). The inbox's recovery identifier stays the XMTP key.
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

- `WebXmtpClient.create`: after the client exists, `linkBootstrapIdentity(client, msk, storage)`:
  1. Skip if storage flag `xmtp.v2.bootstrapLinked.<inboxId>` is set.
  2. `inboxState(true).accountIdentifiers` contains `bootstrap.address` → set flag, done.
  3. Else `unsafe_addAccount(signer, true)` with a viem `PrivateKeyAccount` wrapped as an XMTP `Signer` (EIP-191 `signMessage`), then set flag.
  Failure logs and continues: the inbox still works, the wallet is just unreachable by name until the next start.
- `WebXmtpClient.xmtpAddress` → the bootstrap address (feeds `ownXmtpAddress` in the driver). `getDmPeerAddress` → `getDmPeerAddresses`.
- `myCode.ts`: `ownXmtpHandle = deriveBootstrapKey(masterSecret).address`; drop `deriveXmtpSigner` import.
- `registryResolution.ts`: drop `chainId`.
- No onboarding-screen change. `XmtpMount` runs inside `WalletGate` as soon as the wallet unlocks at the end of sign-up; the first leader client links the key. That is the "sign-up step".
- Test: link helper against a fake client (address present → no add; absent → one add + flag; flag set → no network call).

### 5. mobile

- `XmtpClientManager.ensureClient`: same link step after cold/warm start with `client.addAccount(signer)` (`@xmtp/react-native-sdk` 5.x); `XmtpIdentityService` returns the bootstrap address; the manager's peer-address port method returns the list.
- `platform/oxide/registryTagResolution.ts`: drop `chainId`.

### 6. xmtp-bot

- The bot's XMTP key already is its OxideAccount's bootstrap owner, so it needs no link step. `register-sandbox` existed only to publish the binding; delete the command, its test, and its README rows. `NodeXmtpClient` implements `getDmPeerAddresses`.

### 7. docs and upstream

- `docs/messaging/xmtp.md`: replace the binding section with the invariant above.
- Oxide #688 closes as unnecessary; #687's large-payload tier is no longer needed by messaging.

## Verify before building

- `unsafe_addAccount(signer, allowInboxReassign=true)`: the bootstrap address can only legitimately belong to this MSK's inbox, so reassign is safe; confirm two installs of one wallet on sandbox converge on one inbox.
- `inboxState(true)` reflects the new identifier immediately after `unsafe_addAccount` (no second sync needed).
- `Client.canMessage([bootstrapAddress])` returns true from a third client right after the add.
- `getInboxStates` identifier casing matches `canMessage` keys (existing code compares lowercase; keep that).

## Correction to the design page

XMTP lets any wallet member add installations, so a leaked bootstrap key can add an installation and read the inbox. The two-key split does not isolate messaging from the bootstrap key as the page claimed; both keys derive from the MSK regardless. What the split keeps is a recovery identifier separate from the bootstrap key, so the bootstrap member can be revoked.

## Option B: single key (less code)

Create the inbox with the bootstrap signer alone. Deletes `deriveXmtpSigner`, the link step, the storage flag, and the list plumbing in step 3 (the peer's only identifier is the bootstrap address, so `getDmPeerAddress` stays). Forfeits only the separate recovery identifier above. Same MSK-derived compromise surface. Pre-release fresh installs mean no inbox migration either way.
