/**
 * `paylink_invoice`'s constants against the values this package mirrors: the terms tag, the address
 * invoices are spent at, and what the escrow's withdrawal is funded in and tips.
 *
 * The escrow holds no signing key of its own. What a claim must verify under is carried by the
 * terms, so there is nothing here to admit and nothing to rotate.
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { Fr } from "@aztec/foundation/curves/bn254"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"

import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

import { packCode, TERMS_TAG } from "./invoiceDeposit.js"

const contracts = (relative: string) =>
  fileURLToPath(new URL(`../../../../contracts/${relative}`, import.meta.url))

const CLASS = ["parameters.nr", "class_keys.nr", "terms.nr"]
  .map((file) => readFileSync(contracts(`contracts/paylink/paylink_invoice/src/${file}`), "utf8"))
  .join("\n")

/** A `0x` literal the Noir source assigns to `name`, as a bigint. */
function literal(name: string): bigint {
  const found = CLASS.match(
    new RegExp(`${name}[^=]*=\\s*(?:[A-Za-z]+\\s*\\{\\s*inner:\\s*)?(0x[0-9a-f]+|[0-9]+)`),
  )
  if (!found) throw new Error(`${name} is not assigned a literal in the escrow's class constants`)
  return BigInt(found[1]!)
}

describe("the escrow's class constants", () => {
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

  /** The two keys a claim is held to are terms, so the class commits to neither. */
  it("hold no signing key of their own", () => {
    expect(CLASS).not.toMatch(/DKIM_OPERATOR_KEY|EmbeddedCurvePoint/)
  })
})
