#!/usr/bin/env node
// Fails when a constant in src/periphery/ZkMoneyConstants.sol no longer matches the Oxide constant it copies, in
// vendor/oxide's noir-projects/oxide_lib/src/constants.nr. Types follow Oxide's Solidity mirror: u<N> is uint<N>, and
// a Field from sha256_to_field is bytes32. The secp256k1 limbs are zk.money's own, so only
// src/zk_money_constants.test.ts checks them.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const COPY = join(PKG, "solidity/src/periphery/ZkMoneyConstants.sol")
const SOURCE = join(PKG, "../../vendor/oxide/noir-projects/oxide_lib/src/constants.nr")

const OWN = new Set(["K1_N_HI", "K1_N_LO", "K1_P_HI", "K1_P_LO"])

const literal = (text) => BigInt(text.replace(/_/g, ""))

function noirValue(type, expr) {
  const hash = expr.match(/^sha256_to_field\(\s*"([^"]*)"\s*\.as_bytes\(\)\s*\)$/)
  if (hash)
    return {
      type: "bytes32",
      value: BigInt(`0x${createHash("sha256").update(hash[1]).digest("hex")}`) >> 8n,
    }
  const uint = type.match(/^u(\d+)$/)
  if (uint && /^(0x[0-9a-fA-F_]+|\d[\d_]*)$/.test(expr))
    return { type: `uint${uint[1]}`, value: literal(expr) }
  return undefined
}

const noir = new Map()
const source = readFileSync(SOURCE, "utf8").replace(/^\s*\/\/.*$/gm, "")
for (const [, name, type, expr] of source.matchAll(
  /pub\s+global\s+(\w+)\s*:\s*([^=]+?)\s*=\s*([\s\S]*?);/g,
))
  noir.set(name, noirValue(type.trim(), expr.replace(/\s+/g, " ").trim()))

const problems = []
const copies = [
  ...readFileSync(COPY, "utf8").matchAll(
    /(uint\d+|bytes32)\s+internal\s+constant\s+(\w+)\s*=\s*([^;]+);/g,
  ),
].filter(([, , name]) => !OWN.has(name))
for (const [, type, name, expr] of copies) {
  const value = literal(
    expr
      .replace(/^\s*bytes32\(\s*/, "")
      .replace(/\s*\)\s*$/, "")
      .trim(),
  )
  if (!noir.has(name)) problems.push(`${name}: constants.nr no longer declares it`)
  else if (!noir.get(name))
    problems.push(`${name}: constants.nr declares it with an initializer this check cannot read`)
  else if (noir.get(name).type !== type)
    problems.push(`${name}: ${type} here, ${noir.get(name).type} in constants.nr`)
  else if (noir.get(name).value !== value)
    problems.push(`${name}: ${value} here, ${noir.get(name).value} in constants.nr`)
}
if (copies.length === 0) problems.push(`no constants found in ${COPY}`)
for (const problem of problems) console.error(problem)
if (problems.length > 0) process.exit(1)
console.log(`ZkMoneyConstants: ${copies.length} constants match constants.nr`)
