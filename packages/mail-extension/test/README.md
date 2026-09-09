# DKIM test corpus and measurement harness

This directory does two jobs. A third lives in [`e2e/`](e2e/README.md), which drives one signed invoice all the way to a payout proof and reports what every step of that chain did.

**It lets anyone work on the extension without a Gmail account.** `fixtures/corpus/` holds signed `.eml` files generated from a locally minted RSA keypair, together with the DNS records that verify them. No network, no mailbox, no real keys.

**It measures whether the product is possible.** `measure.ts` runs over real mail a human exported from their own inbox and reports how often a DKIM signature can actually be checked, and how often a checkable signature says anything about who sent the message. The last of those decides whether the extension may ever show the words "verified sender".

Everything here is dependency-free and runs on Node's own TypeScript support. No install step.

## Quick start

```shell
node test/fixtures/generate.ts          # regenerate the corpus (keys are reused)
node test/measure.ts test/fixtures/corpus   # run the harness against the corpus
```

Pointing `measure.ts` at a directory containing `keys.json` makes it use those keys instead of DNS, so the command above is a full offline self-test.

## The fixture corpus

`fixtures/corpus/` contains one `.eml` per case, `keys.json` (private key plus the DNS TXT records that verify it) and `manifest.json` (the verified outcome of every fixture, machine-readable). `manifest.json` also carries `verifyAt`, a fixed evaluation time: verify with it and expiry verdicts never depend on the day the suite runs.

| File | What it proves |
| --- | --- |
| `aligned.eml` | Baseline. `d=acme.com` over a From at acme.com. |
| **`esp-unaligned.eml`** | **The one that matters.** Valid signature, `d=sendgrid.net`, From at acme.com. Must never be a verified sender. |
| `subdomain-aligned.eml` | `d=mail.acme.com` over From at acme.com. Organisational alignment holds. |
| `l-tag.eml` | `l=` present and the body appended to after signing. Verifies, yet the content changed. |
| `expired.eml` / `not-expired.eml` | `x=` in the past, and its companion in the future. |
| `tampered-body.eml` | Body edited after signing. Header signature still good, `bh=` no longer matches. |
| `tampered-subject.eml` | Signed header edited after signing. Signature fails. |
| `unsigned-from.eml` | Valid *and* aligned, but `h=` omits From, so nothing binds the sender. |
| `double-from.eml` | Second From prepended after signing. Broken by From oversigning. |
| `missing-selector.eml` | Selector has no TXT record. Key rotation, not a defective message. |
| `revoked-key.eml` | Selector published with an empty `p=`. |
| `multi-sig-one-aligned.eml` | An ESP signature and the domain's own. One aligned signature is enough. |
| `freemail-aligned.eml` | `d=gmail.com` over a gmail.com From. Aligned, but binding must be to the address. |
| `claim-challenge.eml` | The payee side: a challenge carried in a signed Subject. |
| `facturx-attachment.eml` | `multipart/mixed` carrying a real Factur-X Cross Industry Invoice XML. |
| `canon-{relaxed,simple}-{relaxed,simple}.eml` | The same message under all four canonicalisations. |

### Why `esp-unaligned` is the important one

A signature proves that whoever holds the key for `d=` handled the message. It does not say the message came from the address in `From:`. Mail sent through SendGrid, Mailgun, Amazon SES, Mailchimp and every other ESP routinely carries a perfectly valid signature over a `d=` the sender does not own.

If the extension treats that as a verified sender it will offer to pay invoices on the strength of a signature that any customer of the same ESP could have produced. That is a business email compromise amplifier with a padlock icon on it. The fixture exists so that any change loosening the alignment check fails a test rather than shipping.

### Regenerating

```shell
node test/fixtures/generate.ts           # reuse the committed keypair
node test/fixtures/generate.ts --fresh   # mint a new keypair and rewrite everything
```

Generation re-verifies each file it writes against what that fixture claims to demonstrate, and exits non-zero on any mismatch. A fixture that quietly stops testing its case cannot survive a regeneration.

## Exporting real `.eml` from Gmail

The corpus proves the code is correct. Only real mail can tell you what the world actually sends.

### One message at a time (use this for the measurement)

1. Open the message in Gmail on the web.
2. Click the three-dot **More** menu at the top right *of the message itself*, not the toolbar above the thread.
3. Choose **Download message**. You get a `.eml` file.

**Show original** (same menu) opens the raw source in a new tab with a **Download Original** button, which produces the same thing.

Fifty to a hundred messages picked to look like the target use case, invoices and receipts from real businesses, is enough to make the headline number meaningful.

### In bulk, via Google Takeout

