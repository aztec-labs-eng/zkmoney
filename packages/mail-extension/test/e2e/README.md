# The demo, end to end

One command drives a DKIM-signed invoice all the way to a payout proof, and reports what every step did:

```shell
cd packages/mail-extension
pnpm e2e
```

A few minutes on a 192-core host: the tree is the cost (measured at 93.6 s for the attached shape over two chunks and 28.6 s for the printed one over a single leaf), and each payout proof is about ten seconds (execute 2.2 s, prove 5.1 s, verify 1.8 s). No network, no credentials, no sandbox. It proves against the committed circuit archives, so a checkout with no `nargo` runs it.

The chain it drives is the product's whole claim, in eight steps:

**a supplier's own domain signed a document -> the document says pay this account this amount -> a proof says so over the signed bytes -> a payment provider issued an address that funds a transfer to that account -> a proof says so over the bytes the provider signed -> the two proofs publish the same `iban_hash`.**

That last equality is the point. It is what makes paying a deposit address the same act as paying the account printed on the invoice, with nobody's word taken for the account at either end.

## What it does today

Two message shapes, and the difference between them is the demo's gap rather than a detail.

| | 1 signature | 2 invoice | 3 tree | 4 stream | 5 pages | 6 transfer | 7 payout proof | 8 join |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **attached**, body EMPTY and the invoice in a base64 PDF | PASS | PASS | **GAP** | PASS | PASS | PASS | PASS | **GAP** |
| **printed**, the same invoice in the signed body | PASS | PASS | **GAP** | SKIP | SKIP | PASS | PASS | **PASS** |

`attached` is the target: it is what a supplier's accounting package actually sends. `printed` is not a softer version of it. It is the shape the recursion tree can read on its own, because a leaf sweeps the signed bytes as they stand and the target's signed bytes are base64. Steps 4 and 5 are the attachment lanes over the target: the base64 leaf's decoded window is held to the inflate proof, and the page leaves are held to the inflate proof's plaintext, which is two of the three seams the escrow's `join_attachment` closes. The third, the objects proof, is what still stands between step 3's GAP and a PASS.

Every step is pinned to one of those outcomes, and a step that stops matching its pin fails the run. That works in both directions: a step that breaks is caught, and so is a step that starts passing while this README still calls it a gap. Moving a pin means editing `PINS` in `chain.ts` and the paragraph here beside it.

## Knobs

| Variable | Default | What it does |
| --- | --- | --- |
| `E2E_PROVE=0` | proving on | Stops after step 2. Seconds instead of minutes, and the only fast way to iterate on the reading steps. |
| `E2E_SHAPE=attached\|printed\|printed-and-attached\|both` | `both` | Which fixture shapes to drive. `printed-and-attached` is outside `both`: it carries the invoice in the text part AND attached, which is the only shape the monolithic circuit reads, and it exists so the two designs can be measured over one set of signed bytes. |
| `E2E_EML=<path>` | none | Drive a message a human exported from a real mailbox instead of the fixtures. Its key is resolved over DNS, and nothing about it is pinned. |
| `E2E_PDF=<path>` | none | Drive a real PDF in the attached shape under the harness key: a producer's document, our signature. Every step after the first runs over the document; nothing is pinned. |
| `E2E_BRIDGE_SINK_URL`, `E2E_BRIDGE_TRANSFER_ID`, `E2E_BRIDGE_INTENT_ID`, `E2E_BRIDGE_KEY_PEM` | none | The live Bridge leg. All four or none. |

## What a human has to do by hand

**For the default run: nothing.** The fixtures are generated and signed in-process from the corpus keypair in `test/fixtures/corpus/keys.json`, which is minted locally and published nowhere. The signatures are real RSA-2048 over real canonicalised bytes; what is not real is the supplier.

**To drive real mail**, export one message from Gmail (the three-dot **More** menu on the message itself, **Download message**, or **Show original** and then **Download Original**) and point the harness at it:

```shell
E2E_EML=~/mail/invoice.eml pnpm e2e
```

Do not forward a message to yourself to collect it: forwarding replaces `From:` and either strips the signature or leaves one that cannot verify. `../README.md` covers the export in more detail, and why a copy-paste out of Show original is not a message.

**To drive the live Bridge leg**, four things, in this order:

1. Run the sink: `cd packages/backend && npx tsx due-sink/sink.ts` (port 8099, or `DUE_SINK_PORT`).
2. Put a public URL in front of it: `cloudflared tunnel --url http://localhost:8099`, or ngrok.
3. In the Bridge dashboard, register `https://<tunnel-host>/webhooks/due` as a webhook endpoint subscribed to transfer events, and copy the PEM Bridge publishes for the developer account.
4. Pay the invoice through `invoice-scanner` on the bank route, so the service creates the transfer with `client_reference_id` set to the commitment, and note the intent id and transfer id it answers with.

Then:

```shell
E2E_BRIDGE_SINK_URL=http://localhost:8099 \
E2E_BRIDGE_TRANSFER_ID=... \
E2E_BRIDGE_INTENT_ID=... \
E2E_BRIDGE_KEY_PEM=~/bridge.pem \
pnpm e2e
```

**The harness deliberately does not create the transfer.** The reference Bridge signs back has to be the service's own commitment to the intent it minted, and `invoice-scanner`'s `preparePayout` is the one place that mints it. Catching the signed delivery, verifying it and proving over it is the harness's, and that half is real code either way.

## What each step proves

**1. The signature.** `mail-core`'s `verifyMessage` over the raw bytes: RSA-2048 against the key the signing domain published, the body hash against `bh=`, `l=` refused outright, and `d=` organizationally aligned with the From domain. Only `verified-and-aligned` passes; an unaligned pass is the sending platform's word rather than the payee's, and the step fails loudly rather than continuing on one. It also returns the body the signature actually covers, which every later step reads instead of the delivered bytes: a relay may write to a body after signing, and an amount read from what it wrote is an amount nobody signed.

**2. The invoice.** The extension's own reader, `totalOf` and `payoutOf`, over those signed bytes: text parts first, an attached PDF second, `readPdfText` reconstructing the page from its content stream, and `mail-core`'s classifier picking the payable total out of every currency figure on it. Printed with the margin and with which artifact it came off, so a reader can see the total was chosen over the subtotal and the VAT rather than found by a lucky regex. A reader that finds nothing prints `parseTrace` instead, because "no payable total" has one wording and a dozen causes. This step proves nothing cryptographically. It is the reading the proof has to agree with.

**3. The leaves.** `planLeaves` splits the signed body into 5,120-byte chunks and proves one leaf per chunk, and nothing above them: the escrow verifies every leaf itself and joins them in its own circuit, so `n` chunks cost `n` proofs. Each leaf reads one window and verifies nothing; the orchestrator checks each seam under `fold`'s own rules, so a set the escrow would reject is named by chunk rather than by a reverted transaction. The claims carry the SHA-256 of the whole body, the candidate count, the largest figure and the destination state the leaves read. The harness checks they cover the body and hash to the body's own digest, then reduces the destination state with `invoice_destination::finalize`, which is the reduction the escrow does, and prints the `iban_hash` that comes out. It also prints the largest figure against the total the reader offered.

Two of the three numbers the escrow publishes are therefore already on a claim: the amount as `max_minor`, the destination as `dest`. The currency is the third and is on no claim, because a currency belongs to a candidate and the records ride the chain as a commitment until the escrow replays them.

The escrow itself is **not attempted**, and its circuit is no longer the reason. Both seams are real: `invoice_dkim::verify_dkim` verifies the signature and `score::pick` scores the candidate set. What is missing is the witness, on this side — see "What does not run" below.

**4. The stream.** The attachment's content stream, found by `contentStreams` and placed by `locateDecoded` into the base64 chunk whose leaf decodes it, in that chunk's own frame. Step 3 has already had that leaf publish `decoded_commit` over the window; this step proves the stream inflated through the `inflate` bin with the same span and holds the two proofs' public inputs to one another: the commitment, the offset, the length and `closed`. Equal means the plaintext the next step reads is provably the bytes the supplier signed, decoded. On the demo message the plan is `sweep 320, base64 5952, final 204` and the stream sits at decoded offset 343 of chunk 1.

**5. The pages.** The page lane over the same PDF: `scanPage` cuts each page's content into 992-byte leaves with the circuit's own tokeniser and every state that crosses a cut, `page_figures` proves each, and `joinFailure`, the mirror of `join_attachment`'s seam rules, checks each leaf against the one before it. The first page's last leaf leaves the content sponge exactly where the inflate proof said the plaintext ends, which is the seam that ties what the page leaves classified to the stream step 4 bound. The figures the leaves absorbed are printed against the total the reader offered.

**6. The transfer.** A `transfer.created` event reaches the sink, and `pollBridgeWebhook`, the extension's own poller, reads it back and verifies the RSA signature here, over the double SHA-256 Bridge signs, against a key the harness holds rather than one the sink offers. The sink is not trusted and does not have to be: it stores blobs. The reference in the body has to open to the commitment for this intent and this account, or the delivery is walked past. What the payee receives is then read by the rule the circuit mirrors, the first `"amount":` and `"currency":` inside the one `"destination"` object, and held to the invoice's figure: a transfer for the wrong figure is the demo not holding.

**7. The payout proof.** `payoutAttest` verifies that same signature *inside the circuit*, recomputes the commitment from the intent and the account, and reads four values out of the bytes it verified: the `client_reference_id`, which has to equal the commitment, the `to_address` beside it, and the `amount` and `currency` of the one `destination` object. All by a uniqueness rule, because the circuit has no JSON parser: a second `"to_address":` or a second `"destination":` in a body is a refusal rather than a choice, and a member is the first key inside the object's braces, which is what keeps the top-level `"amount":` (the funding side) from being read as the payee's. It publishes `bridge_key_hash`, `iban_hash`, the packed address, `deposit_address_hash`, which is what the escrow nullifies so one deposit address settles one invoice, the commitment, and the destination's minor units and packed currency, as the invoice leaves publish a figure. The harness also checks the circuit and the browser reader read the same values: a disagreement there would mean the extension offering to pay an account no proof can be made about.

