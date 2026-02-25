# LocalLedgerDb — Implementation Plan (v0)

> **Module path**: `packages/aztec-contracts/src/appAttest/localLedger/`
>
> **Last updated**: 2026-02-20

**Status**: Phase 1 (unit tests with mocks) complete. Phase 2 (on-chain integration) planned.

---

## Goal

Implement a small TypeScript module that persists Obsidion's local-ledger state (authoritative
annotations, receipts) using an injected `AztecAsyncKVStore`, and computes balances by querying PXE
for notes (active + nullified).

---

## Key design decisions (v0)

- **No PXE mirroring** — PXE remains the source of note facts (active/nullified, amount, note
  index/hash). Local DB stores only Obsidion-specific annotations.

- **Single-user defaults, generic keys** — v0 assumes one account + one token, but store keys are
  scoped by `(scope, token)` via KV map naming so the module doesn't paint us into a corner.

- **Receipt join** — join by `receipt_id` (stored in the note preimage for incoming notes), with
  `note_hash_inner` checked as a secondary binding.

- **Primary note identifier** — `note_index = NoteDao.index` (bigint). Serialized to string for KV
  map keys (`index.toString()`), since `AztecAsyncMap<Key, V>` where `Key` is
  `string | number | Uint8Array | Array<string | number>` — **bigint is not a valid Key type**.

- **Balances output (v0)** — implement only `{ uxSpendable, authoritativeSpendable }` (no
  `withdrawable/migratable` yet).

- **Finality (v0)** — use `NoteDao.l2BlockNumber` as a checkpoint proxy where needed, but do not
  expose an `S`-filtered balance in v0.

- **Deposit provenance (v0)** — `l2_claim_only`: deposits become authoritative when the app observes
  the L2 bridge mint/claim. No L1 event-id binding in v0. Classification is by **caller intent**:
  the app knows when it initiates a deposit and explicitly marks the resulting note via
  `markNoteAuthoritativeDeposit(...)`.

- **Receipt verification (v0)** — **real Schnorr signatures over Grumpkin** using `tsk_m` (master
  tagging secret key) as signing key. Sender signs receipt payload with
  `Schnorr.constructSignature(msg, tsk_m)`, recipient verifies with
  `Schnorr.verifySignature(msg, sender_tpk_m, sig)`. This replaces App Attest P-256 assertions for
  v0 but preserves the real crypto binding structure. Enrollment check remains mocked.

- **Withdrawal lifecycle (v0)** — omit `withdraw_intent` / `withdraw_finalized` tracking for now.

- **Ledger entries (v0)** — **deferred**. Balances are computed from PXE notes + annotations, not
  from a journal. Ledger entries will be added when withdraw/migrate tracking comes in (v1).

- **Annotation bootstrapping** — **lazy**: un-annotated notes are implicitly `unknown`
  (non-authoritative). Annotations are created only when provenance is established (receipt
  verified, deposit marked, change note recognized). `computeBalances()` treats notes with no
  annotation as non-authoritative.

- **Transaction atomicity** — operations that read-then-write across multiple maps (e.g.
  `markNoteAuthoritativeByReceipt` checking receipt existence then updating annotation) MUST use
  `store.transactionAsync(...)` to prevent TOCTOU within the DB layer.

---

## Note decoding (resolved)

`NoteDao.note` is a `Note` (extends `Vector<Fr>`), so `note.items: Fr[]`. For
`ObsidionTransferNote { value: u128, receipt_id: Field }`, Noir's `Packable` derive packs `u128`
into a single field element (fits in BN254 scalar field). Therefore:

- `note.items[0]` → `value` (as `Fr`, interpret via `toBigInt()` then narrow to u128 range)
- `note.items[1]` → `receipt_id` (as `Fr`)

This is deterministic from the Noir note struct layout and does not require runtime discovery.

---

## Receipt signing and verification (v0: Schnorr over Grumpkin)

In production, receipts are signed with App Attest (P-256 / Apple Secure Enclave). For v0 we
substitute **Schnorr signatures over the Grumpkin curve** using the Aztec key hierarchy:

- **Signing key**: `tsk_m` (master tagging secret key) — a `GrumpkinScalar` derived via
  `sha512ToGrumpkinScalar([secretKey, GeneratorIndex.TSK_M])`.
