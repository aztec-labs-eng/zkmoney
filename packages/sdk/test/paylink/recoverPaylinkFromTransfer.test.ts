/**
 * `PaylinkService.recoverPaylinkFromTransfer`: the lane in a funding Transfer's meta yields the link
 * only when its secrets derive the escrow the transfer paid. Pure key derivation over the real
 * escrow artifact; no PXE, no node.
 */
import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { CompleteAddress, getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import {
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import { buildTransferMeta, buildTransferMetaForSend, decodeTransferMeta } from "../../src/services/transferMeta.js"
import type { ScannedTransferEvent } from "../../src/services/transferEventSource.js"

const ARTIFACT = loadContractArtifact(
  JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
      ),
      "utf-8",
    ),
  ) as NoirCompiledContract,
)

describe("PaylinkService.recoverPaylinkFromTransfer", () => {
  it("rebuilds the link when the lane's secrets derive the funded escrow, and refuses otherwise", async () => {
    const creator = (await CompleteAddress.fromSecretKeyAndPartialAddress(Fr.random(), Fr.random()))
      .address
    const service = new PaylinkService(
      { node: { getNodeInfo: async () => ({ l1ChainId: 31337, rollupVersion: 1 }) } } as any,
      { getAddress: () => creator } as any,
      null as any,
      { getArtifactForContract: async () => ARTIFACT } as any,
    )
    const keys = await deriveDeterministicPaylinkKeys(Fr.random(), 20_000, 3, DEFAULT_CONTRACTS.paylinkDirect)
    const escrow = await getContractInstanceFromInstantiationParams(ARTIFACT, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    const meta = service.depositMeta(DEFAULT_CONTRACTS.paylinkDirect, { paylinkKeys: keys })
    const event: ScannedTransferEvent = {
      txHash: "0xabc",
      from: creator.toString(),
      to: escrow.address.toString(),
      amount: "1000000",
      blockNumber: 7,
      ...decodeTransferMeta(meta),
    }

    const params = await service.recoverPaylinkFromTransfer(event)
    expect(params).toMatchObject({
      paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
      txHash: "0xabc",
      amount: 1_000_000n,
      chainId: 31337,
      email: undefined,
    })
    expect(params!.secret.equals(keys.secretKey)).toBe(true)
    expect(params!.fallbackSecret.equals(keys.fallbackSecret!)).toBe(true)
    expect(params!.fallbackKeyHash.equals(keys.fallbackKeyHash)).toBe(true)
    expect(params!.classId.equals(escrow.currentContractClassId)).toBe(true)

    // A link holder rebuilds the funded escrow's address from the secret and the fallback hash.
    const claimer = await derivePaylinkKeys({
      secretKey: params!.secret,
      fallbackKeyHash: params!.fallbackKeyHash,
    })
    const rebuilt = await getContractInstanceFromInstantiationParams(ARTIFACT, {
      salt: new Fr(0n),
      publicKeys: claimer.publicKeys,
    })
    expect(rebuilt.address.equals(escrow.address)).toBe(true)
    expect(claimer.fallbackSecret).toBeUndefined()
    expect(params!.escrowTagSecret).toBeDefined()

    // The same lane on a transfer to any other address is not this creator's escrow.
    const stray = { ...event, to: AztecAddress.fromBigIntUnsafe(99n).toString() }
    expect(await service.recoverPaylinkFromTransfer(stray)).toBeNull()

    // Keys without a fallback secret announce no link.
    const { fallbackSecret: _dropped, ...bare } = keys
    expect(service.depositMeta(DEFAULT_CONTRACTS.paylinkDirect, { paylinkKeys: bare })).toEqual(
      buildTransferMetaForSend({}),
    )
    expect(await service.recoverPaylinkFromTransfer({ ...event, paylinkCreated: undefined })).toBeNull()

    // An email lane carries the plaintext email through to the link's display hint.
    const emailMeta = buildTransferMeta({
      paylinkCreated: {
        flavor: "direct",
        secret: keys.secretKey,
        fallbackSecret: keys.fallbackSecret!,
        email: "a@b.c",
      },
    })
    const withEmail = await service.recoverPaylinkFromTransfer({ ...event, ...decodeTransferMeta(emailMeta) })
    expect(withEmail?.email).toBe("a@b.c")
  })
})
