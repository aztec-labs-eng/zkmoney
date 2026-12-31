---
title: Mobile background transfer-check
---

# Mobile background transfer-check

`packages/mobile/transfer-check` is a native Rust library exposed to the Android and iOS apps through UniFFI (`check_transfers`). It checks for incoming private `Transfer` events, claimable SIPA deposits, and released pending withdrawals while the app is in the background, without booting the WebView or the full PXE.

## Why a standalone native check

Running the full PXE in a background WebView takes over a minute on Android and peaks above 600 MB of memory, and iOS background tasks and notification extensions enforce strict memory and wall-clock limits (around 24 MB for an NSE and 30 seconds for background refresh). The native check performs only tag derivation, handshake decryption, private-event decryption and nullifier verification, and L1 deposit/withdrawal log queries, completing in roughly one second at under 30 MB of memory.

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