- **Verification key**: `tpk_m` (master tagging public key) — the Grumpkin `Point` derived from
  `tsk_m`. This is the same `tpk_m` that anchors `user_id` in the identity model.
- **Schnorr class**: `@aztec/foundation/crypto/schnorr` — `constructSignature(msg, privateKey)` and
  `verifySignature(msg, pubKey, sig)`. Backed by Barretenberg WASM (auto-initialized).

### Canonical receipt payload (v0)

The sender constructs a byte buffer binding all receipt fields:

```
RECEIPT_PAYLOAD_V0 :=
    "OBSIDION_RECEIPT_V0"          // domain separator (ASCII)
    || receipt_id.toBuffer()       // 32 bytes (Fr)
    || note_hash_inner.toBuffer()  // 32 bytes (Fr)
    || amount (u128 BE bytes)      // 16 bytes
    || recipient_user_id.toBuffer()// 32 bytes (Fr)
    || sender_tpk_m_hash.toBuffer()// 32 bytes (Fr)
```

`clientDataHash = SHA256(RECEIPT_PAYLOAD_V0)` — the Schnorr signature is over this hash.

### Sender flow

1. Build `RECEIPT_PAYLOAD_V0` from transfer parameters.
2. `sig = await schnorr.constructSignature(SHA256(payload), sender_tsk_m)`.
3. Package
   `{ receiptId, noteHashInner, amount, recipientUserId, senderTpkMHash, senderTpkMHex, schnorrSigHex }`.
4. Encrypt receipt to recipient and transport via private log (keyed by `receipt_id`).

### Recipient verification flow

1. Decrypt receipt, parse fields.
2. Reconstruct `RECEIPT_PAYLOAD_V0` from parsed fields.
3. Deserialize `sender_tpk_m` from `senderTpkMHex`.
4. `verified = await schnorr.verifySignature(SHA256(payload), sender_tpk_m, sig)`.
5. Verify `Poseidon2(tpk_m.toFields()) == receipt.senderTpkMHash` (tpk_m ↔ hash consistency).
6. (v0 skip) Enrollment check: `isEnrolledUser(user_id)` — mocked as always-true.
7. Verify note binding: `receipt.noteHashInner == note.noteHashInner` and amounts match.

### Migration path to App Attest

The `ReceiptRecord` fields and canonical payload structure are designed so that swapping Schnorr for
P-256 App Attest requires only:

- Replace `senderTpkMHex` + `schnorrSigHex` with `senderP256PubkeyHex` + `assertionAuthDataHex` +
  `assertionSigRaw64Hex`.
- Replace the verify call with App Attest assertion verification.
- The payload binding, DB invariants, and `markNoteAuthoritativeByReceipt` logic stay unchanged.

---

## Files / modules to add

### `localLedger/types.ts`

- Enums: `AuthoritativeStatus` (`unknown`, `non_authoritative`, `authoritative`), `ProvenanceType`
  (`deposit`, `receipt`, `change_derived`).
- `NoteFacts` type:
  ```ts
  {
    noteIndex: bigint
    noteHashInner: Fr
    amount: bigint
    receiptId: Fr
    l2BlockNumber: number
    status: "active" | "nullified"
  }
  ```
- `NoteAnnotation` type (stored in KV):
  ```ts
  {
    noteIndex: string;        // bigint serialized
    noteHashInner: string;    // Fr hex
    receiptId: string;        // Fr hex
    authoritativeStatus: AuthoritativeStatus;
    provenanceType: ProvenanceType;
    decidedAtCheckpoint?: number;
  }
  ```
  All `Fr`/`bigint` fields stored as hex strings for JSON-serializable `Value` compliance.
- `ReceiptRecord` type (stored in KV):
  ```ts
  {
    receiptId: string;           // Fr hex
    noteHashInner: string;       // Fr hex
    amount: string;              // bigint string
    recipientUserId: string;     // Fr hex
    senderTpkMHash: string;      // Fr hex
    senderTpkMHex: string;       // Grumpkin Point serialized
    schnorrSigHex: string;       // 64-byte (s||e) hex
    verificationStatus: 'pending' | 'valid' | 'invalid';
    verificationError?: string;
  }
  ```
