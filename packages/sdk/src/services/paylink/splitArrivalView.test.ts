import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/foundation/eth-address"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { PaylinkService, type PaylinkParams } from "../PaylinkService.js"
import { derivePotSigningPubkey } from "./potSigning.js"

// pnpm test src/services/paylink/splitArrivalView.test.ts

async function savingPot(artifact: Awaited<ReturnType<typeof getHardcodedArtifact>>) {
  const n = 3
  return {
    secret: Fr.random(),
    paylinkType: "paylinkSplit",
    classId: (await getContractClassFromArtifact(artifact)).id,
    chainId: 11155111,
    fallbackKeyHash: Fr.random(),
    rollupVersion: 4127419662,
    members: await Promise.all(Array.from({ length: n }, () => AztecAddress.random())),
    signerPubkeys: await Promise.all(
      Array.from({ length: n }, () => derivePotSigningPubkey(Fr.random())),
    ),
    potMode: "multisig",
    potThreshold: 2,
    potExpiresAt: 0n,
    potToken: await AztecAddress.random(),
    potArrivalPortal: EthAddress.random(),
    potOpen: true,
  } satisfies PaylinkParams
}

describe("PaylinkService.splitArrivalView", () => {
  it("addresses the same pot as the wallet path, with one commitment per member", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit)
    const params = await savingPot(artifact)
    const service = new PaylinkService(
      {} as never,
      {} as never,
      {} as never,
      { getArtifactForContract: async () => artifact } as never,
    )
    const view = await PaylinkService.splitArrivalView(params, artifact)
    expect(view.pot.toString()).toBe((await service.getContractAddress(params)).toString())
    expect(view.commitments).toHaveLength(3)
    expect(new Set(view.commitments.map(String)).size).toBe(3)
  }, 60_000)

  it("refuses a DAI pot, which takes no portal arrivals", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit)
    const params = {
      ...(await savingPot(artifact)),
      potArrivalPortal: undefined,
      potToken: undefined,
    }
    await expect(PaylinkService.splitArrivalView(params, artifact)).rejects.toThrow(/saves/)
  }, 60_000)
})