1. Label the messages you want in Gmail, say `dkim-corpus`, so the export stays small.
2. Go to [takeout.google.com](https://takeout.google.com), **Deselect all**, then select **Mail**.
3. Under **All Mail data included**, choose just that label.
4. Export, download the `.zip`, and unpack it. You get a `.mbox`, not `.eml` files.
5. Split it:

```shell
node test/mbox-split.ts ~/Downloads/dkim-corpus.mbox ~/mail-corpus --limit 500
```

Use the splitter rather than cutting the file up by hand. mbox rewrites any body line starting with `From ` as `>From `, and a split that leaves that in place produces a body hash mismatch that never happened in transit, which shows up as DKIM being far more fragile than it is.

### What not to do

- **Do not forward messages to yourself to collect them.** Forwarding replaces `From:` and either strips the original signature or leaves one that cannot verify. A forwarded corpus measures nothing.
- **Do not copy and paste from Show original into an editor.** That loses CRLF line endings and can rewrap long header lines. The harness repairs line endings; it cannot undo rewrapping.
- **Do not commit real mail.** `test/.gitignore` excludes `test/real/`, but keeping the corpus outside the repo is safer.

Expect mailing list traffic to fail. Lists commonly rewrite the Subject or append a footer after the sender signed, which breaks the signature legitimately. That is a real property of real mail and belongs in the numbers.

## Running the measurement

```shell
node test/measure.ts ~/mail-corpus              # resolve keys over real DNS
node test/measure.ts ~/mail-corpus --verbose    # also list every message that fails
node test/measure.ts ~/mail-corpus --json       # machine-readable, full per-message detail
```

| Option | Meaning |
| --- | --- |
| `--keys <file>` | Use a static key map instead of DNS. Auto-detected if `keys.json` sits in the target directory. |
| `--offline` | Resolve nothing. Every selector reads as missing. |
| `--at <unix>` | Evaluate `x=` expiry at this time rather than now. |
| `--json` | Emit the whole result as JSON. |
| `--verbose` | List every message that does not yield a verified sender. |

### The four numbers

They are kept apart because they answer different questions and mixing them hides the answer.

1. **Raw pass rate.** Signatures that verify on the exported bytes as they stand. This is the number a naive implementation would get.
2. **Pass rate after sanitisation.** The same after repairing transport damage. The gap between 1 and 2 is how much of the apparent failure is the export tool rather than the mail, and the harness names which repair recovered each message.
3. **Failed only because the DNS selector is gone.** Held separate because it is not a defect in the message. The key was rotated away or revoked after the mail was sent; the body hash still matches. It is a statement about how long a claim window can be, not about whether DKIM works.
4. **Passing signatures whose `d=` is not aligned with `From`.** The headline.

Number 4 is printed first and largest because it is the one that decides the product. If a large share of real invoice mail carries only unaligned signatures, then for those senders the extension cannot say "verified sender" no matter how good the cryptography is, and the honest options are to bind to the ESP, to narrow the supported senders, or to say something weaker. The report also lists the top unaligned `d= -> From` pairs, which is usually the actionable part: it tends to be a short list of large ESPs.

Two further numbers are reported underneath, both of which also block the claim: messages that pass but carry `l=`, and messages that pass with a signature that never covered `From`.

## What this harness deliberately does not do

**Sanitisation only repairs transport damage.** The ladder is a BOM strip, an mbox separator strip, a line-ending normalisation and a trailing-blank-line trim. Nothing in it may touch a header value or body content. A repair that edited signed material would manufacture passes and turn number 2 into a lie. If a message needs its content changed to verify, it does not verify.

**The verifier here is a second implementation, on purpose.** It does not call the extension's own DKIM code. A harness that measured the implementation with the implementation would only prove the code agrees with itself. The corpus has been cross-checked against `dkimpy`, which agrees on every fixture including all four canonicalisations.

**Organisational domains are approximated.** `lib/alignment.ts` carries a short list of multi-label public suffixes and otherwise assumes the last two labels. A full Public Suffix List is not vendored: it churns, and any domain where it would change the answer is one worth looking at by hand rather than resolving silently.

**The freemail list is explicit, never a heuristic.** A signature from a freemail provider proves the provider sent the mail, not which of its users did, so a claim must bind the full address. Guessing at which domains are freemail would hand every customer of a missed provider the ability to claim as any other.

## Layout

```
test/
  README.md          this file
  measure.ts         the CLI harness
  mbox-split.ts      Takeout .mbox to one .eml per message
  lib/
    message.ts       RFC 5322 parsing, header selection, address extraction
    canonicalize.ts  simple and relaxed canonicalisation
    dkim.ts          signing and verification, and the alignment policy on top
    alignment.ts     organisational domain and freemail rules
    resolver.ts      static, DNS and offline key lookup
    sanitize.ts      the transport-damage repair ladder
  fixtures/
    generate.ts      corpus generator, self-verifying
    facturx.ts       Cross Industry Invoice XML
    corpus/          generated .eml, keys.json, manifest.json
```
