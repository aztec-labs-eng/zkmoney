/**
 * StealthDeposit bytecode-constant drift sentinel.
 *
 * `StealthDepositBytecode` (src/contracts/index.ts) is a hand-bundled copy of
 * the Foundry artifact's creation bytecode, kept as a constant so the CREATE2
 * derive path works on React Native / mobile where `node:fs` is unavailable
 * (Metro mocks `fs`, so `loadStealthDepositBytecode()` throws there).
 *
 * A stale constant is the single highest-risk drift surface in this feature: if
 * the contract is recompiled and the constant is not regenerated, every derived
 * CREATE2 deposit address silently points at an address the factory will never
 * deploy to — funds would be sent into a black hole. This test is the guard.
 * It fails the build (and CI) the moment the constant and the artifact diverge.
 *
 * If this fails after a legitimate contract change, regenerate the constant:
 *
 *   forge build && node -e "process.stdout.write(\
 *     require('./out/StealthDeposit.sol/StealthDeposit.json').bytecode.object)"
 *
 * and paste the output into `StealthDepositBytecode`.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { Hex } from "viem"

import { StealthDepositBytecode } from "../src/contracts/index.js"
import {
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
} from "../src/create2.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const STEALTH_DEPOSIT_ARTIFACT_PATH = resolve(
  HERE,
  "..",
  "out",
  "StealthDeposit.sol",
  "StealthDeposit.json",
)

function artifactBytecode(): Hex {
  const json = JSON.parse(readFileSync(STEALTH_DEPOSIT_ARTIFACT_PATH, "utf8")) as {
    bytecode: { object: string }
  }
  return json.bytecode.object as Hex
}

describe("StealthDepositBytecode constant", () => {
  it("equals the Foundry artifact bytecode byte-for-byte", () => {
    expect(StealthDepositBytecode).toBe(artifactBytecode())
  })

  it("matches what loadStealthDepositBytecode() reads from disk", () => {
    // Both must agree — the Node loader and the mobile-safe constant are two
    // views of the same source of truth.
    expect(StealthDepositBytecode).toBe(loadStealthDepositBytecode())
  })

  it("is a 0x-prefixed even-length hex string with no link references", () => {
    expect(StealthDepositBytecode.startsWith("0x")).toBe(true)
    // (len - 2) must be even for whole bytes.
    expect((StealthDepositBytecode.length - 2) % 2).toBe(0)
    // Placeholder link refs look like `__$...$__`; unlinked bytecode has none.
    expect(StealthDepositBytecode).not.toContain("__$")
  })

  it("yields an identical CREATE2 address from the constant and the loader", () => {
    // Fixed, arbitrary-but-deterministic inputs — the point is that the two
    // bytecode sources produce the same derived address, not the address value.
    const factory = "0x1111111111111111111111111111111111111111" as const
    const token = "0x2222222222222222222222222222222222222222" as const
    const portal = "0x3333333333333333333333333333333333333333" as const
    const refundAddress = "0x4444444444444444444444444444444444444444" as const
    const recipientHash =
      "0x00000000000000000000000000000000000000000000000000000000000000aa" as Hex

    const salt = computeSalt(recipientHash, refundAddress, token)

    const fromConstant = computeDepositAddress(
      factory,
      salt,
      recipientHash,
      refundAddress,
      token,
      portal,
      StealthDepositBytecode,
    )
    const fromLoader = computeDepositAddress(
      factory,
      salt,
      recipientHash,
      refundAddress,
      token,
      portal,
      loadStealthDepositBytecode(),
    )

    expect(fromConstant).toBe(fromLoader)
  })
})
