/**
 * The stdlib patch (docs/conventions/dependency-patches.md): a contract class is computed once per
 * artifact.
 */
import { BundledProtocolContractsProvider } from "@aztec-labs/protocol-contracts/providers/bundle"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"

describe("getContractClassFromArtifact", () => {
  it("hands every call for one artifact the same class, and a copy its own", async () => {
    const { artifact, contractClass } =
      await new BundledProtocolContractsProvider().getProtocolContractArtifact("FeeJuice")

    const first = await getContractClassFromArtifact(artifact)
    expect(first.id).toEqual(contractClass.id)
    expect(await getContractClassFromArtifact(artifact)).toBe(first)

    const copied = await getContractClassFromArtifact({ ...artifact })
    expect(copied).not.toBe(first)
    expect(copied.id).toEqual(first.id)
  })
})
