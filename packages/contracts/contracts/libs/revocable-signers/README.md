# revocable-signers

Extra signers for an Aztec account, which the account can later remove. Each added signer is a private note on the account, one per key commitment. Removing a signer nullifies its note. The account's original key is not a note and cannot be removed.

`RevocableSigners` is a state variable. It takes one storage slot and derives a slot per key from it.

## What it guarantees

A removed key's signatures stop being accepted at most `SIGNER_REVOCATION_DELAY` (3600 seconds) after the removal is mined, as long as the removal stays in the canonical chain.

This holds against the removed key's own holder, who has the account's full key set and runs their own client. A private function cannot prove that a note is unspent now, only that it was unspent as of a past block. So `assert_authorized` proves the signer note existed and was not nullified as of the transaction's anchor block, and caps the transaction's expiration at the anchor's timestamp plus the delay. A transaction anchored before the removal expires within the delay of its anchor. For a transaction anchored at or after the removal, no valid proof exists. The client supplies the note and the tree witnesses, but assertions check them against the anchor header, so a client that lies fails an assertion.

Accepting a key emits no nullifier, note hash, log or read request. For an added key the function asks the kernel to check the account's nullifier key; for the original key it asks nothing. The expiration is the same for both, so it does not show which key signed.

## What it does not guarantee

- A removed key still decrypts the wallet key and reads all of the account's state. Removal revokes signing, nothing else.
- Anything a key authorized that outlives a transaction survives the key's removal. Stored intents are one example.
- Until the delay has passed, a removed key can still sign. If the removal is reorged out, the key is active again.

## Wiring rules

- Every path that accepts a signature from an added key must call `assert_authorized(key, committed_key)`. A path that skips it accepts removed keys forever. `assert_active` proves the note but sets no expiration, so on its own it bounds nothing in time.
- Always the anchor header. The library reads `context.get_anchor_block_header()`. Do not replace it with `get_block_header_at`: with any older header the signer picks a block from before the removal.
- Removal is one-way. A removed key cannot be added again, and a key cannot be added twice: `add` emits a per-key initialization nullifier that stays.
- A signer cannot be used in the transaction that adds it. Its note has to be in the tree at the anchor.
- `add` and `remove` check nothing about the caller. The contract decides who may manage signers, and has to deliver the note `add` returns: `remove` reads the note first, so a note the account cannot find cannot be removed.
- `compute_signer_change_hash(operation, key)` names a signer change and nothing else. Before checking a signature over it, the contract must bind it to the account and the chain.
- The account needs keys. The note's owner is the account, and its nullifier uses the account's nullifier key.

In the prototype only the original key manages signers. Any signer should be able to eventually, and that needs two things first:

1. A new signer must not be usable until its note is older than the delay. Otherwise a removed key, still accepted for the delay, adds a successor, and removing the successor opens another window.
2. Signer notes must be delivered in constrained mode, so the owner can always find and remove them. With unconstrained delivery the adder can make the note unfindable.

## The three assertions in `assert_active_with_hint`

The note comes from the client, so it is only a hint until checked. Three assertions run before the existence and non-nullification proofs:

1. **Slot.** The note's storage slot is the slot derived for the key. A note hash does not include a note type, so without this another note of the account with the same content could stand in.
2. **Owner.** The note's owner is the account. The nullifier is derived with the owner's key, and `remove` only emits the one derived with the account's key. A note with another owner would have a nullifier that `remove` never emits, so it could never be revoked.
3. **Key.** The key commitment in the note is the claimed key. `add` only writes a key's note at that key's slot, so the slot check already implies this. It is asserted as defence in depth.

The upstream helper then asserts a fourth thing: the note's contract address is the executing contract.

## What the tests show, and what they do not

The library tests execute the assertions in Aztec's Noir test environment (TXE) without producing a proof. They show:

