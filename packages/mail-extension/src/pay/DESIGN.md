# Payment seam

This directory turns a DKIM-verified invoice into a payment intent: the commitment to escrow against, the link the payer pastes into the reply, and the reply itself. Creating the escrow on chain is a stub. This is the handoff note for whoever makes it real.

Nothing here parses a message or verifies a signature. It composes two lanes that do: `ExtractedInvoice` from `src/invoice`, and the verifier's verdict, narrowed to `SenderVerification` in `types.ts` and structurally satisfied by `VerifyResult` from `test/lib/dkim.ts`. `buildPaymentIntent` refuses anything that is not `verifiedSender`, and takes the payee identifier from `bindingScope` rather than deciding freemail for itself, so the freemail list stays in `test/lib/alignment.ts` and exists once. That narrowed type becomes an import as soon as a production verifier lands in `src/`.

The amount crosses a representation boundary here. The extractor keeps it as a decimal string so it never passes through a float; the commitment binds an integer. `money.ts` converts by string arithmetic and rejects an amount finer than the currency's minor units rather than rounding one the payer did not agree to.

## What the paylink escrow actually is

Read from `packages/contracts/contracts/paylink/paylink_email/src/main.nr`, `contracts/libs/paylink_note/src/lib.nr`, and `packages/sdk/src/services/PaylinkService.ts`.

An escrow is one initializerless contract instance per payment. Its address derives from key material at salt 0 with a zero initialization hash, so `secret` plus `taggingPublicKey` from the share link reconstruct it with no directory and no server. `deposit` is a plain private call, not a constructor.

The note is `PaylinkNote { hash, sender_hash, data, oidc_key_registry, vkey_hash, token_address }`. `hash` is the commitment, and it is the field our `buildInvoiceCommitment` output goes into unchanged. `data` packs a u128 amount and two u64 timestamps into one field. `sender_hash = Poseidon2([sender], 1)` is what a refund is checked against, so refund rights bind to the funding account and not to whoever holds the link.

`vkey_hash` is per escrow and binds exactly one circuit, set at deposit time so a claimer cannot substitute a different circuit or a different registry. It is not the whole binding though: `claim` also hardcodes the public-input tuple `[recipient, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss]` at the `verify_proof_with_type` call site, and enqueues `OidcKeyRegistry::assert_valid`. A DKIM proof has different public inputs and a different registry, so a new vkey hash alone reaches nothing.

The nullifier is `Poseidon2([this_address, storage_slot], 2)` with storage slot 1, siloed by the kernel. It is per escrow, not per proof, and claim, grace refund and post-claim refund all consume the same one, so an escrow is spent exactly once by exactly one of those paths. `PaylinkService.isPaylinkClaimed` recomputes it off chain, which is why the note must stay the first storage field.

`get_note_and_unpack_data(context, pre_email_hash, slot)` asserts `note.hash == commitment_hash`, where the value passed in is a public input of the verified proof. That single assert is the whole binding between a proof and an escrow, and it is exactly where an invoice commitment slots in.

`claim_to_l1` is the precedent that matters most here. It carries no `#[authorize_once]`: possession of a valid proof is the authorization, and the proof's `caller` public input is the payout destination, so a proof cannot be replayed to another address. A relayer-submitted invoice claim needs that shape, because the payee has no L2 account at the moment they send the claiming email.

## What a real integration needs

**A new paylink flavor.** The proposal says the escrow is reused unchanged. That holds for the note, the nullifier, the claim window and both refunds. It does not hold for `claim`, per the tuple and registry hardcoding above. Expect a `paylink_invoice` contract, an entry in `DEFAULT_CONTRACTS`, an `InvoicePaylinkProcessor extends BasePaylinkProcessor`, a case in `PaylinkProcessorFactory.create`, and a claim service beside the existing two.

**A DKIM key registry** standing where `OidcKeyRegistry` stands, keyed by `(domain, selector)`. The proposal's rotation cliff is a design constraint on it, not a footnote: once a selector leaves DNS the registry is the only remaining witness, so it is an archive, and it must let a verifier tell "selector is gone" from "the hash did not match".

**The circuit and its vkey hash**, published in config the way the zkJWT vkey hash is, since the deposit binds it per escrow.

**A second nullifier.** The proposal's `H(dkim_signature)` is an addition, not a replacement. The escrow's own nullifier already prevents a second claim of the same escrow; what it does not prevent is one signed email being used against several escrows. The new `claim` has to push that value itself.

**The escrow call.** `PaylinkService.createPaylinkContract(args, paylinkType)`, with `hash` = the commitment from `commitment.ts`, `vkey_hash` = the DKIM circuit's verifying-key hash, `registry_address` = the DKIM key registry, plus `token`, `amount`, `from_claimable`, `until_claimable` and the wallet's `masterSecret`. It returns `PaylinkParams`, which is what `escrow.ts` mirrors as `EscrowHandle`. `createSponsoredPaylink` is the gasless rail an extension actually wants, but it derives the commitment itself from an email address, so it needs a variant taking a commitment directly.

**A real link.** `buildClaimLink` here carries the commitment and a link id, and that reaches nothing: the escrow is located by `secret`, `initHash`, `txHash` and `taggingPublicKey`. The real link is `PaylinkService.generatePaymentLink(params)` output plus the commitment opening, because the payee has to supply `salt` and the invoice preimages as private inputs and cannot know the salt otherwise. Consequence worth stating plainly: the salt hides the invoice from observers outside the thread, and from nobody on it.

