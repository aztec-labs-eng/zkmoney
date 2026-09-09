---
title: Email invoice payments
description: Scan the accounts-payable inbox, prove each invoice against its sender's DKIM signature, and pay it privately on chain
status: Draft
---

# Email invoice payments

Point the service at a business mailbox. It finds invoices, proves each one against the sender's own DKIM signature, and shows a digest: five invoices, this much, these payees. Five stages, in this order: **scan the inbox, prove the payment is correct, create the escrow, pay into it, send the link back.**

The payee then takes it as a wallet balance or as euro in their bank account, and they choose which by replying.

The link goes back the way the invoice came — the payer replies in the invoice thread. This service emails nobody, and the payee is never asked to sign up to anything before they can see what is waiting for them.

The proof is what makes the button trustworthy. Without it the amount on screen is whatever the parser decided, and a compromised client can pay anyone anything. With it, an escrow cannot form unless the sender genuinely signed those bytes.

## What the evidence says

Three real invoices from the target mailbox drove most of the design, and two of the findings were not guessable.

**Every one arrived with a broken body hash.** `dkim=neutral (body hash did not verify)`, because Trustifi, the inbound security gateway, appends 310 bytes to the HTML part. The injected bytes are byte-identical across all three messages. The header signature still verifies; only `bh=` fails. So the body is recoverable and the sender binding was never lost.

**The only real payable had nothing useful in its headers.** Subject: "You have a new invoice". No amount, no reference. Both live in the HTML body, among nine currency figures, and the payable total is distinguished only by a table cell adjacent to one reading "Total due". Two of the three messages carried the invoice reference in the subject; the one that mattered did not.

**None carried structured markup.** No schema.org JSON-LD, no microdata, table-based HTML throughout. PDF attachments are dompdf output with FlateDecode content streams, so the attachment path is closed.

## Gateway repair

A repair is a **search**, and the signed `bh=` is the referee: any candidate reconstruction that hashes to it *is* the original, since producing a different one is a SHA-256 collision. Candidates can therefore be speculative without weakening anything, and the check is free of trust.

Repair happens outside the circuit, on the witness. The circuit verifies the hash and never learns a gateway existed.

The registry tries the delivered body unchanged first, so undamaged mail costs nothing, then known gateway transforms. Trustifi is a fixed 310-byte suffix strip. Proofpoint's URL rewriting is probably reversible because URL Defense embeds the original; Mimecast tokenises, so probably not. Attachment stripping is not recoverable.

Canonicalisation is where this silently fails. Observed signatures use `c=relaxed/simple`, and simple body canonicalisation is byte-exact on CRLF, so a repair must reproduce the transmitted form exactly, base64 line wrapping included.

## Proof tiers

**T1 - sender.** Headers only: the `From:` domain, with `d=` organizationally aligned to it. Cheap, no body hashing, and it survives a gateway even unrepaired. It also carries the invoice reference for senders that put it in the subject.

**T2 - amount.** Adds a partial-SHA body check and an anchored extraction. This is the tier that reaches a real payable, so it is built first, and the cost is that the anchoring semantics are ours.

**T3 - structured field.** The same circuit against a named field rather than a labelled string. Falls out of T2 for free wherever a sender emits markup, which so far is nowhere.

Anchoring must be on labelled text, never on table structure: proving that a figure sits in the cell after one containing "Total due" proves a fact about a supplier's HTML template, which survives until they reskin it. The label match needs the same key-integrity constraint the JWT circuit already applies to claim names.

A proof binds the extraction to the signed bytes. It does not make the extraction semantically right - a circuit that reads the subtotal proves the subtotal perfectly. So the extracted amount is surfaced for confirmation before payment, which is also what catches an honest parser bug.

### Why the PDF stays out

Server-side proving removes the capacity limit, not the structural one - though the capacity is worse than the early estimate. The built circuit measures **719 gates per body byte** (8,976,643 at an 8 KiB bound, 6,031,479 at 4 KiB), against a reproduced zkJWT baseline of 243,126.