- `BalanceResult` type: `{ uxSpendable: bigint, authoritativeSpendable: bigint }`.
- Zod schemas for runtime validation of each stored type.

### `localLedger/noteSource.ts`

- `NoteSource` interface:
  ```ts
  interface NoteSource {
    getNotes(filter: { token: AztecAddress; scope: AztecAddress }): Promise<NoteFacts[]>
  }
  ```
  Returns **both active and nullified** notes, each tagged with `status`.
- `PxeNoteSource` adapter: calls
  `PXE.getNotes({ contractAddress, scopes, status: NoteStatus.ACTIVE_OR_NULLIFIED })`, maps each
  `NoteDao` → `NoteFacts` by decoding `note.items[0]` (value) and `note.items[1]` (receipt_id).
- `FakeNoteSource` (for tests): backed by an in-memory `NoteFacts[]` array with `addNote(...)` /
  `nullifyNote(noteIndex)` / `removeNote(noteIndex)` helpers.

### `localLedger/receiptCrypto.ts`

- `buildReceiptPayload(fields)` — constructs the canonical `RECEIPT_PAYLOAD_V0` byte buffer with
  domain separator.
- `signReceipt(payload, senderTskM)` — `SHA256(payload)` →
  `Schnorr.constructSignature(hash, senderTskM)`.
- `verifyReceiptSignature(payload, senderTpkM, sig)` — `SHA256(payload)` →
  `Schnorr.verifySignature(hash, senderTpkM, sig)`.
- `verifyTpkMHashConsistency(tpkM, expectedHash)` — `Poseidon2(tpkM.toFields()) == expectedHash`.

### `localLedger/LocalLedgerDb.ts`

- **Constructor**: `(store: AztecAsyncKVStore, noteSource: NoteSource, opts?: { scope?, token? })`
- **KV containers**:
  - `note_annotations`: `AztecAsyncMap<string, NoteAnnotation>` keyed by `noteIndex.toString()`
  - `receipts`: `AztecAsyncMap<string, ReceiptRecord>` keyed by `receiptId` (Fr hex string)
- **Core methods**:
  - `upsertReceipt(receipt: ReceiptRecord)` — store with `receipt_id` uniqueness.
  - `markNoteAuthoritativeByReceipt({ noteIndex, receiptId })` — inside `transactionAsync`:
    1. Look up receipt by `receiptId`.
    2. Look up `NoteFacts` for `noteIndex` from NoteSource.
    3. Verify `receipt.noteHashInner == note.noteHashInner` and amount matches.
    4. Verify Schnorr signature over canonical payload using `sender_tpk_m`.
    5. Upsert annotation with `authoritative` + `receipt` provenance.
    6. Rejects on any binding or signature failure.
  - `markNoteAuthoritativeDeposit({ noteIndex })` — by caller intent; upsert annotation with
    `authoritative` + `deposit` provenance.
  - `markNoteChangeNote({ noteIndex })` — upsert annotation with `authoritative` + `change_derived`
    provenance.
  - `computeBalances()` — queries `noteSource.getNotes(...)`, filters to active notes, sums all
    active → `uxSpendable`, sums active notes whose `noteIndex` has an annotation with
    `authoritative` status → `authoritativeSpendable`.
  - `getAnnotation(noteIndex)` / `getReceipt(receiptId)` — read helpers.

### `localLedger/index.ts`

Re-exports types, `NoteSource`, `PxeNoteSource`, `FakeNoteSource`, `LocalLedgerDb`, receipt crypto
helpers.

### `appAttest/index.ts`

`export * from "./localLedger/index.js"`

---

## Tests

- **File**: `localLedger/LocalLedgerDb.test.ts`
- **Store backend**: `AztecIndexedDBStore.open(logger, undefined, true)` with `fake-indexeddb`
  (already a devDependency — no custom stub needed).
