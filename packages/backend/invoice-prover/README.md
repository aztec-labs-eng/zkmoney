# @obsidion/invoice-prover

A repaired, DKIM-signed invoice goes in; a zero-knowledge proof of its payable total comes out. The
scanner finds and describes, the wallet pays, **this service proves**.

The proof asserts three things about one message: that the named sender DKIM-signed it, that the
signing domain is organizationally aligned with the From domain, and that a specific amount is the
payable total of the signed body — chosen by a classifier over _every_ currency figure in that body.

## Four rules

**1. Trusted for availability, never for correctness.** This service cannot forge a proof without
the sender's DKIM private key. The entire range of malicious behaviour open to it is: refuse, or
prove something true. That is why a missing circuit answers `503` and never a result. A figure this
service computed and returned would be indistinguishable to the caller from a proven one and worth
nothing to a verifier — so nobody may later "optimise" this into asserting an answer instead of
proving one.

**2. The signature is re-verified here.** The caller is the party that benefits from a proof, so its
word that a message verified is worth nothing. `packages/backend/invoice-scanner/src/mailcore` — the
reference verifier that currently passes fourteen real invoices — runs again, in this process, on
the bytes that arrived, and its verdict is the gate. It is imported, never restated
(`src/witness/oracle.ts`), so there is one DKIM verifier and one classifier in the repo.

**3. Nothing about a message is logged**, at any level: no body, no subject, no address, no header,
no amount, no fragment of any of them. `src/logging.ts` is the whole logging surface.
`test/noContentLogging.test.ts` enforces it three ways — `console` appears nowhere but the logger
and the boot banner, no `log()` call site names anything payload-shaped, and a real request runs
with the console captured and must print nothing that appears in the message.

**4. Every request is bounded** — a byte cap on the envelope, a rate limit per viewer IP, and a cap
on proofs in flight. The last is the one that actually protects a CPU-bound host; a rate limit only
spaces the arrivals.

## POST /prove

```jsonc
{
  "message": "<base64 or base64url of the repaired message bytes>",
  "anchors": {
    // All optional. Each one supplied is checked against the one derived here.
    "dkimField": { "index": 0, "length": 0 },
    "fromField": { "index": 0, "length": 0 },
    "sdid": { "index": 0, "length": 0 },
    "fromDomain": { "index": 0, "length": 0 },
    "bodyHashIndex": 0,
    "expiry": 0,
    "candidateOffsets": [0]
  }
}
```

**Anchors are a checked hint, never a source of truth.** The scanner already found where the signing
domain, the From domain and the currency figures sit, and sending them saves no work here: every one
is re-derived from the message and compared. A service that took the caller's offsets would let the
caller point the circuit at bytes of its choosing, which is the whole attack candidate-completeness
exists to close. A mismatch is a `409` naming the field, because it means the scanner and the prover
are looking at different messages.

On success:

```jsonc
{
  "now": 1775553262,
  "proof": ["0x…"],
  "publicInputFields": ["0x…"], // positional, as an on-chain verifier reads them
  "publicInputs": {
    "now": "0x…",
    "payeeDomainHash": "0x…",
    "amount": "0x…",
    "currency": "0x…",
    "reference": "0x…",
    "nullifier": "0x…",
    "signerKeyHash": "0x…"
  }
}
```

`now` is the service's own clock and is a public input, so the verifier sees the value that was
actually used. A caller-supplied one would let an expired signature be proved fresh.

## POST /prove/invoice

The invoice tree, proved here instead of in the browser: the same leaf proofs and attachment lanes the extension's proving document makes (`packages/mail-extension/src/prove/pipeline.ts`, imported and never restated), over the Node port, on a worker thread. The escrow verifies exactly these, so the choice of where to prove changes nothing downstream — only who saw the message.

