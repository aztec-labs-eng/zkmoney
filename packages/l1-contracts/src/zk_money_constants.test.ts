// The three copies of the constants that only zk.money reads hold the same values: ZkMoneyConstants.sol, the
// zk_money_constants Noir crate and @obsidion/core/constants.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import * as typescript from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"

const NAMES = [
  "DOM_SEP__STEALTH_K",
  "MAX_NONCE",
  "K1_N_HI",
  "K1_N_LO",
  "K1_P_HI",
  "K1_P_LO",
  "MAX_PRIORITY_FEE_WEI",
  "L1_OPERATION_METADATA_FIELDS",
  "L1_OPERATION_CALLDATA_FIELDS_2K",
  "L1_OPERATION_CALLDATA_FIELDS_4K",
  "L1_OPERATION_CALLDATA_FIELDS_16K",
  "L1_OPERATION_CALLDATA_FIELDS_32K",
  "L1_OPERATION_CALLDATA_FIELDS_64K",
  "L1_OPERATION_CALLDATA_FIELDS_128K",
] as const

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
const literal = (text: string) => BigInt(text.trim().replace(/_/g, ""))

const solidity = new Map(
  [
    ...read("../solidity/src/periphery/ZkMoneyConstants.sol").matchAll(
      /(?:uint\d+|bytes32)\s+internal\s+constant\s+(\w+)\s*=\s*(?:bytes32\()?\s*([0-9a-fA-Fx_]+)\s*\)?\s*;/g,
    ),
  ].map(([, name, value]) => [name, literal(value!)]),
)

/** A Noir `sha256_to_field` of a string is the first 31 bytes of its sha256, big-endian. */
const sha256ToField = (text: string) =>
  BigInt(`0x${createHash("sha256").update(text).digest("hex")}`) >> 8n

const noir = new Map(
  [
    ...read("../../contracts/contracts/libs/zk_money_constants/src/lib.nr")
      .replace(/\/\/.*$/gm, "")
      .matchAll(/pub\s+global\s+(\w+)\s*:\s*[^=]+?=\s*([\s\S]*?);/g),
  ].map(([, name, expr]) => {
    const hashed = expr!.match(/^\s*sha256_to_field\(\s*"([^"]*)"\s*\.as_bytes\(\)\s*\)\s*$/)
    return [name, hashed ? sha256ToField(hashed[1]!) : literal(expr!)]
  }),
)

describe("the constants that only zk.money reads", () => {
  it.each(NAMES)("%s has one value in Solidity, Noir and TypeScript", (name) => {
    const value = BigInt(typescript[name])
    expect(solidity.get(name)).toBe(value)
    expect(noir.get(name)).toBe(value)
  })
})