**And the attachment is most of that, even though nothing parses it.** `bh=` covers the entire MIME body, all parts, and an `l=` tag is rejected - so a PDF must be hashed whether or not it is read. That part is unavoidable, and at a measured 67.7 gates/byte for SHA-256 it is the cheap part. The expensive part is an accident of the circuit having no MIME parser: `main.nr` hands `verify_body`'s whole output to `classify`, which sweeps the currency-figure regex over `0..BODY_MAX_LEN`. On a message with an attachment that means ~651 gates a byte spent proving that base64 contains no invoice total. On an 85 KiB body with a 60 KiB attachment that is ~40M gates, roughly 60% of the whole proof, for a region that cannot hold the answer.

The fix is not partial SHA - `partial_hash` only skips a PREFIX, and the attachment is a suffix. It is to restrict the SWEEP to a witnessed text-part range while the hash still covers everything, with the range boundaries proven to be genuine MIME delimiters. The body hash stays whole; the classifier stops reading the attachment. The blocker is that PDF content streams are FlateDecode-compressed, and verifying DEFLATE in-circuit means proving a decompressor's execution: Huffman table decoding with variable-length codes, plus LZ77 back-references into a sliding window. That is a zkVM-shaped problem rather than a circuit-shaped one, and nothing production-grade exists.

It rarely matters, because the amount is in the body in every sample seen so far and the PDF is a duplicate for the human reader. A sender who puts the total *only* in the PDF falls back to T1 plus human confirmation, flagged unproven and never auto-payable.

## Architecture

**`mail-core`** holds the parts both services need: DKIM verification with DMARC alignment, the repair registry, MIME parsing, invoice extraction. Pure TypeScript, no chain dependencies.

**The scanner** holds the OAuth grant, pulls messages through the Gmail API, repairs, verifies, extracts, and serves the digest. Server-side because the customer is a business and the invoice contents are not the thing being kept private.

**The prover** takes a repaired message and returns a proof. It is trusted for availability and never for correctness: it cannot forge a proof without the sender's DKIM private key, so a malicious prover can refuse to prove or prove something true, and that is the whole range.

**The wallet** shows the digest and pays, because it already holds the keys.

The browser extension is deferred. It was the answer when nothing could be sent to a server; once the scanner exists it earns its keep only for an in-thread "pay this invoice" button on a message the user is reading.

## Commitment

```
payee      = H("eip/payee", domain)
invoice    = H("eip/invoice", ref, amount, currency)
commitment = H("eip/commit", payee, invoice, salt)
```

`domain` is the `From:` domain, usable only once `d=` is checked to be organizationally aligned with it. DKIM signs `d=`, which for invoice mail is usually the sending platform - `amazonses.com` in two of the three samples. Binding `d=` would let any customer of a platform claim any other customer's invoice, so alignment is not a refinement, it is what makes the scheme sound.

Binding is to the domain rather than the mailbox, because whoever sent an invoice may have left before it is paid. Freemail domains bind the full address instead, from an explicit list rather than a heuristic.

**No amount is committed unless it is proven.** Either the proven figure goes in, or the commitment carries only the invoice hash and no amount at all. The chain never states a number the payer merely asserted.

## Settlement

Swap-on-withdraw exists but is exact-input, which fixes the currency and not the amount, and an invoice settled at 747 against a 760.80 bill is an unpaid invoice with a balance. Settlement is therefore an **exact-output swap as its own SIPA intent**: the SIPA is funded with the payer's token, the sweep buys exactly the invoiced amount for the payee, and the unspent input refunds to the sender. Ours to write, with oxide untouched.

