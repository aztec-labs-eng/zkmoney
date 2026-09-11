/**
 * `paylink_invoice`'s constants against the values this package mirrors: the operator's key, the
 * address invoices are spent at, both admission tags, the terms tag, and what the escrow's
 * withdrawal is funded in and tips.
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { Fr } from "@aztec/foundation/curves/bn254"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"

import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

import {
  BRIDGE_ADMISSION_TAG,
  DKIM_ADMISSION_TAG,
  dkimAdmissionMessage,
  dkimOperatorKey,
  operatorSecret,
  packCode,
  SANDBOX_DKIM_OPERATOR_SECRET,
  signDkimAdmission,
  TERMS_TAG,
} from "./invoiceDeposit.js"

const contracts = (relative: string) =>
  fileURLToPath(new URL(`../../../../contracts/${relative}`, import.meta.url))

const ADMISSION = ["admission.nr", "admission_keys.nr", "terms.nr"]
  .map((file) => readFileSync(contracts(`contracts/paylink/paylink_invoice/src/${file}`), "utf8"))
  .join("\n")

/** A `0x` literal the Noir source assigns to `name`, as a bigint. */
function literal(name: string): bigint {
  const found = ADMISSION.match(new RegExp(`${name}[^=]*=\\s*(?:[A-Za-z]+\\s*\\{\\s*inner:\\s*)?(0x[0-9a-f]+|[0-9]+)`))
  if (!found) throw new Error(`${name} is not assigned a literal in admission.nr`)
  return BigInt(found[1]!)
}

const point = (axis: "x" | "y"): bigint => {
  const found = ADMISSION.match(new RegExp(`DKIM_OPERATOR_KEY[\\s\\S]*?${axis}:\\s*(0x[0-9a-f]+)`))
  if (!found) throw new Error(`DKIM_OPERATOR_KEY has no ${axis}`)
  return BigInt(found[1]!)
}

const CHAIN = { chainId: 31337n, version: 1n }

describe("the escrow's admission constants", () => {
  it.runIf(ADMISSION.includes("the sandbox operator"))("hold the sandbox operator's public key", async () => {
    const key = await dkimOperatorKey(operatorSecret(SANDBOX_DKIM_OPERATOR_SECRET))
    expect(point("x")).toBe(key.x.toBigInt())
    expect(point("y")).toBe(key.y.toBigInt())
  })

  it("tag an admission the way the signer does", () => {
    expect(literal("DKIM_ADMISSION_TAG")).toBe(DKIM_ADMISSION_TAG)
    expect(literal("BRIDGE_ADMISSION_TAG")).toBe(BRIDGE_ADMISSION_TAG)
  })

  /** The escrow withdraws `funded` and the portal takes this off it before the deposit address. */
  it("tip the L1 processor what every withdrawal tips", () => {
    expect(literal("WITHDRAW_TIP")).toBe(WITHDRAW_PROCESSOR_TIP)
  })

  it("name the funding currency and rail the way the payout circuit packs them", () => {
    expect(literal("FUNDING_CURRENCY")).toBe(packCode("usdc"))
    expect(literal("FUNDING_RAIL")).toBe(packCode("ethereum"))
  })

  it("tag the terms the way the salt is computed", () => {
    expect(literal("TERMS_TAG")).toBe(TERMS_TAG)
  })

  it("spend invoices at InvoiceNullifiers' salt-0 address", async () => {
    const path = contracts(
      "src/artifacts/target/invoice_nullifiers/invoice_nullifiers-InvoiceNullifiers.json",
    )
    const artifact = loadContractArtifact(JSON.parse(readFileSync(path, "utf8")))
    const instance = await getContractInstanceFromInstantiationParams(artifact, { salt: Fr.ZERO })
    expect(literal("INVOICE_NULLIFIERS")).toBe(instance.address.toBigInt())
  })
})

describe("an operator's admission", () => {
  it("verifies under the operator's key and nowhere else", async () => {
    const secret = operatorSecret(SANDBOX_DKIM_OPERATOR_SECRET)
    const admission = await signDkimAdmission(secret, 42n, 1_790_000_000n, CHAIN)
    const [sLo, sHi, eLo, eHi] = admission.signature.map((f) => f.toBigInt())
    const scalar = (lo: bigint, hi: bigint) =>
      Buffer.from(((hi << 128n) + lo).toString(16).padStart(64, "0"), "hex")
    const signature = new SchnorrSignature(Buffer.concat([scalar(sLo!, sHi!), scalar(eLo!, eHi!)]))
    const schnorr = new Schnorr()
    const key = await dkimOperatorKey(secret)

    const message = await dkimAdmissionMessage(42n, 1_790_000_000n, CHAIN)
    expect(await schnorr.verifySignature(message, key, signature)).toBe(true)
    const otherKey = await dkimAdmissionMessage(43n, 1_790_000_000n, CHAIN)
    expect(await schnorr.verifySignature(otherKey, key, signature)).toBe(false)
    const otherChain = await dkimAdmissionMessage(42n, 1_790_000_000n, { ...CHAIN, chainId: 1n })
    expect(await schnorr.verifySignature(otherChain, key, signature)).toBe(false)
  })
})
