/**
 * SponsorZkFeeProvider — Implements SponsorZkProvider for mobile.
 * Extracted from the SponsorZkContext closure to be used with FeeService.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { PXE } from "@aztec/pxe/client/lazy"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Fieldable } from "@aztec/foundation/serialize"
import type { SponsorZkProvider } from "@obsidion/sdk"
import { SponsorZkService } from "./SponsorZkService"
import { getAppAttestVkey } from "./appAttest/appAttestCircuit"

export class SponsorZkFeeProvider implements SponsorZkProvider {
  constructor(
    private pxe: PXE,
    private service: SponsorZkService,
  ) {}

  async createPaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod | null> {
    try {
      // Get tpkMHash from account's registered keys
      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      const accountInfo = registeredAccounts.find((a: any) => a.address.equals(from))
      if (!accountInfo) {
        console.warn("[SponsorZkFeeProvider] Account not registered, falling back")
        return null
      }

      const tpkM = accountInfo.publicKeys.masterTaggingPublicKey
      console.log(`[SponsorZkFeeProvider] tpkM.x: ${tpkM.x.toString()}`)
      console.log(`[SponsorZkFeeProvider] tpkM.y: ${tpkM.y.toString()}`)
      console.log(
        `[SponsorZkFeeProvider] tpkM.x type: ${typeof tpkM.x}, constructor: ${tpkM.x?.constructor?.name}`,
      )

      // Compute tpkMHash using foundation's poseidon2Hash
      const tpkMHash = await poseidon2Hash([
        tpkM.x as unknown as Fieldable,
        tpkM.y as unknown as Fieldable,
      ])
      console.log(
        `[SponsorZkFeeProvider] tpkMHash (foundation poseidon2Hash): ${tpkMHash.toString()}`,
      )

      // Cross-check: compute poseidon2Hash of known constants to verify correctness
      // On Node.js, poseidon2Hash([Fr(1), Fr(2)]) should always produce the same result
      const { Fr: TestFr } = await import("@aztec/foundation/curves/bn254")
      const testHash = await poseidon2Hash([new TestFr(1n), new TestFr(2n)])
      console.log(`[SponsorZkFeeProvider] CROSS-CHECK poseidon2Hash([1,2]): ${testHash.toString()}`)

      // Also compute with @zkpassport/poseidon2 (matches noir stdlib Poseidon2::hash)
      // to check if the contract uses a different hash
      try {
        const { poseidon2Hash: noirPoseidon2 } = await import("@zkpassport/poseidon2")
        const noirTpkMHash = noirPoseidon2([BigInt(tpkM.x.toString()), BigInt(tpkM.y.toString())])
        console.log(
          `[SponsorZkFeeProvider] tpkMHash (noir stdlib match): 0x${noirTpkMHash.toString(16).padStart(64, "0")}`,
        )
        console.log(`[SponsorZkFeeProvider] HASHES MATCH: ${tpkMHash.toBigInt() === noirTpkMHash}`)
      } catch (e) {
        console.warn(
          `[SponsorZkFeeProvider] Could not compute noir stdlib hash for comparison: ${e}`,
        )
      }

      const certChainVkey = getAppAttestVkey()

      const cachedProofData = await this.service.loadCachedProof()
      if (!cachedProofData) {
        console.warn("[SponsorZkFeeProvider] No cached proof found, falling back")
        return null
      }
      console.log(`[SponsorZkFeeProvider] Cached proof loaded: ${cachedProofData.length} fields`)
      console.log(`[SponsorZkFeeProvider] Proof first: ${cachedProofData[0]?.toString()}`)
      console.log(
        `[SponsorZkFeeProvider] Proof last: ${cachedProofData[cachedProofData.length - 1]?.toString()}`,
      )
      console.log(`[SponsorZkFeeProvider] Vkey fields: ${certChainVkey.length}`)
      console.log(`[SponsorZkFeeProvider] Vkey first: ${certChainVkey[0]?.toString()}`)
      // Check proof field count matches PROOF_SIZE (500)
      if (cachedProofData.length !== 500) {
        console.error(
          `[SponsorZkFeeProvider] WRONG proof size: got ${cachedProofData.length}, expected 500`,
        )
      }

      // Compute maxFee with buffer (FPC needs a reasonable fee limit)
      const baseFeeLimit = gasSettings.getFeeLimit().toBigInt()
      const maxFee = baseFeeLimit > 0n ? baseFeeLimit * 200n : undefined
      console.log(`[SponsorZkFeeProvider] gasSettings feeLimit=${baseFeeLimit}, maxFee=${maxFee}`)

      return await this.service.createFeePaymentMethod({
        fpcAddress,
        gasSettings,
        maxFee,
        tpkMHash: tpkMHash as unknown as Fr,
        certChainVkey,
        certChainProof: cachedProofData,
      })
    } catch (err) {
      console.warn("[SponsorZkFeeProvider] Failed:", err)
      return null
    }
  }
}