The blessing gate is the thing to design around. `SIPABase._route` ends in `depositPool.relayedDeposit`, gated by `Resolver.isSIPA`, whose blessed set is two immutable addresses fixed in the resolver's constructor - so an intent inheriting `SIPABase` needs an oxide source change and a governance call. `OxidePortal.deposit` is permissionless, so a clone of ours doing its own L2 leg avoids the gate entirely, at the cost of supplying our own sweeper. Three separate fee deductions also sit between swap output and L2 credit, which is why "exact" is unreachable through the base regardless.

## Claim

**The gate is the payee's own DKIM key, not an identity provider's.** An id_token gate makes Google the thing that can move the money: it signs a token for any address it hosts, so a compromise or a subpoena at the issuer drains every escrow at once. A DKIM gate puts the key in the hands of the only party who should have it - the domain that sent the invoice, which is the same key the payment was proven against in the first place. One key material for both halves of the flow.

The payee replies, and the challenge rides in a signed header:

```
challenge = base64url(H("eip/challenge", intent_id, claimer_address))
```

The claimer's address is in the preimage because only the payee knows where the money should land, which is why the payer's reply carries the link and not the challenge. The claim page mints the challenge once an address exists and hands back the one line to reply with; the address is hashed and never stored, so a claimer can mint as many as they like and only the one they actually reply with can be spent. Without that binding the reply is a bearer credential and the prover picks the recipient, which puts the backend back in the trusted set.

`Subject` must appear in the signature's `h=` or the challenge is a header a relay rewrites. It is signed in every sample seen, including GitHub's minimal list, which `To:` is not.

The escrow locks to `commitment.payee` - the payee-domain field the commitment already carries. One hash for what the payer paid and what the payee unlocks, so the two cannot drift apart, and the mailbox is free to change: whoever sent the invoice may have left before it is paid, and the key belongs to the domain either way.

The paylink escrow is reused with its three identity slots reinterpreted: the registry is the DKIM key archive, the vkey is the claim circuit, the locked hash is that payee field. No note-struct change, which matters because changing it moves both paylink contracts and their class ids.

**Freemail payees do not get this gate**, because for a `gmail.com` supplier the DKIM key is Google's again and the whole argument collapses. Those fall back to the id_token path, flagged as such.

### The reply flow, end to end

1. The payer pays. The escrow funds and a claim link is minted.
2. The payer replies in the invoice thread with that link. Gmail threads it from `threadId`; delivery is to the verified From address and over the payer's own mailbox.
3. The payee opens the link, sees the amount, the reference and the deadline with no wallet and no passkey, and pastes the address the money should land in.
4. The page gives them a subject line. They reply with it. Their mail server signs it.
5. The payer's scanner sees that reply, verifies it, and the proof releases to the address in the challenge.

Sending the reply from the payer's mailbox needs `gmail.send` alongside `gmail.readonly`, which is a consent change. Until that scope is granted the draft is returned to the payer to send by hand, which is also the better first version: the payer sees exactly what goes out.

## Paying a bank account instead

**The supplier does nothing.** Their bank account is already printed on the invoice they sent - that is what the "please pay to" block on every invoice is - and the invoice is already DKIM-signed by their domain. So the account is read from the message this service already holds, covered by the same signature that proves the total, and there is no reply, no link and no signup on the payee's side at all.

Only the IBAN has to be printed. It decides where money lands, it sits under a standard label, and its check digits make a misread self-detecting; the label may appear anywhere on a line, because flattening an invoice's HTML table puts it mid-sentence. The holder name and registered address are what a provider *files* an account under rather than what routes it, so they come from the payer's own supplier record when an invoice omits them - and the name is verified against the bank regardless, which turns a wrong one into a refusal rather than a misdirected payment.

Nothing else can supply the account: there is deliberately no endpoint that takes an IBAN, because an account number this service can be told is one it can be tricked into. An account named in a *reply* is surfaced as a proposed change and never acted on, which is the same rule seen from the other side.

### The account that changed

A correctly signed invoice from a compromised supplier mailbox is what invoice fraud actually looks like, and the only anomalous thing about it is the account number. So an invoice naming an account this payee was not last paid on refuses until the payer acknowledges the change, beside the existing first-time-payee confirmation. It is the highest-value control on this path and it falls out of having a payee history at all.

