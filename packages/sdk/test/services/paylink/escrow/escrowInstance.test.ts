/**
 * A paylink escrow derives from its class and its keys alone, so the class can be hashed once per
 * artifact and reused for every escrow.
 */
import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { escrowInstance } from "../../../../src/services/paylink/escrow/paylinkEscrow.js"
import { deriveDeterministicPaylinkKeys } from "../../../../src/services/paylink/escrow/paylinkKeys.js"

const ARTIFACT = loadContractArtifact(
  JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        "../../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
      ),
      "utf-8",
    ),
  ) as NoirCompiledContract,
)

describe("escrowInstance", () => {
  it("derives each escrow as the stdlib does from one artifact", async () => {
    const secret = Fr.random()
    const keys = await Promise.all(
      [0, 1, 2].map((n) => deriveDeterministicPaylinkKeys(secret, 20_000, n, "paylinkDirect")),
    )
    const expected = await Promise.all(
      keys.map((k) =>
        getContractInstanceFromInstantiationParams(ARTIFACT, {
          salt: new Fr(0n),
          publicKeys: k.publicKeys,
        }),
      ),
    )
    for (const [i, k] of keys.entries()) {
      expect(await escrowInstance(ARTIFACT, k.publicKeys)).toEqual(expected[i])
    }
  })
})