- **Note source**: `FakeNoteSource` with deterministic `NoteFacts` entries.
- **Test cases**:
  1. **Receipt-gated incoming note (happy path)** — generate a `GrumpkinScalar` sender key pair,
     construct a receipt with a real Schnorr signature, `upsertReceipt(...)` +
     `markNoteAuthoritativeByReceipt(...)` → note becomes authoritative and contributes to
     `authoritativeSpendable`.
  2. **Schnorr signature verification failure** — construct a receipt signed with the wrong key →
     `markNoteAuthoritativeByReceipt` rejects, note stays non-authoritative.
  3. **Secondary binding enforcement** — `markNoteAuthoritativeByReceipt` rejects if
     `receipt.noteHashInner != note.noteHashInner` (even with valid signature).
  4. **Deposit note (caller intent)** — `markNoteAuthoritativeDeposit(...)` makes a `receipt_id=0`
     note authoritative with `deposit` provenance.
  5. **Change note** — `markNoteChangeNote(...)` makes a `receipt_id=0` note authoritative with
     `change_derived` provenance.
  6. **receipt_id dedupe** — upserting a receipt with the same `receipt_id` is idempotent.
  7. **Balance recomputation after nullification** — nullify a note in `FakeNoteSource` →
     `computeBalances()` reflects the decrease in both `uxSpendable` and `authoritativeSpendable`.
  8. **Un-annotated notes** — notes with no annotation are counted in `uxSpendable` but NOT in
     `authoritativeSpendable`.

---

## Integration hooks (minimal)

- Export module from `packages/aztec-contracts/src/index.ts` via
  `export * from "./appAttest/index.js"`.
- Provide a small example snippet in the module docs showing how to build `PxeNoteSource` from
  `ObsidionWallet.pxe`.

---

## Dependencies

| Package             | Status                             | Provides                                                                                               |
| ------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `@aztec/foundation` | already in `package.json`          | `Schnorr`, `SchnorrSignature`, `GrumpkinScalar`, `Point`, `Fr`, `poseidon2HashWithSeparator`, `sha256` |
| `@aztec/kv-store`   | already in `package.json`          | `AztecAsyncKVStore`, `AztecAsyncMap`                                                                   |
| `@aztec/bb.js`      | transitive via `@aztec/foundation` | Barretenberg WASM (Schnorr auto-inits via `BarretenbergSync.initSingleton()`)                          |
| `fake-indexeddb`    | already a devDependency            | In-memory IndexedDB polyfill for tests                                                                 |

---

## Open items (Phase 1 — resolved)

- `fake-indexeddb` setup: resolved — top-of-file `import "fake-indexeddb/auto"` works.
- Barretenberg WASM: resolved — auto-initializes, idempotent, no issues in parallel.
- Secondary index: deferred — in-memory join over small note set is fine for v0.

---

---

# Phase 2: On-chain Integration Test (L2 Transfer)

> **Test file**: `test/localLedger/localLedgerIntegration.test.ts`
>
> **Goal**: Validate the full `PxeNoteSource` → `LocalLedgerDb` pipeline against real PXE notes
> produced by on-chain `ObsidionToken` operations (mint + private transfer). This replaces the
> `FakeNoteSource` with real PXE state.
>
> **Requires**: Aztec sandbox running at `http://localhost:8080`.

---

## Step 0: Contract cleanup — remove `total_supply`

Modify `contracts/obsidion_token/src/main.nr`:

1. Remove `total_supply: PublicMutable<u128, Context>` from `Storage`.
2. Remove `increase_total_supply_internal(amount)` function.
3. Remove `decrease_total_supply_internal(amount)` function.
4. Remove `total_supply()` view function.
5. In `mint_to_private`: remove `self.enqueue_self.increase_total_supply_internal(amount)`.
6. In `burn_private`: remove `self.enqueue_self.decrease_total_supply_internal(amount)`.

**Why**: Removes public state we don't need. Simplifies the contract and avoids the public→private
cross-call overhead in tests.

---

## Step 1: Compile ObsidionToken + generate artifact

```bash
./scripts/build_contracts.sh -c obsidion_token
```

Verify:

- `src/artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json` exists
- `src/artifacts/ObsidionToken.ts` generated by codegen

The generated TypeScript artifact (`ObsidionToken.ts`) will be the primary way to load the contract
in tests. If codegen produces an injectable artifact (like other contracts), we can import it
directly. Otherwise fall back to `loadContractArtifact()` from the JSON.

---

## Step 2: Test infrastructure — what we reuse, what we skip