```jsonc
{
  "body": "<base64 of the canonicalised signed body>",
  "headers": "<the header block as delivered>",
  "bodyHash": "<bh= the caller saw, or null>" // a checked hint
}
```

Rule 2 holds here too: the message is put back together from the header block and the body and the reference verifier runs on it. Canonicalisation is idempotent, so `bh=` lands where the sender left it, and the body handed over must be byte for byte the one the signature covers (`409 anchor_mismatch`, field `body` or `bodyHash`). The header block the extension's queue keeps is unfolded, which a relaxed header canonicalisation reads exactly as the delivered one; a message signed `c=simple/*` does not verify from it and is refused, not proved.

A tree is minutes, so the answer is a job: `202` with `{ id, status, done, total, stage, error, proof }`, then `GET /prove/invoice/:id` until `status` is `done` (with `proof`, the extension's `StoredProof` minus the message id) or `failed` (with `error`). The job is keyed on the bytes, so posting the same message again answers `200` with the job already running. Jobs prove one at a time; over `INVOICE_PROVER_MAX_QUEUED_INVOICES` in flight the answer is `429 prover_busy`, a circuit missing from `packages/contracts/circuits` is `503 circuit_unavailable` naming it, and a tree past `INVOICE_PROVER_INVOICE_TIMEOUT_MS` is failed with `proving timed out`. The message is dropped the moment the run settles; the result waits `INVOICE_PROVER_RESULT_TTL_MS` to be collected. The bearer gate covers the poll as well as the post; the rate limit covers the post alone. `DELETE /prove/invoice/:id` cancels: a queued job never runs, and a running one is answered `failed` with `error: "cancelled"` while the tree it was proving runs to its end and is dropped, since a proof in a worker cannot be interrupted.

The tree proves across a pool of worker threads (`src/invoice/pool.ts`), each its own bb.js at a slice of the cores: the page leaves and the inflate proof depend only on their plans and run at once, and the body's leaves chain off each other's solved witness rather than each other's finished proof, so a leaf proves while the next one solves. Every seam check runs in chunk order over the proofs' own public inputs, exactly as in the browser. The pool is sized from the host unless `INVOICE_PROVER_WORKERS` says: one worker per 12 cores and per 8 GiB (a worker is ~6 GiB at 16 threads), at most 14, which is every proof one job can have in flight; each worker gets `cpus / workers` bb.js threads, at most 128. On a 192-core, 752 GiB host that is 14 workers at 13 threads. Proving barely scales with threads past 16 (an interior leaf: 13-17 s at 16, 12.8 s at 32, 10 s at 64, 8.5 s at 128), so wide pools of narrow workers win. The workers are warmed at boot, every circuit loaded and its key computed, and each verification takes the cached key instead of recomputing it (6 s a proof under bb.js's own `verifyProof`).

Measured on that host through the pipeline the route runs, the extension's attached demo (three leaves, one inflate proof, one page leaf): 148.5 s on one worker at 128 threads, 101 s over the pool. A synthetic dense page (three leaves, one inflate proof, ten page leaves, seven fold nodes): 391 s serial for the fourteen proofs before folding, 107 s over the pool with folding included. What remains is the body chain, three witness solves of 12-20 s each in sequence plus one proof; a native `nargo execute` solves the same leaf in 11-15 s with byte-identical witness bytes, so it is not a lever either. `test/browser/pdfProof.spec.ts` end to end: 172.7 s with the queue sent here against 356.0 s proved in Chromium at 16 threads before the pool; see the extension's README for the current figure.

The extension takes this path when `prover.config` in its `chrome.storage.local` reads `{ "where": "remote", "baseUrl": "http://localhost:8066" }` (plus `authToken` outside test mode): `readProverConfig` / `writeProverConfig` in `packages/mail-extension/src/prove/index.ts`, and `PROVER_URL=http://localhost:8066` for `test/browser/pdfProof.spec.ts`. Absent, the extension's keeper probes for this service on its own (the origin the invoice service's `/health` names, then its build's default) and takes it when `/health` answers with `invoiceTree: "configured"` and either `testMode` or a token it holds; `PROVER_URL=auto` runs the spec that way. Nothing answering, the queue proves in the browser and the message never leaves it.

### Refusals

| Status | `reason`                                             | What it means                                         |
| ------ | ---------------------------------------------------- | ----------------------------------------------------- |
| 400    | `invalid_request` / `invalid_message`                | schema, or a `message` that is not base64             |
| 409    | `anchor_mismatch` (+ `field`)                        | a supplied offset does not match the message          |
| 413    | `message_too_large`                                  | over `INVOICE_PROVER_MAX_REQUEST_BYTES`               |
| 422    | `l= tag rejected`, `signature expired`, …            | the reference verifier's own verdict, verbatim        |
| 422    | `signing domain is not aligned with the From domain` | a pass that is the platform's word, not the payee's   |
| 422    | `payable total is ambiguous`                         | under the circuit's `MIN_MARGIN`                      |
| 422    | `unsatisfiable_witness`                              | the circuit rejected the witness                      |
| 429    | `rate_limited` / `prover_busy`                       | too many requests, or too many proofs already running |
| 500    | `prover disagrees with the reference verifier`       | a bug to find, never routed around                    |
| 503    | `circuit_unavailable`, `circuit_stubbed`, …          | no proof is possible; nothing else is returned        |
| 504    | `prove_timeout`                                      | the proof outran `INVOICE_PROVER_TIMEOUT_MS`          |

## The circuit seam

`src/prover/index.ts` is the interface the circuit drops into. Until
`packages/contracts/circuits/zkEmail` stops returning stub values, leave
`INVOICE_PROVER_CIRCUIT_ARTIFACT` unset: the service still builds the whole witness — so a message
that could not be proved anyway is refused for _that_ reason — and then answers
`503 circuit_unavailable`.

Point it at the compiled artifact and `src/prover/bb.ts` takes over, on the same FFI path the
shipped zkJWT prover uses (`@aztec/noir-noir_js` for witness generation, `@aztec/bb.js` UltraHonk
for the proof). Those two are loaded by a runtime import rather than declared as dependencies: a
prover host installs them, a machine that only builds witnesses does not, and there the service
boots and refuses cleanly. Every way it can go wrong — no artifact, no toolchain, an artifact whose
ABI is not this circuit, a circuit still asserting against its stub sentinel — comes back as a `503`
naming which.

Build the circuit with the repo's own toolchain, never a globally installed `nargo`:

```sh
./scripts/build_contracts.sh -c zkEmail
```

## Witness

| Circuit struct    | Built by                    | Refereed by                                                  |
| ----------------- | --------------------------- | ------------------------------------------------------------ |
| `DkimWitness`     | `src/witness/preimage.ts`   | the RSA check — a preimage that does not verify is discarded |
| `BodyWitness`     | `src/witness/body.ts`       | the signed `bh=`, hashed over the exact bytes handed on      |
| `ClassifyWitness` | `src/witness/candidates.ts` | the circuit, which re-derives the set from every byte offset |

`src/witness/preimage.ts` is the one place this package restates the reference instead of calling
it: the canonicalisation is internal to `mailcore`, and the circuit needs byte offsets only the
assembler knows. Two rules carry it, and getting either wrong reports **zero** passes on real mail —
header fields are consumed bottom-up, so a name repeated in `h=` takes the last instance in the
message first and a name with no instance left contributes nothing; and `b=` is emptied on the
signature _being verified_, not on the first `DKIM-Signature` field. `test/preimage.test.ts`
reproduces all eleven preimages the corpus's independent signer produced, byte for byte, and pins
each rule with its own named case.

`prefix_blocks` is zero and stays zero. Partial SHA-256 can only pre-consume a _prefix_, and only
the tail reaches the classifier, so every byte moved into the prefix is a byte the candidate scan
cannot see — and a prover who could pre-hash a chosen prefix would put the real total in it. The
circuit discharges that obligation on `prefix_blocks == 0`; anything else needs the prefix bound to
a MIME preamble first.

## Config

Everything is env — there is no config profile to resolve and no database. On a deployed tier the
secrets arrive as SSM SecureStrings, exactly as account-service loads its own. See `.env.example`.

| Variable                               | Required | Meaning                                                |
| -------------------------------------- | -------- | ------------------------------------------------------ |
| `INVOICE_PROVER_AUTH_TOKEN`            | yes      | bearer token for `/prove`                              |
| `INVOICE_PROVER_CIRCUIT_ARTIFACT`      | no       | compiled zkEmail artifact; unset means 503             |
| `INVOICE_PROVER_VERIFIER_TARGET`       | no       | passed to bb when the consumer needs a specific target |
| `INVOICE_PROVER_MAX_REQUEST_BYTES`     | no       | envelope cap, default 1 MiB                            |
| `INVOICE_PROVER_MAX_CONCURRENT_PROOFS` | no       | proofs in flight, default 2                            |
| `INVOICE_PROVER_RATE_WINDOW_MS/_MAX`   | no       | per-IP budget, default 10 a minute                     |
| `INVOICE_PROVER_TIMEOUT_MS`            | no       | wall clock for one proof, default 5 minutes            |
| `INVOICE_PROVER_INVOICE_TIMEOUT_MS`    | no       | wall clock for one invoice tree, default 20 minutes    |
| `INVOICE_PROVER_MAX_QUEUED_INVOICES`   | no       | invoice jobs held, running or waiting, default 8       |
| `INVOICE_PROVER_RESULT_TTL_MS`         | no       | how long a finished tree waits, default 30 minutes     |
| `INVOICE_PROVER_WORKERS`               | no       | worker threads the tree proves across; unset sizes from the host |
| `INVOICE_PROVER_THREADS`               | no       | bb.js threads per worker; unset shares the cores across them |
| `INVOICE_PROVER_KEY_RECORDS`           | no       | test mode only: DKIM records file instead of DNS       |
| `IS_TEST_MODE`, `FREEZE`, `PORT`       | no       | bearer pass-through, kill switch, port 8066            |

`IS_TEST_MODE=true` opens the bearer gate in front of a CPU-bound endpoint, so it is refused on any
deployed tier (`OBSIDION_TIER` set, or a deployed `NODE_ENV`) unless `ALLOW_TEST_MODE=true` says
otherwise.

## Run (local)

```sh
IS_TEST_MODE=true pnpm start
curl -s localhost:8066/health
```

For the extension's demo invoices, whose key is in no DNS:

```sh
IS_TEST_MODE=true INVOICE_PROVER_KEY_RECORDS=../../mail-extension/test/fixtures/corpus/keys.json pnpm start
```

## Test

```sh
pnpm test        # no network and no database
pnpm test:prove  # the attached demo through /prove/invoice, for real: minutes, circuits on disk
```

The suites drive the ten committed vectors in
`packages/contracts/circuits/zkEmail/test/vectors/out/`: synthetic messages signed by an RFC 6376
signer that shares no code with the reference verifier, each stamped with the reference's verdict
verbatim. DNS is answered from those vectors' own published key, so nothing here reaches the network
and no real mail is involved.

## Limits worth knowing

- The circuit's `BODY_MAX_LEN` is 8192 bytes while a real invoice body is ~85 KiB, so a real message
  is refused for capacity today. The body lane raises it.
- The classifier runs over the **canonicalised body**, because that is what the circuit scans. A
  message whose text part is base64 or quoted-printable holds no readable currency figure there at
  all and is refused for having none — the scanner reads a decoded part, and the two only coincide
  for bodies delivered as plain 7bit/8bit text.
