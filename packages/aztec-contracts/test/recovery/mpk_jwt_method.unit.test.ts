import { describe, it, expect, beforeEach, beforeAll } from "vitest"
import { setupTest } from "../utils/index.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import {
  toBoundedVec,
  stringToFixedByteArray,
  blockNumberToNoirNonce,
  EMAIL_LEN,
} from "../../src/email/utils.js"
import {
  MPK_JWT_CAPSULE_SLOT,
  MAX_RECOVERY_WITNESS_LEN,
  JWK_SERIALIZED_LEN,
} from "../../src/utils/constants.js"
import type { RecoveryInstallArgs } from "../../src/obsidion/recovery/types.js"
import type { MpkJwtRecoveryModuleService } from "../../src/services/modules/MpkJwtRecoveryModuleService.js"

function makeDummyJwtInput() {
  const headerAndPayloadBytes = Array.from(new Uint8Array([1, 2, 3, 4]))
  const header_and_payload = toBoundedVec(headerAndPayloadBytes, 1281)

  return {
    header_and_payload,
    payload_json: new Array(768).fill(32), // space
    signature_limbs: new Array(18).fill("1"),
    jwt_iat: 1,
    public_key_e: "65537",
    public_key_limbs: new Array(18).fill("2"),
    public_key_redc_limbs: new Array(18).fill("3"),
    jwk_id: ("0x" + "1".padStart(64, "0")) as `0x${string}`,
    jwt_nonce: blockNumberToNoirNonce("123"),
    email_bytes: stringToFixedByteArray("alice@example.com", EMAIL_LEN),
  }
}

describe("MpkJwtRecoveryModuleService (unit)", () => {
  let service: MpkJwtRecoveryModuleService
  let MpkJwtRecoveryModuleServiceClass: typeof MpkJwtRecoveryModuleService

  beforeAll(async () => {
    // Setup test first to initialize ContractService singleton
    await setupTest()

    // Then dynamically import the service class
    const module = await import("../../src/services/modules/MpkJwtRecoveryModuleService.js")
    MpkJwtRecoveryModuleServiceClass = module.MpkJwtRecoveryModuleService
  })

  beforeEach(() => {
    // Create mock service - cast to bypass constructor requirements
    service = new (MpkJwtRecoveryModuleServiceClass as any)(null, null, undefined)
  })

  describe("buildProposeArtifacts", () => {
    it("builds recovery auth witness + capsules with expected shape", async () => {
      const recoveryModuleAddress = await AztecAddress.random()
      const recoveryIndex = 7n
      const outerHash = new Fr(12345)

      const res = await service.buildProposeArtifacts({
        recoveryModuleAddress,
        recoveryIndex,
        outerHash,
        mpkWithSaltPreimage: new Fr(42),
        jwtInput: makeDummyJwtInput(),
      })

      expect(res.outerHash.toString()).toBe(outerHash.toString())
      expect(res.authWitnesses).toHaveLength(1)
      expect(res.authWitnesses[0]!.witness).toHaveLength(MAX_RECOVERY_WITNESS_LEN)
      expect(res.capsules).toHaveLength(3)
    })

    it("auth witness contains correct module address, recovery index, and capsule slot", async () => {
      const recoveryModuleAddress = await AztecAddress.random()
      const recoveryIndex = 42n
      const outerHash = new Fr(99999)

      const res = await service.buildProposeArtifacts({
        recoveryModuleAddress,
        recoveryIndex,
        outerHash,
        mpkWithSaltPreimage: new Fr(1),
        jwtInput: makeDummyJwtInput(),
      })

      const witness = res.authWitnesses[0]!.witness
      expect(witness[0].toString()).toBe(recoveryModuleAddress.toField().toString())
      expect(witness[1].toBigInt()).toBe(recoveryIndex)
      expect(witness[2].toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT)
    })

    it("capsule slots are correctly chained (base -> mpk, jwt)", async () => {
      const recoveryModuleAddress = await AztecAddress.random()
      const res = await service.buildProposeArtifacts({
        recoveryModuleAddress,
        recoveryIndex: 1n,
        outerHash: new Fr(1),
        mpkWithSaltPreimage: new Fr(1),
        jwtInput: makeDummyJwtInput(),
      })

      const [baseCapsule, mpkCapsule, jwtCapsule] = res.capsules

      // Base capsule should contain mpk and jwt slot references
      expect(baseCapsule!.storageSlot.toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT)
      expect(baseCapsule!.data).toHaveLength(2)
      expect(baseCapsule!.data[0]!.toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT + 1n)
      expect(baseCapsule!.data[1]!.toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT + 2n)

      // MPK capsule
      expect(mpkCapsule!.storageSlot.toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT + 1n)
      expect(mpkCapsule!.data).toHaveLength(1)

      // JWT capsule
      expect(jwtCapsule!.storageSlot.toBigInt()).toBe(MPK_JWT_CAPSULE_SLOT + 2n)
      expect(jwtCapsule!.data.length).toBe(JWK_SERIALIZED_LEN)
    })

    it("throws when recoveryModuleAddress is zero", async () => {
      await expect(
        service.buildProposeArtifacts({
          recoveryModuleAddress: AztecAddress.ZERO,
          recoveryIndex: 1n,
          outerHash: new Fr(1),
          mpkWithSaltPreimage: new Fr(1),
          jwtInput: makeDummyJwtInput(),
        }),
      ).rejects.toThrow("recoveryModuleAddress cannot be zero")
    })

    it("throws when outerHash is zero", async () => {
      await expect(
        service.buildProposeArtifacts({
          recoveryModuleAddress: await AztecAddress.random(),
          recoveryIndex: 1n,
          outerHash: Fr.ZERO,
          mpkWithSaltPreimage: new Fr(1),
          jwtInput: makeDummyJwtInput(),
        }),
      ).rejects.toThrow("outerHash cannot be zero")
    })
  })

  describe("validateInstallArgs", () => {
    it("validates and returns install args", async () => {
      const args: RecoveryInstallArgs = {
        recoveryIndex: 1n,
        mpkHash: new Fr(123),
        emailHash: new Fr(456),
        delay: new Fr(100),
        expiry: new Fr(200),
        newAuthmodAddress: await AztecAddress.random(),
      }

      const result = service.validateInstallArgs(args)
      expect(result).toEqual(args)
    })

    it("throws when mpkHash is zero", async () => {
      const args: RecoveryInstallArgs = {
        recoveryIndex: 1n,
        mpkHash: Fr.ZERO,
        emailHash: new Fr(456),
        delay: new Fr(100),
        expiry: new Fr(200),
        newAuthmodAddress: await AztecAddress.random(),
      }

      expect(() => service.validateInstallArgs(args)).toThrow("mpkHash cannot be zero")
    })

    it("throws when emailHash is zero", async () => {
      const args: RecoveryInstallArgs = {
        recoveryIndex: 1n,
        mpkHash: new Fr(123),
        emailHash: Fr.ZERO,
        delay: new Fr(100),
        expiry: new Fr(200),
        newAuthmodAddress: await AztecAddress.random(),
      }

      expect(() => service.validateInstallArgs(args)).toThrow("emailHash cannot be zero")
    })

    it("throws when newAuthmodAddress is zero", async () => {
      const args: RecoveryInstallArgs = {
        recoveryIndex: 1n,
        mpkHash: new Fr(123),
        emailHash: new Fr(456),
        delay: new Fr(100),
        expiry: new Fr(200),
        newAuthmodAddress: AztecAddress.ZERO,
      }

      expect(() => service.validateInstallArgs(args)).toThrow("newAuthmodAddress cannot be zero")
    })
  })
})
