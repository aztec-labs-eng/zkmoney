---
title: Reading a page's text, and what it costs
---

# `pdf_text`

`packages/mail-extension/src/invoice/pdfText.ts` is the arbiter: this crate agrees with its BEHAVIOUR, pinned by the cases in `src/tests.nr`, and does not mirror its structure. `src/lib.nr` states the obligations and the cost model; `src/tokens.nr` is the tokeniser's transition table; `src/scan.nr` reads a page with a pen and `src/figures.nr` without one.

This file is for the questions that were measured and closed, so the next lane does not spend a day re-deriving them. Every number here was taken with `bb gates` at nargo 1.0.0-beta.25 and bb 5.2.0-nightly.20260807, at 128, 256 and 384 content bytes, linear at all three.

## Closed: naming the tokens instead of walking the bytes

The shape: the prover states where each token starts and how long it is, the circuit proves the tokens cover the window exactly once — contiguous, in order, ending at the length — and each token decodes from the bytes at its position. Coverage replaces the per-byte automaton with a counting argument.

It is about **ten gates a byte worse than the automaton**, measured:

| | gates a byte |
| --- | --- |
| the coverage argument alone | 23.3 |
| the per-byte transition it would replace | 13.8 |

A token can be one byte — `[`, `]`, a delimiter — so the coverage argument is sized to the window and not to some smaller count of tokens, and that bound is not free to choose: a smaller one refuses legal streams. And coverage buys back only the transition. Every side effect the automaton applies, the span proof still applies, because a witnessed position has to be checked against the same table before anything may be done under it; what is witnessed is the state, not the work. The soundness is identical — coverage forces the same parse the transition does — so there is nothing bought with the difference, and the witness grows by three fields a byte.

## Closed: two tiers of scan

The shape: `figures.nr` is the cheap pass and `scan.nr` the expensive one, and a page takes the cheap tier only where the bytes prove it loses nothing.

The certificate that was built and measured. This reading writes a word gap wherever the pen MIGHT have written one, so its text is the pen's with extra separators in it; the only figure it can lose is one an inserted separator split, and a separator splits a figure exactly when it falls between two bytes a figure can be made of. So count those gaps — `risky_gaps` — and admit the cheap tier only at zero. The count is computed by the leaf's own scan from its own bytes and published in its claim, so it is not a witness a prover may choose.

**It does not hold, and it is not in this branch.** Over the 263-document corpus:

| | documents |
| --- | --- |
| total | 263 |
| admitted by the certificate | 21 |
| **admitted AND reading differently from the pen** | **2** |
| refused although they read identically to the pen | 163 |

Two admitted documents reach a candidate set the pen does not, so the certificate is unsound in the one direction that matters: the cheap tier would publish a total the full scan would not. Summing a `TJ` array's kerns the way the pen does, rather than testing each against the threshold on its own, was the suspected cause and was tried: it changes **nothing** — the same 21 admitted, the same 2 disagreements, the same 163 refused. So the divergence has another source, and the certificate cannot be repaired by that route.

It is also very conservative. A table column placed by its own `Td` writes a gap between two digits which the pen also writes, and the certificate cannot tell that from a gap inside a figure; separating them needs the displacement against the em, which is the pen. That is what refuses 163 documents that read identically.

The certificate cost 22.2 gates an owned byte, which at the shipped window is 27,479 gates of a leaf's budget.

A tier split is worth revisiting only when both sides improve: a certificate that admits no disagreement, and one that does not refuse most of the corpus. Until then the cheap scan reads every page and the pages it cannot read are the ones `figures.nr` names.

## Closed: walking the pen over events rather than bytes

See `lib.nr`'s `CONTENT_MAX_LEN`. Built, measured, and worth about one per cent at the only bound that refuses no legal stream.