- A note taken before a removal passes at anchors between the add and the removal. It fails at the removal's block, and at a block before the add.
- With the node's answers replaced by made-up ones, the assertions still fail: a nullifier-tree witness from before the removal, the leaf that sits below the removal in the anchor's tree, and a note that was never created.
- Each of the three assertions above has a test that fails on it alone.
- The expiration cap and the empty footprint, for the original key and for an added key.
- A key cannot be added twice, in one transaction or across two, or again after its removal. Here the test environment rejects the duplicate nullifier, as the network would; no assertion of the library is involved.

They do not show:

- That a proof enforces any of this. The tests run the library as unconstrained code, so they show each assertion fires, not that the compiled circuit constrains what it should.
- That the network rejects an expired transaction, or a transaction whose anchor is not a real block. The rollup and the kernel enforce those.
- That the old-witness failure is caused by the removal. A nullifier-tree witness from an older block fails at any later block, because the tree root has moved. The test of the leaf below the removal is the one specific to a removal.

Sandbox tests of the account contract live in the SDK. They run with proof generation off: the real account function and the kernel logic are executed with real passkey signatures, and no proof is produced or verified.

## The delay and node history

Proving against an anchor needs the note-hash and nullifier tree witnesses as of that block, and the client gets them from a node. Nodes keep a limited history. An anchor can be up to the delay old when its transaction lands, so the delay must stay below what nodes keep. Past that, the witnesses for an old anchor may be gone and the transaction cannot be proven.

The PXE rounds a transaction's expiration down to a whole number of hours past its anchor (to half an hour, then to the second, when that would leave nothing). A delay of one hour is unaffected. A delay that is not a whole number of hours is shorter in practice than the value in `SIGNER_REVOCATION_DELAY`.

## Running the tests

Aztec toolchain 5.2.0 (`aztec --version`).

```sh
cd packages/contracts/contracts/libs/revocable-signers
aztec test --test-threads 4
```

`aztec test` starts the test environment and runs the Noir tests against it. At the default thread count the test environment can fail a test or two with a database error of its own (`mdb_txn_begin: 22 - Invalid argument`, or `block header hash is not the tip of the archive tree`). With four threads it has not occurred.

## Cost

Measured on 2026-10-14 with Aztec 5.2.0 on a local network, by `packages/sdk/test/zkmoney_account/revocableSignersCost.sandbox.test.ts`. The three sends are the same sponsored call (`FeeJuice.check_balance(0)`); `ObsidionAccountAlpha` is the account without added signers and `ZkMoneyAccount` is the same account with this library wired in.

| Case | Account function | Function gates | Total gates | Private gas (DA / L2) | Nullifiers | Note hashes | Private logs | Total gas (DA / L2) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| alpha, its key | `ObsidionAccountAlpha:entrypoint` | 99,185 | 352,834 | 160 / 621,600 | 2 | 0 | 0 | 160 / 625,767 |
| zkmoney, original key | `ZkMoneyAccount:entrypoint` | 103,614 | 357,263 | 160 / 621,600 | 2 | 0 | 0 | 160 / 625,767 |
| zkmoney, added key | `ZkMoneyAccount:entrypoint` | 103,614 | 357,263 | 160 / 621,600 | 2 | 0 | 0 | 160 / 625,767 |
| zkmoney, add_signer | `ZkMoneyAccount:add_signer` | 92,367 | 358,067 | 800 / 483,700 | 2 | 1 | 1 | 800 / 483,700 |
| zkmoney, remove_signer | `ZkMoneyAccount:remove_signer` | 91,506 | 357,206 | 224 / 472,000 | 2 | 0 | 0 | 224 / 472,000 |

- The check adds 4,429 gates to the account's entrypoint (4.5%) and to the whole transaction (1.3%). A function's gate count comes from its compiled circuit, so every send pays it, whichever key signed.
- Gas does not change, and a send publishes nothing extra. Private gas is what the private kernel accounts for; total gas adds the public part of the call.
- `add_signer` publishes one note, its log and one extra nullifier. `remove_signer` publishes one extra nullifier. Both were sent by another account, so their totals include that account's entrypoint, not this one's.
