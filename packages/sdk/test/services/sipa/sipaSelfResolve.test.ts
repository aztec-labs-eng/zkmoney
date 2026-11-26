import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Address, PublicClient } from "viem"
import { SipaSelfResolver } from "../../../src/services/sipa/sipaSelfResolve.js"
import { deriveSharedSecret } from "../../../src/services/sipa/sipaStealth.js"

interface ReadRequest {
  address: Address
  functionName: string
  args?: readonly unknown[]
}

it("predicts the account SIPA on the deposit factory, committing to its recovery commitment", async () => {
  const resolver = new SipaSelfResolver({ stealthScalar: 123n, selfSipaKey: new Fr(789n) })
  const sipaFactory = `0x${"44".repeat(20)}` as Address
  const implementation = `0x${"11".repeat(20)}` as Address
  const predicted = `0x${"22".repeat(20)}` as Address
  const readContract = vi.fn(async (request: ReadRequest) =>
    request.functionName === "predictSIPA" ? predicted : implementation,
  )
  const result = await resolver.resolveAddress({
    user: AztecAddress.fromBigIntUnsafe(10n),
    recoveryAccount: `0x${"33".repeat(20)}`,
    day: 123,
    nonce: 4,
    publicClient: { readContract } as unknown as PublicClient,
    sipaFactory,
  })
  expect(result.sipaAddress).toBe(predicted)
  const recoveryCommitment = result.resolution.recoveryCommitment.toString()
  expect(result.sipaArgs).toEqual({
    implementation,
    intentHash: result.intent.intentHash,
    recoveryCommitment,
    resweepable: true,
  })
  expect(
    readContract.mock.calls.map(([request]) => [request.address, request.functionName]),
  ).toEqual([
    [sipaFactory, "IMPLEMENTATION"],
    [sipaFactory, "predictSIPA"],
  ])
  const call = readContract.mock.calls[1]![0]
  expect(call.args).toEqual([result.intent.intentHash, recoveryCommitment, true])
})

it("replays the salt an address was derived with before the self key, in place of the key's", async () => {
  const resolver = new SipaSelfResolver({ stealthScalar: 123n, selfSipaKey: new Fr(789n) })
  const user = AztecAddress.fromBigIntUnsafe(10n)
  const recovery = EthAddress.fromString(`0x${"33".repeat(20)}`)
  // The ECDH salt the wallet derived against the resolver's registry key.
  const earlier = deriveSharedSecret(resolver.userPublicKey, 456n, 123, 4)
  const replayed = await resolver.resolve(user, 123, 4, recovery, earlier)
  expect(replayed.messageSecret.equals(earlier)).toBe(true)
  const own = await resolver.resolve(user, 123, 4, recovery)
  expect(replayed.recipientHash.equals(own.recipientHash)).toBe(false)
})
