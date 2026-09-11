/**
 * `sweep.ts` against the Noir it mirrors.
 *
 * The escrow opens the leaves' chain only if the list it replays is the records the leaves absorbed,
 * so every constant the mirror holds is one the circuit also holds. `candidates.node.test.ts` runs
 * the compiled leaf and compares chains, which is the real check; this one is cheap, needs no
 * artifact, and says WHICH constant moved when the sources drift.
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import {
  LABEL_BIAS,
  LABEL_MAX_LEN,
  LABEL_SPAN,
  LABELS,
  MAX_CHUNK_CANDIDATES,
  MAX_CHUNK_PROBES,
} from "../../src/prove/tree/sweep"
import { MAX_CANDIDATES } from "../../src/prove/tree/constants"

const CIRCUITS = fileURLToPath(new URL("../../../contracts/circuits/", import.meta.url))
const LEAF = `${CIRCUITS}invoiceTree/libs/leaf/src/`
const CLAIM = `${CIRCUITS}invoiceTree/libs/claim/src/`

const source = (file: string): string => readFileSync(file, "utf8")

function globalValue(file: string, name: string): string {
  const found = source(file).match(new RegExp(`global ${name}\\s*:[^=]+=\\s*([\\s\\S]*?);`))
  if (!found) throw new Error(`${name} is no longer declared in ${file}`)
  return found[1]!.trim()
}

const numbers = (declared: string): number[] =>
  [...declared.matchAll(/-?\d+/g)].map((m) => Number(m[0]))

describe("the leaf's label table", () => {
  const features = `${LEAF}features.nr`

  it("is the one the mirror scores with", () => {
    const packed = [
      ...globalValue(features, "LABEL_PACKED").matchAll(/pack_str\("([^"]*)"\)/g),
    ].map((m) => m[1]!)
    expect(packed).toEqual(LABELS.map(([label]) => label))
    expect(numbers(globalValue(features, "LABEL_WEIGHT"))).toEqual(LABELS.map(([, w]) => w))
    expect(numbers(globalValue(features, "LABEL_LEN"))).toEqual(
      LABELS.map(([label]) => new TextEncoder().encode(label).length),
    )
    expect(Number(globalValue(features, "NUM_LABELS"))).toBe(LABELS.length)
  })

  it("scans the same window the mirror scans", () => {
    expect(Number(globalValue(features, "LABEL_MAX_LEN"))).toBe(LABEL_MAX_LEN)
    const gap = Number(globalValue(features, "LABEL_GAP"))
    const window = Number(globalValue(features, "LABEL_WINDOW"))
    expect(Math.min(gap + LABEL_MAX_LEN, window)).toBe(LABEL_SPAN)
    expect(Number(globalValue(features, "EMPH_WINDOW"))).toBe(120)
  })
})

describe("the leaf's bounds", () => {
  it("are the mirror's", () => {
    expect(Number(globalValue(`${LEAF}sweep.nr`, "MAX_CHUNK_PROBES"))).toBe(MAX_CHUNK_PROBES)
    expect(Number(globalValue(`${CLAIM}lib.nr`, "MAX_CHUNK_CANDIDATES"))).toBe(MAX_CHUNK_CANDIDATES)
    expect(Number(globalValue(`${CLAIM}lib.nr`, "MAX_CANDIDATES"))).toBe(MAX_CANDIDATES)
    expect(Number(globalValue(`${CLAIM}candidate.nr`, "LABEL_BIAS"))).toBe(LABEL_BIAS)
  })

  /**
   * A weight the chain will not carry has no witness, so a table the leaf could not report through
   * would be an unprovable body rather than a wrong one.
   */
  it("carry every weight the table uses", () => {
    const max = Number(globalValue(`${CLAIM}candidate.nr`, "LABEL_WEIGHT_MAX"))
    expect(Math.max(...LABELS.map(([, w]) => w))).toBeLessThanOrEqual(max)
    expect(Math.min(...LABELS.map(([, w]) => w))).toBeGreaterThanOrEqual(-max)
  })

  it("parse the same number shapes", () => {
    const sweep = `${LEAF}sweep.nr`
    expect(Number(globalValue(sweep, "MAX_WHOLE_DIGITS"))).toBe(9)
    expect(Number(globalValue(sweep, "MAX_GROUPS"))).toBe(2)
    // Declared as a sum over `MAX_GROUPS`, so evaluated the way the compiler would.
    const look = globalValue(sweep, "LOOK").replace(/MAX_GROUPS/g, "2")
    expect(/^[\d\s+*]+$/.test(look)).toBe(true)
    expect(Number(new Function(`return ${look}`)())).toBe(16)
  })
})
