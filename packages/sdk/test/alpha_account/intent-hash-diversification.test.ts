/**
 * Unit tests for the `intent_hashes` array the alpha account entrypoint builds.
 *
 * The entrypoint pads the real per-authwit request hashes up to a fixed length.
 * The first free padding slot carries a fresh random value so the per-intent
 * marker the account writes on chain lands at a different storage slot on every
 * build — a publicly-reverting tx then leaves the prior marker behind without
 * wedging a retry of the same intent set.
 *
 * These tests run with no PXE/node: `createTxExecutionRequest` is pure
 * construction + hashing, so we drive it with a stub auth provider and read the
 * intent capsule back out of the built request. The capsule carries
 * `[appEncodedCallsHash, ...intentHashes]`, which is exactly the array fed to
 * the marker slot, the membership check, and the signed payload hash.
 *
 * ABI-argument coverage is delegated to the real-execution test: a wrong
 * `intent_hashes` ABI array fails the on-chain membership / slot read, so a
 * green proving run is the strongest guard that the ABI arg matches the capsule.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DomainSeparator } from "@aztec/constants"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ObsidionAccountEntrypoint } from "../../src/obsidion/alpha/account/ObsidionAccountEntrypoint.js"
import { StubAlphaAuthProvider } from "../../src/obsidion/alpha/auth/StubAlphaAuthProvider.js"
import { CAPSULE_SLOT, MAX_WITNESS_LEN } from "../../src/utils/constants.js"
import { logger } from "../../src/utils/logger.js"

const INTENT_HASHES_LEN = 4

function makeEntrypoint(): ObsidionAccountEntrypoint {
  const address = AztecAddress.fromBigIntUnsafe(0x1234n)
  return new ObsidionAccountEntrypoint(address, new StubAlphaAuthProvider())
}

function makeAuthwit(requestHash: Fr): AuthWitness {
  return new AuthWitness(requestHash, new Array(MAX_WITNESS_LEN).fill(Fr.ZERO))
}

async function makeCall(): Promise<FunctionCall> {
  const target = AztecAddress.fromBigIntUnsafe(0xcafen)
  const selector = await FunctionSelector.fromSignature(
    "transfer_private_to_private((Field),(Field),u128,Field)",
  )
  return FunctionCall.from({
    name: "transfer_private_to_private",
    args: [AztecAddress.fromBigIntUnsafe(0xbeefn).toField(), target.toField(), new Fr(100n), Fr.ZERO],
    selector,
    type: FunctionType.PRIVATE,
    hideMsgSender: false,
    isStatic: false,
    to: target,
    returnTypes: [],
  })
}

async function buildRequest(entrypoint: ObsidionAccountEntrypoint, authWitnesses: AuthWitness[]) {
  const exec = new ExecutionPayload([await makeCall()], authWitnesses, [], [])
  const options = {
    isSetup: false,
    cancellable: false,
    txNonce: Fr.random(),
    feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
  }
  return entrypoint.createTxExecutionRequest(exec, GasSettings.empty(), {} as any, options as any)
}

/** Returns the intent capsule's `[appEncodedCallsHash, ...intentHashes]`, or undefined. */
function intentCapsuleData(request: {
  capsules: { storageSlot: Fr; data: Fr[] }[]
}): Fr[] | undefined {
  const slot = new Fr(CAPSULE_SLOT)
  return request.capsules.find((c) => c.storageSlot.equals(slot))?.data
}

function intentHashesOf(request: { capsules: { storageSlot: Fr; data: Fr[] }[] }): Fr[] {
  const data = intentCapsuleData(request)
  if (!data) throw new Error("no intent capsule on request")
  return data.slice(1, 1 + INTENT_HASHES_LEN)
}

