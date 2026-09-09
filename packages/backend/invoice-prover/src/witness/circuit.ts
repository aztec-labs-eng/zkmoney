/**
 * The circuit's globals, mirrored.
 *
 * Every constant here is pinned to a `pub global` in
 * `packages/contracts/circuits/zkEmail/src/`. A circuit array width is a compile-time constant, so
 * the witness builder and the circuit agree on these or the proof simply fails to satisfy —
 * `test/circuitConstants.test.ts` reads the Noir sources and fails when one of them moves.
 */

/** `main.nr` — largest canonicalised body the signature covers, which is what the witness carries. */
export const SIGNED_MAX_LEN = 8192

/**
 * `main.nr` — largest decoded text the classifier scans.
 *
 * Not a witness width: `part` cuts the scan window out of the signed body and `decode` reads it,
 * both inside the circuit, so nothing here builds it. It is the bound a body fails on when its text
 * part decodes to more than the classifier can hold.
 */
export const BODY_MAX_LEN = 8192

/** `main.nr` — largest canonicalised signed header block. */
export const HEADER_MAX_LEN = 1024

/** `main.nr` — ceiling on currency figures in one body. Halved with the optimisation cuts: the
 *  quadratic feature loops scale with it, and a real invoice carried nine. */
export const MAX_CANDIDATES = 32

/** `main.nr` — smallest score gap to the best different amount, in classifier hundredths. */
export const MIN_MARGIN = 100

/**
 * `main.nr` — longest IBAN `iban_hash` covers, and therefore the packed field count under it.
 * Pinned to `IBAN_MAX_LEN` in `pay/payoutAttestation.ts`: the two hash the same bytes into the same
 * slots or the escrow's payout binding compares two different numbers and calls it a circuit bug.
 */
export const IBAN_MAX_LEN = 34

/** `dkim.nr` — longest domain the circuit binds. */
export const DOMAIN_MAX_LEN = 64

/** `zkemail::KEY_LIMBS_2048` — a 2048-bit value as 18 limbs of 120 bits. */
export const KEY_LIMBS_2048 = 18

/** `classify.nr` — score weights in hundredths: repeats, label, isMax, pairSum, allSum, emph. */
export const WEIGHTS = [160, 140, 120, 200, 60, 50] as const

/**
 * `main.nr` — the public inputs, in the declaration order the verifier reads them positionally.
 * `now` leads the proof's list as the only supplied one; these are InvoiceClaim's own fields.
 * New fields append, so an index a consumer already reads never moves.
 */
export const PUBLIC_INPUT_NAMES = [
  "payeeDomainHash",
  "amount",
  "currency",
  "reference",
  "nullifier",
  "signerKeyHash",
  "ibanHash",
] as const

export type PublicInputName = (typeof PUBLIC_INPUT_NAMES)[number]

/**
 * `main.nr` — the parameters of `main`, in declaration order, which is the order the compiled
 * artifact's ABI lists them and the key set `inputMap` must fill.
 *
 * `iban_hash` is a witness the prover supplies: the circuit publishes it but does not yet derive it
 * from the signed bytes, so the escrow's payout binding is only as good as this service until the
 * body lane extracts it. Nothing about the ABI says so, which is why it is said here.
 */
export const ABI_PARAMETER_NAMES = [
  "now",
  "dkim_witness",
  "body_witness",
  "classify_witness",
  "iban_hash",
] as const
