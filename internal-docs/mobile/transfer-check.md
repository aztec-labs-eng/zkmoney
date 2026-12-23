---
title: Mobile background transfer-check
---

# Mobile background transfer-check

`packages/mobile/transfer-check` is a native Rust library exposed to the Android and iOS apps through UniFFI (`check_transfers`). It checks for incoming private `Transfer` events, payment requests from contacts, payers' reports that they paid a split share another way, claimable SIPA deposits, and released pending withdrawals while the app is in the background, without booting the WebView or the full PXE.

## Why a standalone native check

Running the full PXE in a background WebView takes over a minute on Android and peaks above 600 MB of memory, and iOS background tasks and notification extensions enforce strict memory and wall-clock limits (around 24 MB for an NSE and 30 seconds for background refresh). The native check performs only tag derivation, handshake decryption, private-event decryption and nullifier verification, request decryption, and L1 deposit/withdrawal log queries, completing in roughly one second at under 30 MB of memory.

## Payment requests

A request to a person is an encrypted post on the Noticeboard contract ([how requests travel](../messaging/requests.md)), so the job can read it from the node as it reads a payment. The page adds each contact's name, tag and next message index to the bundle, from where the request scan got to. The job then looks for:

- the next four posts of each contact, under the tags that only the two accounts can compute
- first messages, which stand under a tag of the account's own address

It notifies of a request only when a contact sent it, it names that contact's tag, and it asks for the account's own token on the same rollup. A stranger's request never notifies. Nor does one from a person the user did not add, or under a tag that only a scanned code claims. Anyone can post a contact's first message again, so the bundle also holds the ids of the requests the app has, and those stay quiet. The words are the web bell's: "{name} asked for {amount}", with the note under them.

Posts and payments never compete for lookups. A payment to someone new announces a handshake, and a run reads a limited number of those. A post announces none.

The job reports no incoming split share or decline. A share names only the split's record, which takes a second read. The person sees both when the app next opens.

## Reports on split shares

A payer who pays a split share by bank transfer, or another way outside the wallet, taps that they paid. Their page then posts a report on the Noticeboard, under a tag of the share's request id. No payment reaches the wallet, so this report is the requester's only prompt to check.

The page adds each open share to the bundle, with the bell's words for it: a title, and a description for each saved pay method and for any other. The job looks for a report under each share's tag, from the first block, and opens it. Then it notifies in the words of the pay method that the report names, and drops the share from the bundle. The app also remembers the share, so a later export does not notify again.

Anyone who holds a split's link can post a report. The words therefore say that the payer says they paid, and ask the person to check. The bundle lists the shares that the request scan still reads reports for (front-core `awaitingReport`), and only in a page that opens splits. It leaves out plain request links, as the app's bell does, because only a split's page confirms a report. A failed read of the reports leaves payments, deposits and requests as they are.

## Copied request formats

`requests.rs` repeats the sealing of sdk `accountMessages.ts` and `linkRecord.ts` and the encoding of front-core `requestMessages.ts`. These are zk.money's own formats, not Aztec's, but the job has no JavaScript runtime to call them in.

- **Parity / drift test:** `src/requests.fixture.json` holds posts that the sdk sealed. `packages/mobile-engine/test/transferCheckRequests.test.ts` opens them with the wallet's reader, and `src/check_tests.rs` opens them with the job's. A change to the format writes the fixture again, and the side that did not follow fails.
- **Owner:** Mobile team (`@Cheetah0x`).
- **Removal condition:** the same as below.

## Aztec 6 derivation exception

This crate implements a narrow subset of Aztec 6.0.0 (`aztec-nr v6.0.0`, `@aztec-labs/* 6.0.0`) message and event derivations in Rust rather than calling the JS/WASM PXE:

- Siloed message and handshake announcement tags (`tags.rs`)
- Non-interactive handshake forgery-protected ephemeral key derivation (`handshake.rs`)
- AES-128-CBC private log unmasking and decryption (`decrypt.rs`)
- Private event decoding and siloed nullifier commitment verification (`event.rs`)
- Poseidon2 sponge over the Noir blackbox permutation (`poseidon2.rs`)

An upstream Rust/native non-PXE log-check library is not currently shipped by Aztec, making an upstream seam impractical for mobile background notifications today.

- **Parity / drift test:** `packages/mobile/transfer-check/demo.sandbox.ts` runs against the local Aztec sandbox and asserts exact parity between `transfer-check` and Bob's PXE (`Transfer` and `SIPA` events) plus `@obsidion/sdk` (`L1WithdrawalFinalizationReader` and `isL1ToL2MessageReady`). Unit tests in `src/decrypt.rs`, `src/format.rs`, and `src/check_tests.rs` also lock the ECDH vector, notification formatting, cursor updates, and private-event commitment verification.
- **Owner:** Mobile team (`@Cheetah0x`).
- **Removal condition:** Replace the duplicated Aztec derivations once Aztec ships an official lightweight native (Rust/C) log-sync or private-event check library compatible with mobile background memory limits, or once the mobile engine moves to an embeddable native runtime with background support.