**Sandbox**:

```bash
VERSION=3.0.0-devnet.20251212 aztec start --local-network
```

Must be running before tests. The sandbox listens on `http://localhost:8080`.

**Reuse from existing test infra** (`test/utils/helper.ts`):

- `setupTest()` → gives us `{ node, pxe, wallet, accounts, sponsoredFeePaymentMethod }`. The 3
  Schnorr accounts from `getInitialTestAccountsData()` serve as sender, recipient, and minter. This
  is the **sender PXE**.
- `setupAdditionalPXE(node)` → creates a second PXE sharing the same node but with its own data
  directory and note store. This is the **recipient PXE** — it sees only notes encrypted to its
  accounts, giving us real isolation.
- `SANDBOX_URL`, `TIMEOUT` constants.
- `sponsoredFeePaymentMethod` for fee payment.

**Two-PXE setup**:

We use separate PXE instances for sender and recipient to mirror production reality. Each PXE
independently syncs notes encrypted to its registered accounts.

```ts
// Sender PXE (primary)
const senderSetup = await setupTest(false)
const senderWallet = senderSetup.wallet
const senderAccount = senderSetup.accounts[0] // also the minter

// Recipient PXE (secondary, shares same node)
const recipientSetup = await setupAdditionalPXE(senderSetup.node, false)
const recipientWallet = recipientSetup.wallet
const recipientAccount = recipientSetup.accounts[1]
```

Both PXEs create the same 3 deterministic accounts from `getInitialTestAccountsData()`, so
`accounts[0]` has the same address on both PXEs. The sender uses their wallet to deploy/mint/
transfer. The recipient uses their wallet to query notes via `PxeNoteSource`.

After deploying the contract on the sender PXE, register it on the recipient PXE too:

```ts
await recipientWallet.pxe.registerContract({
  instance: tokenInstance,
  artifact: tokenArtifact,
})
```

**Skip / do NOT use**:

- `ContractService` — not needed. We deploy ObsidionToken directly via `Contract.deploy()`.
- `TokenService` — designed for the standard Wonderland token, not ObsidionToken.
- Anything under `src/services/`.

---

## Step 3: Key derivation — extracting `tsk_m` and `tpk_m` from test accounts

Test accounts are `AccountWithSecretKey`. To sign/verify receipts:

```ts
import { deriveKeys } from "@aztec/stdlib/keys"

const secretKey: Fr = account.getSecretKey()
const keys = await deriveKeys(secretKey)
const tskM = keys.masterTaggingSecretKey // GrumpkinScalar
const tpkM = keys.publicKeys.masterTaggingPublicKey // Point (Grumpkin)
```

This is deterministic from the account secret — no PXE calls needed.

---

## Step 4: Deploy ObsidionToken

Load artifact and deploy directly (no `ContractService`):

```ts
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"

const artifactJson = await import(
  "../../src/artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json"
)
const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)

const token = await Contract.deploy(
  wallet,
  artifact,
  ["ObsidionTest", "OBT", 9, minterAddress],
  "constructor_with_minter",
)
  .send(sendOptions)
  .deployed()
```

**Minter**: set to `accounts[0].getAddress()` — this account will mint tokens to others.

---

## Step 5: Mint tokens to sender (private)

```ts
await token.methods
  .mint_to_private(senderAddress, rawAmount, 0) // receipt_id=0 for non-transfer mint
  .send(sendOptions)
  .wait()
```

After this, sender's PXE will have one `ObsidionTransferNote` with `value=rawAmount` and
`receipt_id=0`.

---

## Step 6: Execute private-to-private transfer with capsule

The `transfer_private_to_private` function loads an encrypted receipt log from PXE capsules:

```noir
let encrypted_receipt_log_opt: Option<[Field; PRIVATE_LOG_SIZE_IN_FIELDS]> =
    capsules::load(self.address, receipt_id);
assert(encrypted_receipt_log_opt.is_some(), "missing receipt capsule");
```

### Capsule setup

`PRIVATE_LOG_SIZE_IN_FIELDS = 18`. We create a capsule with the token contract address, the
`receipt_id` as slot, and a dummy 18-field payload:

```ts
import { Capsule } from "@aztec/stdlib/tx"

const receiptId = Fr.random()
const capsuleData = Array.from({ length: 18 }, () => Fr.ZERO)
const capsule = new Capsule(token.address, receiptId, capsuleData)
```

### Send the transfer

```ts
await token.methods
  .transfer_private_to_private(senderAddress, recipientAddress, amount, receiptId, 0)
  .send({ ...sendOptions, capsules: [capsule] })
  .wait()
```

After this:

- **Recipient** gets an `ObsidionTransferNote` with `value=amount`, `receipt_id=receiptId`.
- **Sender** gets a change note with `value=(minted - amount)`, `receipt_id=0` (if change > 0).
- The consumed mint note is now nullified.

---

## Step 7: Read notes via `PxeNoteSource` (two-PXE)

Each side reads notes from their **own** PXE:

```ts
// Recipient reads from recipient PXE
const recipientNoteSource = new PxeNoteSource(recipientWallet.pxe)
const recipientNotes = await recipientNoteSource.getNotes({
  token: token.address,
  scope: recipientAddress,
})

// Sender reads from sender PXE
const senderNoteSource = new PxeNoteSource(senderWallet.pxe)
const senderNotes = await senderNoteSource.getNotes({
  token: token.address,
  scope: senderAddress,
})
```

**Verify recipient `NoteFacts`**:

- `note.amount` matches the transfer amount.
- `note.receiptId` matches the `receipt_id` we passed.
- `note.status` is `active`.
- `note.noteIndex` is a valid bigint.
- `note.noteHashInner` is a non-zero hex string.

**Verify sender notes**:

- Should have a change note with `receipt_id=0` (if amount < minted), status `active`.
- The original mint note may appear as `nullified` (PxeNoteSource queries `ACTIVE_OR_NULLIFIED`).

### Storage slot consideration

`PxeNoteSource` accepts an optional `storageSlot`. If omitted, `getNotes` returns all notes for the
contract. Since `ObsidionToken` has only one note type (`ObsidionTransferNote` in the
`private_balances` set), omitting it should work fine. If it returns unexpected notes, we can look
up the storage slot from the contract's compiled metadata (4th field in Storage → likely slot 4, but
exact value depends on Noir compilation).

---

## Step 8: Build Schnorr receipt and annotate

On the sender side, **before or after** the transfer, build and sign the receipt:

```ts
const senderKeys = await deriveKeys(senderAccount.getSecretKey())
const senderTskM = senderKeys.masterTaggingSecretKey
const senderTpkM = senderKeys.publicKeys.masterTaggingPublicKey
const senderTpkMHash = await senderTpkM.hash()

const payload = buildReceiptPayload({
  receiptId,
  noteHashInner: Fr.fromString(recipientNote.noteHashInner),
  amount: transferAmount,
  recipientUserId: Fr.random(), // placeholder for v0
  senderTpkMHash,
})
const sig = await signReceipt(payload, senderTskM)

const receipt: ReceiptRecord = {
  receiptId: receiptId.toString(),
  noteHashInner: recipientNote.noteHashInner,
  amount: transferAmount.toString(),
  recipientUserId: Fr.random().toString(),
  senderTpkMHash: senderTpkMHash.toString(),
  senderTpkMHex: pointToHex(senderTpkM),
  schnorrSigHex: schnorrSigToHex(sig),
  verificationStatus: VerificationStatus.Pending,
}
```

**Important**: The `noteHashInner` in the receipt MUST match the `noteHashInner` from PXE
(`NoteDao.noteHash`). This is the secondary binding check. We read it from `PxeNoteSource` output
after the transfer lands.

---

## Step 9: Create `LocalLedgerDb` and verify (each PXE gets its own)

**Recipient side** — uses `recipientNoteSource` (backed by recipient PXE):

```ts
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

const recipientStore = await AztecIndexedDBStore.open(logger, "recipient-ledger", true)
const recipientDb = new LocalLedgerDb(recipientStore, recipientNoteSource, {
  scope: recipientAddress,
  token: token.address,
})

await recipientDb.upsertReceipt(receipt)
await recipientDb.markNoteAuthoritativeByReceipt({
  noteIndex: recipientNote.noteIndex,
  receiptId: receiptId.toString(),
})

const recipientBalances = await recipientDb.computeBalances()
expect(recipientBalances.uxSpendable).toBe(transferAmount)
expect(recipientBalances.authoritativeSpendable).toBe(transferAmount)
```