**The amount gap.** The note binds an amount in token units; the commitment binds the invoiced amount in the invoice's own currency. Nothing on chain relates the two. Until the exact-output swap intent exists, an escrow can be funded below the invoiced amount and the claim still succeeds.

**A wallet session in the extension**, which no part of this package has today.

## Hashing

Poseidon2 over BN254 via `@zkpassport/poseidon2`, the same library `PaylinkService` uses. The choice is load-bearing: noir stdlib's `Poseidon2::hash` differs from aztec's `poseidon2HashWithSeparator`, and this library matches the former, which is what the contracts and circuits use.

Strings pack little-endian into 31-byte fields against a fixed per-role bound, so the circuit that opens the hash has a fixed shape. Bounds are `PAYEE_MAX_LEN` 64, `INVOICE_REF_MAX_LEN` 64, `CURRENCY_MAX_LEN` 8; the circuit must use the same numbers. Domain-separation tags are ASCII under 31 bytes so each is a single in-circuit constant.

`fields.ts` duplicates `packLeBytesIntoFields` and the Poseidon2 string packing from `packages/sdk/src/email/utils.ts`, because this package cannot depend on the SDK yet. That is the highest-risk thing in this directory: a drift between the two copies produces a commitment no proof can open and an escrow nobody can claim. Delete `fields.ts` and import the SDK helpers as soon as the dependency is possible.

## Against the proposal

The payee binding matches the corrected doc: `buildPayeeHash` takes the `From:` header domain, and `buildPaymentIntent` rejects any sender the verifier did not attribute to that domain. Alignment is decided upstream by `checkAlignment`; nothing in this directory can verify it.

One discrepancy remains. The commitment block still reads `invoice = H("eip/invoice", ref, amount, token)` while the prose two paragraphs down says the amount binds in the invoice's own currency, which is the version that makes exact-output settlement coherent. This implements `currency`. The doc's code block should say so too.

The freemail rule is enforced by composition rather than restated: `checkAlignment` already returns `bindingScope`, and `buildPaymentIntent` binds the full address whenever it says `address`. A second copy of that list in this directory would be a place for the two to drift, and the drift would be silent.

## Getting Bridge's signed webhook into the browser

`bridgeWebhook.ts` is the payout half, and it is the one part of this directory that talks to something real today. The payout circuit (`packages/contracts/circuits/payoutAttest`) proves over exactly the bytes Bridge signs, `"{timestamp}.{body}"`: a transfer exists whose `client_reference_id` is our commitment to this intent and this account, and this is the deposit address that funds it. Those bytes arrive as an HTTP POST to a URL Bridge was registered with, and an extension has no URL, so `packages/backend/due-sink` catches the delivery and serves it back by transfer id. `pollBridgeWebhook` reads it, `verifyBridgeWebhook` checks the RSA signature through WebCrypto against a key that ships with the extension, and `readBridgeFields` applies the circuit's own scan.

The signature is the trap. Bridge hashes the preimage and signs the 32-byte digest as if it were the message, so SHA-256 runs twice: the inner digest is computed here and WebCrypto's `RSASSA-PKCS1-v1_5` with `SHA-256` runs the outer. A verifier that hashes once refuses every real delivery, and `bridgeWebhook.test.ts` verifies the three deliveries captured from the Bridge sandbox to keep that from regressing.

The sink is not trusted. It stores blobs verbatim and hands them over; each one is refused unless Bridge's key signs it, and a forged blob sitting beside a real delivery is walked past rather than thrown on.

Two things about the rule are worth knowing before editing it. Each of `"client_reference_id":` and `"to_address":` must occur exactly once in the signed bytes, because with two of them a prover would pick the friendlier one; the circuit has no JSON parser and neither does this. And the reference must be exactly `0x` and 64 lowercase hex digits naming a canonical field, because `commitment` and `commitment + p` would otherwise both open the same reference.

This is the third copy of that rule, after the circuit and `packages/backend/invoice-scanner/src/pay/payoutAttestation.ts`, which cannot be imported here because it needs `node:crypto`. Drift between copies produces a proof mismatch and no other symptom, so `bridgeWebhook.test.ts` asserts this copy against the committed public inputs of a real proof rather than against itself, and `test/payout.node.test.ts` proves one behind `PROVE=1`. Keep both passing or the copies have already diverged.

`bridge_key_hash` is the one public input this side does not compute: the circuit names the key by a Poseidon over its limbs that has no TypeScript mirror in this repo, so the page reads it off the proof.

The commitment is `payoutCommitment(intentId, destination)`, Poseidon2 over `eip/payout`, the packed intent id and the destination hash, where the destination hash is `ibanHash` for an IBAN and `ukAccountHash` for a UK account number and sort code. The constants `payDestination.test.ts` pins in invoice-scanner are pinned here too.

## Not done

No tests in this directory. No DKIM parsing or verification. No challenge builder: `challenge = base64url(H("eip/challenge", link_id, claimer_address))` binds a claimer at claim time and belongs to the claim page, which knows the address. `createInvoiceEscrow` throws.

No escrow. `createInvoiceEscrow` throws, so a verified Bridge witness has nowhere to go yet: `bridgeWebhook.ts` produces the payout proof's public inputs and stops there.
