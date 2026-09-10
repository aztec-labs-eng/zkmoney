/**
 * Pack a trace into the shape `inflate::verify` takes.
 *
 * The bounds must match the circuit's globals. Padding is not cosmetic: the circuit reads every
 * slot whether or not it checks it, so a padded symbol still has to be one the tables have.
 */

import type { StreamSpan } from "./claim"
import { outputLength } from "./expand"
import type { InflateTrace } from "./trace"

export interface InflateBounds {
  /** `C_MAX`: compressed bytes. */
  compressed: number
  /** `P_MAX`: plaintext bytes. */
  plaintext: number
  /** `MAX_TOKENS`: literals and back-references. One more than the stream needs. */
  tokens: number
  /** `MAX_BLOCKS`. */
  blocks: number
  /** `MAX_CL_TOKENS`: code-length tokens one header can spend. */
  codeLengthTokens: number
}

/**
 * What `packages/contracts/circuits/inflate/bin/src/main.nr` is compiled at: its four globals, and
 * `header::MAX_CL_TOKENS` from the library. `test/circuitArchive.test.ts` holds each to the compiled
 * artifact's ABI.
 */
export const CIRCUIT_BOUNDS: InflateBounds = {
  compressed: 4096,
  plaintext: 24576,
  tokens: 4096,
  blocks: 2,
  codeLengthTokens: 316,
}

export interface InflateInputs {
  c: number[]
  start_bit: number
  end_byte: number
  p: number[]
  p_len: number
  n_blocks: number
  blocks: {
    eob_bit: number
    token_count: number
    cl_token_count: number
    cl_sym: number[]
  }[]
  n_tokens: number
  tok_sym: number[]
  tok_dist_sym: number[]
  tok_block: number[]
}

export class TooLargeError extends Error {}

function fit(values: readonly number[], size: number, what: string): number[] {
  if (values.length > size) throw new TooLargeError(`${what}: ${values.length} exceeds ${size}`)
  return [...values, ...new Array<number>(size - values.length).fill(0)]
}

export function inflateInputs(trace: InflateTrace, bounds = CIRCUIT_BOUNDS): InflateInputs {
  const plaintext = outputLength(trace.tokens)
  if (trace.tokens.length >= bounds.tokens) {
    throw new TooLargeError(`tokens: ${trace.tokens.length} leaves no padding slot`)
  }

  return {
    c: fit(Array.from(trace.compressed), bounds.compressed, "compressed"),
    start_bit: trace.startBit,
    end_byte: trace.endByte,
    p: fit(Array.from(trace.output), bounds.plaintext, "plaintext"),
    p_len: plaintext,
    n_blocks: trace.blocks.length,
    blocks: fit(new Array(trace.blocks.length).fill(0), bounds.blocks, "blocks").map((_, index) => {
      const block = trace.blocks[index]
      if (!block)
        return {
          eob_bit: 0,
          token_count: 0,
          cl_token_count: 0,
          cl_sym: fit([], bounds.codeLengthTokens, "code lengths"),
        }
      return {
        eob_bit: block.eobBit,
        token_count: block.tokenCount,
        cl_token_count: block.clTokens.length,
        cl_sym: fit(
          block.clTokens.map((token) => token.sym),
          bounds.codeLengthTokens,
          "code-length tokens",
        ),
      }
    }),
    n_tokens: trace.tokens.length,
    tok_sym: fit(
      trace.tokens.map((t) => t.sym),
      bounds.tokens,
      "tokens",
    ),
    tok_dist_sym: fit(
      trace.tokens.map((t) => t.distSym),
      bounds.tokens,
      "tokens",
    ),
    tok_block: fit(
      trace.tokens.map((t) => t.block),
      bounds.tokens,
      "tokens",
    ),
  }
}

/** Render the inputs as the `Prover.toml` `nargo execute` reads. The bin takes a `span` beside them. */
export function proverToml(inputs: InflateInputs, span?: StreamSpan): string {
  const lines = ["[witness]"]
  const scalar = (name: string, value: number) => lines.push(`${name} = "${value}"`)
  const vector = (name: string, values: readonly number[]) =>
    lines.push(`${name} = [${values.map((v) => `"${v}"`).join(", ")}]`)

  scalar("start_bit", inputs.start_bit)
  scalar("end_byte", inputs.end_byte)
  scalar("p_len", inputs.p_len)
  scalar("n_blocks", inputs.n_blocks)
  scalar("n_tokens", inputs.n_tokens)
  vector("c", inputs.c)
  vector("p", inputs.p)
  vector("tok_sym", inputs.tok_sym)
  vector("tok_dist_sym", inputs.tok_dist_sym)
  vector("tok_block", inputs.tok_block)
  for (const block of inputs.blocks) {
    lines.push("", "[[witness.blocks]]")
    lines.push(`eob_bit = "${block.eob_bit}"`)
    lines.push(`token_count = "${block.token_count}"`)
    lines.push(`cl_token_count = "${block.cl_token_count}"`)
    vector("cl_sym", block.cl_sym)
  }
  if (span) {
    lines.push("", "[span]")
    scalar("offset", span.offset)
    scalar("len", span.len)
  }
  return lines.join("\n") + "\n"
}