describe("intent_hashes padding diversification", () => {
  afterEach(() => vi.restoreAllMocks())

  it("puts the real hash first, a non-zero diversifier in the first free slot, zeros after (1 authwit)", async () => {
    const ep = makeEntrypoint()
    const h0 = Fr.random()
    const ih = intentHashesOf(await buildRequest(ep, [makeAuthwit(h0)]))

    expect(ih.length).toBe(INTENT_HASHES_LEN)
    expect(ih[0].equals(h0)).toBe(true)
    expect(ih[1].equals(Fr.ZERO)).toBe(false)
    expect(ih[2].equals(Fr.ZERO)).toBe(true)
    expect(ih[3].equals(Fr.ZERO)).toBe(true)
  })

  it("produces a different diversifier on each build but the same real hash", async () => {
    const ep = makeEntrypoint()
    const h0 = Fr.random()
    const a = intentHashesOf(await buildRequest(ep, [makeAuthwit(h0)]))
    const b = intentHashesOf(await buildRequest(ep, [makeAuthwit(h0)]))

    expect(a[0].equals(b[0])).toBe(true)
    expect(a[1].equals(b[1])).toBe(false)
  })

  it("keeps both real hashes and diversifies the next slot (2 authwits)", async () => {
    const ep = makeEntrypoint()
    const h0 = Fr.random()
    const h1 = Fr.random()
    const ih = intentHashesOf(await buildRequest(ep, [makeAuthwit(h0), makeAuthwit(h1)]))

    expect(ih[0].equals(h0)).toBe(true)
    expect(ih[1].equals(h1)).toBe(true)
    expect(ih[2].equals(Fr.ZERO)).toBe(false)
    expect(ih[3].equals(Fr.ZERO)).toBe(true)
  })

  it("preserves membership of every real authwit hash", async () => {
    const ep = makeEntrypoint()
    const hashes = [Fr.random(), Fr.random()]
    const ih = intentHashesOf(await buildRequest(ep, hashes.map(makeAuthwit)))

    for (const h of hashes) {
      expect(ih.some((entry) => entry.equals(h))).toBe(true)
    }
  })

  it("routes 0 authwits to the non-intent entrypoint with no intent capsule", async () => {
    const ep = makeEntrypoint()
    const request = await buildRequest(ep, [])
    expect(intentCapsuleData(request)).toBeUndefined()
  })

  it("keeps the capsule consistent with the signed payload hash", async () => {
    // payloadHash = poseidon2([appEncodedCallsHash, ...intentHashes], SIGNATURE_PAYLOAD),
    // and the capsule carries exactly [appEncodedCallsHash, ...intentHashes]. With the
    // stub provider the combined-payload authwitness's requestHash IS payloadHash, so
    // recomputing from the capsule must match — guarding capsule == signature.
    const ep = makeEntrypoint()
    const request = await buildRequest(ep, [makeAuthwit(Fr.random())])
    const data = intentCapsuleData(request)!

    const recomputed = await poseidon2HashWithSeparator(data, DomainSeparator.SIGNATURE_PAYLOAD)
    const combined = request.authWitnesses[request.authWitnesses.length - 1]
    expect(recomputed.equals(combined.requestHash)).toBe(true)
  })

  it("warns and disables diversification when there is no free slot (4 authwits)", async () => {
    const ep = makeEntrypoint()
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {})
    const hashes = [Fr.random(), Fr.random(), Fr.random(), Fr.random()]
    const ih = intentHashesOf(await buildRequest(ep, hashes.map(makeAuthwit)))

    expect(ih.length).toBe(INTENT_HASHES_LEN)
    hashes.forEach((h, i) => expect(ih[i].equals(h)).toBe(true))
    expect(warn).toHaveBeenCalledOnce()
  })

  it("throws when there are more authwits than intent slots (5 authwits)", async () => {
    const ep = makeEntrypoint()
    const hashes = [Fr.random(), Fr.random(), Fr.random(), Fr.random(), Fr.random()]
    await expect(buildRequest(ep, hashes.map(makeAuthwit))).rejects.toThrow(
      /Too many intent authwitnesses/,
    )
  })
})
