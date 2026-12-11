# transfer-check

An experiment: a small native program, with no PXE, finds and decrypts a recipient's incoming private `Transfer` events from the oxide token. It reads a "check bundle" that the recipient's PXE exported earlier. It also reads new handshake announcements itself, so it finds the first payment from a sender the PXE has never seen. It ignores notes.

This directory is not a pnpm workspace member, and no package test runs it.

## Files

- `src/main.rs`: the `transfer-check` CLI. It reads the handshakes announced to the recipient since `fromBlock`, adds 20 tags for each, queries `node_getPrivateLogsByTags` with all the tags, and prints each `Transfer` event as JSON. With `--confirm` it also reads `node_getTxEffect` for each event's tx.
- `src/bundle.rs`: the check bundle. `src/node.rs`: the node's JSON-RPC calls.
- `src/tags.rs`: message and announcement tags. `src/handshake.rs`: a new sender's tagging secret from its announcement.
- `src/decrypt.rs`: message decryption. `src/transfer.rs`: the `Transfer` event.
- `src/field.rs` and `src/poseidon2.rs`: field, curve and hash helpers.
- `demo.sandbox.ts`: the end-to-end driver on the local sandbox, and the export step.
- `vitest.config.mts`: runs the driver from `packages/sdk` and resolves its imports through the sdk package.

## Run the demo

1. Bootstrap the checkout once: `pnpm bootstrap build:sdk`.
2. Start the sandbox: `pnpm sandbox:up`. Docker is not needed for this demo, so ignore a `zkmoney-api postgres` failure at the end.
3. Build the CLI: `cd experiments/transfer-check && cargo build --release`.
4. Run the driver from the sdk package:

   ```shell
   cd packages/sdk
   pnpm exec vitest run --config ../../experiments/transfer-check/vitest.config.mts
   ```

5. Delete the PXE stores the run leaves: `rm -rf packages/sdk/pxe-*`.

The driver runs two rounds. Bob holds his account alone in his own PXE, and it stays idle from each export until the CLI has run.

1. Round 1, a stranger. The export writes `out/bundle-round1.json` with no tags, since Bob's PXE knows no sender yet. Alice pays Bob 25 with the memo `first`. The CLI finds the payment through Alice's handshake announcement. Bob's PXE then syncs, and its `Transfer` events must equal the CLI's output.
2. Round 2, a known sender. The export writes `out/bundle-round2.json`: for each tagging secret that Bob's PXE used and that has a log, the next 20 siloed tags past its highest used index. Alice pays Bob 7 with the memo `second payment`. The CLI finds it through the bundle's tags, and the driver compares it with Bob's PXE again.

Each bundle also holds Bob's address and address secret, the token address, the `Transfer` event selector, the node URL, and `fromBlock`, the block after Bob's PXE's synced block. The CLI output of each round goes to `out/round<n>-rust.json`.

Run the CLI on its own against a bundle with `./target/release/transfer-check out/bundle-round2.json [--confirm]`. It prints the events on stdout and a summary with its run time on stderr.

## Derivations

Aztec 6.0.0 (aztec-nr `v6.0.0`, `@aztec-labs/*` 6.0.0).

**Tag.** `tag = poseidon2(secret, index)`. Then `log_tag = poseidon2_with_separator(tag, UNCONSTRAINED_MSG_LOG_TAG)` (`CONSTRAINED_MSG_LOG_TAG` for constrained delivery). The kernel silos it: `siloed = poseidon2_with_separator(app, log_tag, PRIVATE_LOG_FIRST_FIELD)`. Stdlib `SiloedTag.compute` does all three steps. The export calls it, so the CLI needs no tagging secret.

**Tagging secret.** By default the wallet tags a send to another account with a non-interactive handshake. The sender registers an ephemeral key in the standard handshake registry. The recipient's PXE reads the registry and derives the app-siloed secret `h(APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app)`, with `S = address_secret * protect_from_forgery(eph_pk)`. It uses that secret as the tag secret directly. The address-derived directional secret `h(s_app, recipient)` applies only when a wallet hook asks for it, or to a self-send. The export does not rederive the handshake: it records the `(secret, index)` pairs Bob's PXE passes to `SiloedTag.compute` during its sync.

**New handshakes.** A non-interactive handshake posts an announcement from the standard handshake registry (`0x20dfae8b…32b9`). Its raw tag is the recipient's address, so every announcement to Bob shares one siloed tag: `poseidon2_with_separator(registry, poseidon2_with_separator(recipient, NON_INTERACTIVE_HANDSHAKE_LOG_TAG), PRIVATE_LOG_FIRST_FIELD)`. The CLI queries that tag over the same block range as the transfer tags. Each announcement decrypts, with the registry as the app, to one field: the sender's ephemeral key `x`, with `y` at most `(p-1)/2`. Then `R` is Bob's address point (x = address, y at most `(p-1)/2`), `k = poseidon2_with_separator(eph.x, eph.y, R.x, R.y, HANDSHAKE_FORGERY_PROTECTION)`, and the token's tag secret is `s_app` computed from `k * eph_pk`. Tags start at index 0.

**Key.** The only key material in the bundle is Bob's address secret, `computeAddressSecret(preaddress, ivsk)`. For each log, `S = address_secret * eph_pk`. `eph_pk` is the point whose x is the first ciphertext field and whose y is at most `(p-1)/2`. Then `s_app = poseidon2(APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app)`.

**Message layout.** A private log has 16 fields: `[siloed tag, eph_pk.x, 14 masked fields]`. Field `i` of the 14 is unmasked by subtracting `poseidon2(ECDH_FIELD_MASK + i, s_app)`, and must then be below 2^248. Each unmasked field gives 31 big-endian bytes. The first 16 bytes are the AES-128-CBC header ciphertext, which holds the 2-byte body length. The body ciphertext follows. Both use PKCS#7 padding. Key and IV pair `k` come from `poseidon2(ECDH_SUBKEY + 2k, s_app)` and `poseidon2(ECDH_SUBKEY + 2k + 1, s_app)`: the low 16 bytes of each, in reverse order. Pair 0 is the body and pair 1 is the header.

**Plaintext.** The body is 32-byte big-endian fields. Field 0 is `msg_type << 64 | msg_metadata`. A private event has `msg_type = 2` and the event selector as metadata. The `Transfer` content is `[randomness, from, to, amount, meta[7]]`.
