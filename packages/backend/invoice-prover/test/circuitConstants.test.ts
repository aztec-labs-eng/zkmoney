/**
 * The mirrored constants against the Noir sources they were copied from.
 *
 * A circuit's array widths are compile-time constants, so a witness built to the wrong ones does
 * not warn — it fails to satisfy, at the end of a multi-second proof, with an error that says
 * nothing about which number moved. This reads the globals out of the circuit and fails here
 * instead.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  ABI_PARAMETER_NAMES,
  BODY_MAX_LEN,
  DOMAIN_MAX_LEN,
  HEADER_MAX_LEN,
  KEY_LIMBS_2048,
  MAX_CANDIDATES,
  MIN_MARGIN,
  PUBLIC_INPUT_NAMES,
  SIGNED_MAX_LEN,
  WEIGHTS,
} from "../src/witness/circuit.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const CIRCUIT = resolve(HERE, "../../../contracts/circuits/zkEmail/src")
/** `HEADER_MAX_LEN` and `DOMAIN_MAX_LEN` are the dkim lib crate's; `main.nr` re-exports the first. */
const DKIM = resolve(HERE, "../../../contracts/circuits/libs/dkim/src/lib.nr")
const ZKEMAIL = resolve(HERE, "../../../contracts/contracts/libs/zkemail/src")

const source = (file: string): string => readFileSync(file, "utf8")

function globalValue(file: string, name: string): string {
  const m = source(file).match(new RegExp(`pub global ${name}\\s*:[^=]+=\\s*([^;]+);`))
  if (!m) throw new Error(`${name} is no longer declared in ${file}`)
  return m[1]!.trim()
}

describe("the circuit's globals", () => {
  const main = resolve(CIRCUIT, "main.nr")

  it("pins the bounds the witness is built to", () => {
    expect(Number(globalValue(main, "BODY_MAX_LEN"))).toBe(BODY_MAX_LEN)
    expect(Number(globalValue(main, "SIGNED_MAX_LEN"))).toBe(SIGNED_MAX_LEN)
    expect(Number(globalValue(DKIM, "HEADER_MAX_LEN"))).toBe(HEADER_MAX_LEN)
    expect(Number(globalValue(main, "MAX_CANDIDATES"))).toBe(MAX_CANDIDATES)
    expect(Number(globalValue(main, "MIN_MARGIN"))).toBe(MIN_MARGIN)
    expect(Number(globalValue(DKIM, "DOMAIN_MAX_LEN"))).toBe(DOMAIN_MAX_LEN)
    expect(Number(globalValue(resolve(ZKEMAIL, "lib.nr"), "KEY_LIMBS_2048"))).toBe(KEY_LIMBS_2048)
  })

  it("pins the classifier weights the witness hashes", () => {
    const declared = globalValue(resolve(CIRCUIT, "classify.nr"), "WEIGHTS")
    expect(JSON.parse(declared.replace(/\s+/g, ""))).toEqual([...WEIGHTS])
  })

  it("pins InvoiceClaim's field order, which is the public-input order", () => {
    const struct = source(main).match(/pub struct InvoiceClaim \{([\s\S]*?)\n\}/)![1]!
    const fields = [...struct.matchAll(/^\s{4}pub (\w+):/gm)].map((m) =>
      m[1]!.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
    )
    expect(fields).toEqual([...PUBLIC_INPUT_NAMES])
  })

  it("pins main's parameter names, which the ABI input map is keyed by", () => {
    const signature = source(main).match(/fn main\(([\s\S]*?)\) -> pub InvoiceClaim/)![1]!
    const params = [...signature.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]!)
    expect(params).toEqual([...ABI_PARAMETER_NAMES])
  })
})