The rail is [Bridge](https://apidocs.bridge.xyz). The supplier never signs up to it: **we** are the Bridge customer, their IBAN is an *external account* filed under us, and the payout is a *transfer* to it. That is the third-party payout shape, and it is what lets a supplier be paid without hearing about any of this.

### Proving that paying `0xa` pays IBAN `X`

An escrow that settles the exact invoiced total to the wrong address has paid the wrong supplier, so the last hop needs proving too. Two signatures close it, and both are RSA over bytes - the primitive the invoice proof already verifies:

1. **The invoice**, DKIM-signed by the supplier's domain, says "pay IBAN X". The invoice circuit exposes `iban_hash` beside the amount it already proves.
2. **The webhook**, signed by Bridge over `"{timestamp}.{body}"`, says "transfer T has deposit address `0xa` and carries reference R". R is chosen by us at create time as `H("eip/payout", intent_id, iban_hash)` and passed as `client_reference_id`, so Bridge stores our own binding and signs it back.

A circuit recomputes R from the intent and the IBAN, finds it in the signed body next to `0xa`, and exposes both. The escrow requires the invoice proof's `iban_hash` to equal the payout proof's, and pins its recipient to `0xa`. In tier terms that is a third role - `ROLE_PAYOUT` - alongside `ROLE_INVOICE` and `ROLE_IDENTITY`, admitting Bridge's signing key by `bridge_key_hash` so a rotated key is a separate admission.

**What this proves and what it does not.** It proves the *instruction*: a transfer exists, addressed to that IBAN, and this is the address that funds it. It does not prove *settlement* - that Bridge then does what it signed. No circuit can, because the euro leg happens in a banking system with no witness on chain. The residual trust is Bridge honouring its own signed statement, and the recourse is that the statement is signed: it is evidence, not a log line.

### Which providers can be used this way

The scheme needs the provider to sign webhooks with a **public key**, not an HMAC shared secret. An HMAC attestation proves nothing to anyone but us, because we hold the same key and could mint it ourselves.

| provider | webhook signature | attestable |
| --- | --- | --- |
| [Bridge](https://apidocs.bridge.xyz/get-started/introduction/quick-start/setting-up-webhooks) | RSA-SHA256 over `"{t}.{body}"` | yes |
| [Circle](https://developers.circle.com/api-reference/verify-webhook-signatures) | ECDSA-SHA256, key fetched by `X-Circle-Key-Id` | yes |
| [Modern Treasury](https://docs.moderntreasury.com/docs/verifying-webhooks) | HMAC-SHA256, shared secret | no |
| [Rapyd](https://docs.rapyd.net/en/webhook-authentication.html) | HMAC-SHA256, shared secret | no |

So this is not Bridge-specific, but it is not provider-agnostic either: Circle is the one drop-in second source, and the HMAC providers can carry a payout while proving nothing about it. Worth knowing before the rail is treated as a commodity.

### Two independent checks, then a verified address

The signature says the payee's domain asked for this account. It does not say the account exists or that the name on it is theirs, and a domain can be wrong about its own remittance details. So Bridge's holder verification has to agree: `match` proceeds, `close_match` is a human decision behind a flag that is off by default, `no_match` / `pending` / `error` stop. One check is the payee's word, the other is the banking system's, and they fail independently.

`POST /transfers` answers with the address to send stablecoin to. That address is where the money actually goes, so it is **re-read from Bridge by transfer id** before anything moves, and the re-read has to agree about the amount, the currency, and which external account is being paid. A create response is one network hop; a confirmed read is two hops that agree. Both writes carry an `Idempotency-Key` derived from the payout's own inputs, so a retry after a timeout joins the first attempt instead of paying twice - the one failure here that cannot be undone.

### What this rules out for now

**FX.** SEPA settles euro. A USD-invoiced total paid over SEPA would settle a figure nobody committed to, which defeats the exact-output design end to end, so a non-EUR invoice is refused rather than converted. Committing a rate at quote time and proving it at settlement is the way in, and it is not free.

**Individuals.** Bridge's individual account shape needs a first and last name, and splitting a free-text holder name into two is a guess this has no business making. The DKIM gate already excludes freemail, so every payee reaching this path is a business signing its own invoices, and the business shape is the only one built.

**Webhooks.** Transfer state arrives on `X-Webhook-Signature: t=…,v0=…`, RSA-SHA256 over `"{timestamp}.{body}"`, rejected beyond ten minutes. The endpoint mounts ahead of the JSON body parser and holds the **raw** bytes: re-serialising a parsed body changes what was signed and turns every delivery into a forgery. Bridge retries on a non-2xx, so a duplicate delivery, an event category this service does not act on, and a transfer it does not recognise all answer 200 with a reason; only a bad signature is a 4xx, and a signed event that fails to attest its own payout is recorded rather than dropped, because that is a real disagreement about where money goes.

## Where the built circuit stands against this

The invoice circuit compiles under the repo toolchain and its ten committed vectors agree with `mailcore/dkim.ts`. Four things are still open between it and the design above, and the first is the one that gates the payout path.

**`iban_hash` is not a public input yet.** `InvoiceClaim` returns six fields - payee domain, amount, currency, reference, nullifier, signer key - which with `now` is the seven the escrow's `invoice_public_inputs` reads positionally, and seven is what `PROOF_SIZE = 458` was measured for. Proving "paying `0xa` pays IBAN X" needs an eighth, so it moves `InvoiceProof`, `invoice_public_inputs`, and `PROOF_SIZE` together, and the new size has to be measured rather than guessed. That is a coordinated circuit-plus-contract change, not a field addition.

**`ROLE_IDENTITY` still admits zkJWT.** It should admit the DKIM reply circuit - see [paylink-proof-tiers.md](./paylink-proof-tiers.md) - and a third role, `ROLE_PAYOUT`, admits the provider's webhook key by `bridge_key_hash`.

**The note's ABI changed without a TypeScript mirror.** `PaylinkEmail.deposit` now takes `proof_registry` and a `tier` where it took `vkey_hash`, and nothing in sdk, front-core or web-wallet moved with it. `tsc` cannot see the drift because deposit and claim go through the untyped `Contract.at` facade, so the packages build clean while an email deposit would construct a corrupt escrow. `PaylinkProofTierRegistry` is also not deployed or plumbed anywhere, which is why this cannot be fixed mechanically. The scanner's own `escrow.ts` is already on the new argument order.

**A soundness hole in the circuit's tag scan was found and fixed during review**: a tag at offset 0 of the DKIM-Signature value was invisible, so a leading `d=` bound a domain no conforming verifier would read, and a leading `l=` or expired `x=` passed. The same review found the matching gap in this repo's reference verifier - RFC 6376 3.2 folding whitespace around a tag's `=` - which is fixed here with tests that fail without it.

## Open

**The 85 KiB median body** is asserted in the circuit README with no source behind it, and every cost projection rests on it. The committed vectors are 2.4 KiB synthetic messages, so the circuit has never been measured against a real invoice with an attachment. Worth measuring on the real corpus before any of the gate arithmetic is quoted.

**Google's restricted-scope verification** for `gmail.readonly` applies regardless of the privacy posture. Deploying inside a Workspace domain, where the admin grants it, avoids the review entirely and fits the audience.

**Long-lived refresh tokens** per customer are a credential blast radius worth deciding deliberately.

**Selector rotation** puts an age cliff on verifiable invoices: once a selector leaves DNS the mail is unprovable forever. The key registry is therefore also an archive, and "selector gone" must never be reported as "hash mismatch".

**Payee onboarding** still runs into nameless entry being ruled out, which is heavy first contact for a supplier being paid by a customer.
