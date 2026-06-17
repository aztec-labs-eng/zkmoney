import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { decodeInline, type HandshakeInlinePacket } from "../handshakeInlineCodec"

/**
 * Cross-codec drift guard. This reads the SAME fixture as the front-core codec
 * test and the xmtp-bot mirror test — the single source of wire-format truth for
 * all THREE copies of the inline codec. If this fails, the webapp codec has
 * drifted from the canonical one and all three must be reconciled (see the
 * LOCKSTEP note in handshakeInlineCodec.ts).
 *
 * Loaded via readFileSync (not a TS `import` of the JSON) because the fixture
 * lives outside this package's tsconfig `include:["src"]` and package root — a
 * JSON import would hit rootDir/resolution friction; readFileSync needs no
 * tsconfig/vitest change. The path is resolved from the package root (vitest's
 * cwd) up into the sibling front-core package.
 *
 * NOTE: the webapp codec is decode-only, so only the decode direction is
 * asserted. KNOWN LIMITATION: the fixture pins a single l2Address (below the
 * BN254 modulus), so this guard proves the wire bytes + version/stealth path but
 * not the opaque-vs-AztecAddress divergence on out-of-range l2Address — that gap
 * is closed by the modulus-bound check + its dedicated scenario in the unit test.
 */

const FIXTURE = resolve(
  process.cwd(),
  "../front-core/test/handshake/fixtures/inline-golden-vector.json",
)

const golden = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  encoded: string
  packet: HandshakeInlinePacket
}

describe("golden vector (webapp ↔ front-core ↔ bot wire-format lockstep)", () => {
  it("decodeInline(fixture.encoded) deep-equals fixture.packet", () => {
    expect(decodeInline(golden.encoded)).toEqual(golden.packet)
  })
})
