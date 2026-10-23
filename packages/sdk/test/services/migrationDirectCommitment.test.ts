import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Address, PublicClient } from "viem"
import { SipaSelfResolver } from "../../src/services/sipaSelfResolve.js"
import { deriveSelfSipaSecret } from "../../src/services/sipaStealth.js"
import {
  migrationDirectCommitment,
  resolveMigrationDeposit,
  type MigrationDestinationContext,
} from "../../src/services/migrationDeposit.js"

const selfSipaKey = new Fr(789n)

function context() {
  const readContract = vi.fn(async (request: { functionName: string }) =>
    request.functionName === "predictSIPA" ? `0x${"22".repeat(20)}` : `0x${"11".repeat(20)}`,
  )
  const c = {
    client: { readContract } as unknown as PublicClient,
    selfResolver: new SipaSelfResolver({ stealthScalar: 123n, selfSipaKey }),
    recipient: AztecAddress.fromBigIntUnsafe(10n),
    recoveryAccount: `0x${"33".repeat(20)}` as Address,
    destination: {
      factory: `0x${"44".repeat(20)}`,
      forwardingTable: `0x${"55".repeat(20)}`,
      rollupVersion: 7n,
    },
  } as unknown as MigrationDestinationContext
  return { c, readContract }
}

it("is the recipient commitment of the DepositSIPA at the same coordinates, with its shared secret", async () => {
  const { c, readContract } = context()
  const direct = await migrationDirectCommitment(c, 20_000, 300_001)
  expect(readContract).not.toHaveBeenCalled()

  const sipa = await resolveMigrationDeposit(c, 20_000, 300_001)
  expect(direct.recipientCommitment).toBe(sipa.resolution.recipientHash.toString())
  expect(direct.sharedSecret).toBe(sipa.resolution.messageSecret.toBigInt())
  expect(direct.sharedSecret).toBe(deriveSelfSipaSecret(selfSipaKey, 20_000, 300_001).toBigInt())
  expect(direct.recipientCommitment).toMatch(/^0x[0-9a-f]{64}$/)
})

it("differs between coordinates", async () => {
  const { c } = context()
  const [a, b] = await Promise.all([
    migrationDirectCommitment(c, 20_000, 300_001),
    migrationDirectCommitment(c, 20_000, 300_002),
  ])
  expect(a.recipientCommitment).not.toBe(b.recipientCommitment)
})
