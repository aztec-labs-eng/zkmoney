import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"

const EXPECTED_SIPA = "0x" + "88".repeat(20)
vi.mock("../../../src/core/services/deposits/sipa", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeStealthRecipientHash: vi.fn(async () => new Fr(8)),
  deriveRecoveryAddress: vi.fn(() => EthAddress.fromString("0x" + "99".repeat(20))),
  computeSIPAAddress: vi.fn(() => EthAddress.fromString(EXPECTED_SIPA)),
}))

import { computeSIPAAddress } from "../../../src/core/services/deposits/sipa"
import { deriveRefundableSipaSources } from "../../../src/core/services/deposits/refundableSipaDiscovery"
import { deriveStealthKey } from "../../../src/oxide/oxideAccountKeys"

const RECIPIENT = AztecAddress.fromStringUnsafe("0x" + "00".repeat(30) + "1234")
const SIPA_FACTORY = EthAddress.fromString("0x" + "11".repeat(20))
const IMPLEMENTATION = EthAddress.fromString("0x" + "22".repeat(20))
const POOL = EthAddress.fromString("0x" + "33".repeat(20))
const FEE_STORE = EthAddress.fromString("0x" + "44".repeat(20))
const STEALTH_KEY = deriveStealthKey(new Fr(5)).publicKey

const tuple = (over: Record<string, unknown> = {}) => ({
  version: "v5",
  gitSha: "test",
  timestamp: "2026-01-01T00:00:00Z",
  portal: "0x" + "55".repeat(20),
  token: "0x" + "66".repeat(20),
  l2Token: "0x" + "77".repeat(32),
  enclaveUrl: "https://enclave.invalid",
  pcr0: "",
  rollupVersion: "5",
  sipaFactory: SIPA_FACTORY.toString(),
  pool: POOL.toString(),
  depositFeeStore: FEE_STORE.toString(),
  depositSIPAImplementation: IMPLEMENTATION.toString(),
  ...over,
})

describe("deriveRefundableSipaSources", () => {
  it("reconstructs and deduplicates note-owned SIPAs without wallet records", async () => {
    const secret = new Fr(99)

    const sources = await deriveRefundableSipaSources({
      notes: [
        { messageSecret: secret.toString(), resweepable: true },
        { messageSecret: secret.toString(), resweepable: true },
      ],
      recipientL2Address: RECIPIENT.toString(),
      stealthPublicKey: STEALTH_KEY,
      tuple: tuple() as never,
    })

    expect(sources).toEqual([
      {
        sipaAddress: EXPECTED_SIPA,
        recipientL2Address: RECIPIENT.toString(),
        messageSecret: secret.toString(),
        origin: "broadcaster-note",
      },
    ])
  })

  it("derives against the tuple's own implementation, never a version pointer", async () => {
    vi.mocked(computeSIPAAddress).mockClear()
    const historic = EthAddress.fromString("0x" + "ab".repeat(20))

    await deriveRefundableSipaSources({
      notes: [{ messageSecret: new Fr(99).toString(), resweepable: true }],
      recipientL2Address: RECIPIENT.toString(),
      stealthPublicKey: STEALTH_KEY,
      tuple: tuple({ depositSIPAImplementation: historic.toString() }) as never,
    })

    expect(vi.mocked(computeSIPAAddress).mock.calls[0]![0]!.implementation.toString()).toBe(
      historic.toString(),
    )
  })

  it("fails closed when the deployment tuple cannot derive a SIPA", async () => {
    await expect(
      deriveRefundableSipaSources({
        notes: [{ messageSecret: new Fr(1).toString(), resweepable: true }],
        recipientL2Address: RECIPIENT.toString(),
        stealthPublicKey: STEALTH_KEY,
        tuple: tuple({ rollupVersion: "" }) as never,
      }),
    ).rejects.toThrow(/lacks sipaFactory/)
  })

  it("fails closed on a tuple that publishes no deposit implementation", async () => {
    await expect(
      deriveRefundableSipaSources({
        notes: [{ messageSecret: new Fr(1).toString(), resweepable: true }],
        recipientL2Address: RECIPIENT.toString(),
        stealthPublicKey: STEALTH_KEY,
        tuple: tuple({ depositSIPAImplementation: undefined }) as never,
      }),
    ).rejects.toThrow(/no depositSIPAImplementation/)
  })

  it("fails closed on a zero deposit implementation", async () => {
    await expect(
      deriveRefundableSipaSources({
        notes: [{ messageSecret: new Fr(1).toString(), resweepable: true }],
        recipientL2Address: RECIPIENT.toString(),
        stealthPublicKey: STEALTH_KEY,
        tuple: tuple({ depositSIPAImplementation: "0x" + "00".repeat(20) }) as never,
      }),
    ).rejects.toThrow(/no depositSIPAImplementation/)
  })
})