**8. The join.** The two `iban_hash` values, side by side: the one the payout proof published over the bytes Bridge signed, the one the leaves published over the bytes the supplier signed, and the one computed here from the document for comparison. Equal means the deposit address IS the printed account. The payout proof's commitment is also held against the one recomputed here, so a transfer minted for another invoice to the same supplier cannot stand in. On the target shape the leaves publish none, so the step reports what it can and calls the rest a gap.

## What does not run, and what closes it

**The leaves read nothing out of a base64 body.** A leaf sweeps the signed bytes as they stand, and an attached invoice's signed bytes are base64: no separator byte, so no figure parses, and no `IBAN:` label, so no destination is read. This is the demo's central gap and it is not the escrow's. Closing it is a leaf that decodes: base64 first, then DEFLATE for a compressed PDF stream. The claim already carries the DEFLATE bit cursor across chunk edges (`invoice_claim::inflate`), which is the seam that work will land against, and `libs/claim/src/boundary.nr` carries the costing for a leaf that inflates.

**The escrow's circuits are real; nothing builds their witness.** `invoice_dkim::verify_dkim` verifies RSA-2048 over the header, reads `bh=` from the pinned DKIM-Signature field, rejects `l=`, holds `x=` against `now`, and requires the signing domain organizationally aligned with From. It is a lib crate at `circuits/libs/dkim` because `zkEmail` and the escrow both need it and nargo does not let one binary depend on another. `score::pick` computes the four global features and the pick, identical to the reference's weights. Measured with `bb gates -s chonk`, `PaylinkEmail::deposit_with_invoice` is 356,294 gates with both landed, against 52,704 with both stubbed — the signature about 162,600 of the difference and the scoring about 141,000 — and its `ecc_op` block is 0, so neither costs anything against the transaction's ECC op budget.

Two witnesses are missing, both on this side. The DKIM witness — the signed header preimage, the key limbs and the pointers into it — is constructed by `mail-core` already to verify a signature outside a circuit, but not exposed. The `CandidateRecord` list the leaves' chain opens to is the harder one, and it is **gated on the leaf's label table**: `invoiceTree/libs/leaf/src/features.nr` carries 16 labels where the reference and the escrow's scorer carry 67, so records derived from the reference would not reproduce the weight the leaves absorbed and `replay` would not open the chain. Until those tables agree, a candidate list either fails to open the chain or is built from a table that disagrees with what a payer was shown. That is the port `mail-core/test/classify.test.ts` declares as `LEAF_PORT`, and it is on the critical path rather than beside it.

**The default run signs its own delivery.** Real Bridge-signed deliveries exist on file, in `packages/backend/invoice-scanner/test/fixtures/bridge/deliveredEvents.json`, and one of them carries our commitment; `bridgeWebhook.test.ts` verifies and reads all three. They were created for a fixture intent, not for the invoice this demo pays, so the chain cannot join to them. With no credentials the harness therefore delivers the pay page's own stand-in, an event shaped as Bridge's `transfer.created` and signed with a key minted for the run, and prints `SIGNED HERE, NOT BY BRIDGE` where the provenance goes. The one substitution is who holds the key. Closing it is the live leg above.

**Proving runs in Node here, not in a browser.** Same circuits, same orchestrator, same claims, and twenty times faster to find a witness bug in. The browser is where the memory ceiling the tree exists for is real, so `test/browser/prove.spec.ts` proves this demo's own signed body there, beside its synthetic bodies:

```
the demo invoice, base64 PDF and an empty text body
6,730 bytes, 2 chunks, 3 proofs, Chromium at 16 threads
tree 159.9 s, wall 172.0 s, peak 6,537 MiB, largest process 5,560 MiB
```

That is one run, alone on the host. The same test inside a full `pnpm test:browser` measured 192.2 s of proving against a 6,470 MiB peak: the time moves with what else is on the machine, the memory does not. Peak is the largest single circuit's own wasm heap, which is the property the tree exists for.

Run it with `pnpm build && pnpm test:browser`, with `PLAYWRIGHT_BROWSERS_PATH` set if your browsers are not in the default cache.

## Layout

```
test/e2e/
  README.md          this file
  run.e2e.test.ts    the one command's entry point
  chain.ts           the eight steps, in order, over one message
  report.ts          PASS / GAP / SKIP, the pins, and the transcript
  invoice.ts         the invoice the demo pays, and the lines that print it
  pdf.ts             the smallest PDF that prints an invoice
  message.ts         the two signed message shapes, and a supplied one
  bridge.ts          the payout rail: the live sink, or the stand-in
  payout.ts          proving payoutAttest over a caught delivery
  join.ts            invoice_destination::finalize, mirrored
```