**Sender side** — uses `senderNoteSource` (backed by sender PXE):

```ts
const senderStore = await AztecIndexedDBStore.open(logger, "sender-ledger", true)
const senderDb = new LocalLedgerDb(senderStore, senderNoteSource, {
  scope: senderAddress,
  token: token.address,
})

const senderNotes = await senderNoteSource.getNotes({
  token: token.address,
  scope: senderAddress,
})
const changeNote = senderNotes.find(
  (n) => n.receiptId === Fr.ZERO.toString() && n.status === NoteLiveness.Active,
)
await senderDb.markNoteChangeNote({ noteIndex: changeNote.noteIndex })
```

---

## Test cases (integration)

All tests share a single `beforeAll` that runs `setupTest()`, deploys `ObsidionToken`, and mints an
initial balance. Tests run sequentially (sandbox is stateful).

| #   | Test                                               | Validates                                                                                                                                                  |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Mint → PxeNoteSource decodes correctly**         | `PxeNoteSource.getNotes()` returns a `NoteFacts` with correct `amount`, `receiptId="0x0…"`, `status=active`, valid `noteIndex`/`noteHashInner`.            |
| 2   | **Mint → deposit annotation → balance**            | `markNoteAuthoritativeDeposit` on minted note → `authoritativeSpendable` equals minted amount.                                                             |
| 3   | **Transfer → recipient gets note with receipt_id** | After `transfer_private_to_private(…, receiptId)`, recipient's PxeNoteSource shows a note with `receiptId` matching what we sent.                          |
| 4   | **Transfer → full receipt flow (end-to-end)**      | Sign receipt with sender's `tsk_m` → `upsertReceipt` → `markNoteAuthoritativeByReceipt` → `authoritativeSpendable` = transferred amount on recipient side. |
| 5   | **Transfer → sender change note**                  | Sender's PxeNoteSource shows a change note (`receipt_id=0`). `markNoteChangeNote` → provenance = `change_derived`.                                         |
| 6   | **Un-annotated note**                              | Without calling any `mark*`, `uxSpendable > 0` but `authoritativeSpendable = 0`.                                                                           |

---

## Ordering / sequencing

Because sandbox state persists across tests and the contract state is cumulative:

1. Deploy + mint happens in `beforeAll`.
2. Tests 1–2 verify the mint.
3. Transfer happens once (in test 3 or a shared `beforeAll` for the transfer block).
4. Tests 3–6 verify post-transfer state.

Alternatively: each test case mints fresh → transfers fresh, so they're independent. This is cleaner
but slower (each mint+transfer is ~10s on sandbox). If test time is acceptable, prefer independence.

---

## Open questions to resolve during implementation

1. **Capsule send options**: Verify that `{ capsules: [capsule] }` is accepted by `.send(options)`.
   The `SendInteractionOptions` type includes `capsules?: Capsule[]`, so this should work, but the
   interaction between capsule slot keying (contract address + receipt_id) and PXE's capsule store
   needs a live test.

2. **Storage slot for PxeNoteSource**: If omitting `storageSlot` returns notes from other storage
   slots (unlikely for a single-note-type contract), we'll need to discover the slot. Can be read
   from the contract artifact metadata or found empirically.

3. **Recipient PXE note sync timing**: The recipient PXE syncs independently from the sender PXE.
   After the sender's `.send().wait()` completes (tx is mined), the recipient PXE should eventually
   sync the new note. We may need a short polling loop or `await recipientWallet.pxe.syncNotes()`
   (if available) to ensure the recipient has the note before reading.

4. **Contract registration on recipient PXE**: The recipient PXE must have the ObsidionToken
   contract registered (via `pxe.registerContract(...)`) to decode notes for that contract. Without
   it, `getNotes` won't return notes for an unknown contract.

5. **`noteHashInner` source**: `NoteDao.noteHash` is the **inner** note hash (before siloing).
   Confirm this is what `PxeNoteSource` exposes and what the receipt's `noteHashInner` should bind
   to. This was assumed in the mock tests but needs live verification.
