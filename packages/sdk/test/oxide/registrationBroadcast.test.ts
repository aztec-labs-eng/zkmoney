/**
 * `encodeRegistrationBroadcast` packs the registration sweep payload into the field array
 * `SIPABroadcaster.broadcast_registration_sipa` carries. The relayer reverses it with oxide's OWN
 * `unpackRegistrationPayload` + `decodeRegistrationSweepPayload`, so this round-trips through those
 * exact decoders: if the client and relayer ever drift, the abi encoding is the single seam and this
 * fails. Pure — no sandbox.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { decodeRegistrationSweepPayload } from "@oxide/l1-contracts"
import { unpackRegistrationPayload } from "@oxide/oxide-lib/registration_broadcast.js"
import { REGISTRATION_SWEEP_PAYLOAD_FIELDS } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { Hex } from "viem"

// Import from the module, not the barrel: the sdk index pulls the withdrawal/refund graph (compiled
// Noir circuit artifacts) that this pure codec test has no need for.
import {
  EMPTY_FEE_WAIVER,
  encodeRegistrationBroadcast,
  type SweepSigStruct,
} from "../../src/services/sipaClaim.js"

const sig = (byte: number): Hex => `0x${byte.toString(16).padStart(2, "0").repeat(65)}`

const sipaArgs = {
  // A valid BN254 field element (top byte < 0x30), as any real recipient commitment is.
  recipientCommitment: `0x${"2a".repeat(32)}` as Hex,
  recoveryAddress: `0x${"11".repeat(20)}` as const,
  rollupVersion: 7n,
  depositPool: `0x${"22".repeat(20)}` as const,
  depositFeeStore: `0x${"33".repeat(20)}` as const,
  resweepable: false,
  registration: `0x${"cd".repeat(32)}` as Hex,
}

const registrationData = `0x${"de".repeat(256)}` as Hex // a full abi-encoded record's worth
const consentSig = sig(0xaa)
const domainAuth: SweepSigStruct = { nonce: 42n, deadline: 99n, signature: sig(0xbb) }
// The note-delivery pair: both valid BN254 field elements (top byte < 0x30).
const recipient = `0x${"05".repeat(32)}` as Hex
const sharedSecretSalt = `0x${"07".repeat(32)}` as Hex

describe("encodeRegistrationBroadcast", () => {
  it.each([
    ["paid registration", { nonce: 0n, deadline: 0n, signature: "0x" } as SweepSigStruct],
    ["free name waiver", { nonce: 5n, deadline: 123n, signature: sig(0xcc) } as SweepSigStruct],
  ])("round-trips the sweep payload through the relayer's decoders (%s)", (_label, feeWaiver) => {
    const call = encodeRegistrationBroadcast({
      recipient,
      sharedSecretSalt,
      sipaArgs,
      registrationData,
      consentSig,
      domainAuth,
      feeWaiver,
    })

    // The field array is the fixed size the Noir broadcast argument declares.
    expect(call.payloadFields).toHaveLength(REGISTRATION_SWEEP_PAYLOAD_FIELDS)

    // The note-delivery pair the contract recomputes the recipient commitment from.
    expect(call.recipient.toString()).toBe(recipient)
    expect(call.sharedSecretSalt.equals(Fr.fromString(sharedSecretSalt))).toBe(true)
    // The registration commitment splits into two big-endian u128 limbs that recombine to the bytes32.
    expect((call.registrationHi << 128n) | call.registrationLo).toBe(BigInt(sipaArgs.registration))
    expect(call.registrationHi).toBeLessThan(1n << 128n)
    expect(call.registrationLo).toBeLessThan(1n << 128n)

    // Metadata mirrors the SIPA's own deploy args, byte for byte.
    expect(call.recoveryAddress.toString().toLowerCase()).toBe(sipaArgs.recoveryAddress)
    expect(call.depositPool.toString().toLowerCase()).toBe(sipaArgs.depositPool)
    expect(call.depositFeeStore.toString().toLowerCase()).toBe(sipaArgs.depositFeeStore)
    expect(call.resweepable).toBe(false)

    // The relayer's exact reverse: unpack the fields, then decode the four sweep arguments.
    const blob = unpackRegistrationPayload(call.payloadBytesLen, call.payloadFields)
    const decoded = decodeRegistrationSweepPayload(`0x${blob.toString("hex")}`)
    expect(decoded.registrationData).toBe(registrationData)
    expect(decoded.consentSig).toBe(consentSig)
    expect(decoded.domainAuth.nonce).toBe(domainAuth.nonce)
    expect(decoded.domainAuth.deadline).toBe(domainAuth.deadline)
    expect(decoded.domainAuth.signature).toBe(domainAuth.signature)
    expect(decoded.feeWaiver.nonce).toBe(feeWaiver.nonce)
    expect(decoded.feeWaiver.signature).toBe(feeWaiver.signature)
  })

  it("rejects a payload past the field capacity", () => {
    // A registrationData far larger than any real record overflows the fixed field array.
    const huge = `0x${"ee".repeat(REGISTRATION_SWEEP_PAYLOAD_FIELDS * 31 + 100)}` as Hex
    expect(() =>
      encodeRegistrationBroadcast({
        recipient,
        sharedSecretSalt,
        sipaArgs,
        registrationData: huge,
        consentSig,
        domainAuth,
        feeWaiver: EMPTY_FEE_WAIVER,
      }),
    ).toThrow(/max/)
  })
})
