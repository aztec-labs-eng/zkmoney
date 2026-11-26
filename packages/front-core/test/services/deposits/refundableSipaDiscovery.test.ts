// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import { computeSIPAAddress } from "@oxide/oxide-lib/sipa_address.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { deriveRefundableSipaSources } from "../../../src/core/services/deposits/refundableSipaDiscovery"
import { computeStealthRecipientHash } from "../../../src/core/services/deposits/sipa"

const RECIPIENT = AztecAddress.fromStringUnsafe("0x" + "00".repeat(30) + "1234")
const DEPOSIT_FACTORY = EthAddress.fromString("0x" + "11".repeat(20))
const DEPOSIT_IMPL = EthAddress.fromString("0x" + "22".repeat(20))
const REGISTRATION_FACTORY = EthAddress.fromString("0x" + "12".repeat(20))
const REGISTRATION_IMPL = EthAddress.fromString("0x" + "33".repeat(20))
const RECOVERY_ACCOUNT = EthAddress.fromString("0x" + "cd".repeat(20))
const ZERO = "0x" + "00".repeat(20)

const tuple = (over: Record<string, unknown> = {}) => ({
  version: "v6",
  gitSha: "test",
  timestamp: "2026-01-01T00:00:00Z",
  portal: "0x" + "55".repeat(20),
  token: "0x" + "66".repeat(20),
  l2Token: "0x" + "77".repeat(32),
  enclaveUrl: "https://enclave.invalid",
  pcr0: "",
  rollupVersion: "5",
  sipaRecoveryProtocol: "account",
  depositSIPAFactory: DEPOSIT_FACTORY.toString(),
  depositSIPAImplementation: DEPOSIT_IMPL.toString(),
  registrationSIPAFactory: REGISTRATION_FACTORY.toString(),
  registrationSIPAImplementation: REGISTRATION_IMPL.toString(),
  ...over,
})

const derive = (
  events: object[],
  over: Record<string, unknown> = {},
  recoveryAccount: string | null = RECOVERY_ACCOUNT.toString(),
) =>
  deriveRefundableSipaSources({
    events: events as never,
    recipientL2Address: RECIPIENT.toString(),
    tuple: tuple(over) as never,
    recoveryAccount: recoveryAccount ?? undefined,
  })

/** The address the factory gives the SIPA of `secret` for `intentHash`. */
const address = (
  factory: EthAddress,
  implementation: EthAddress,
  secret: Fr,
  intentHash: Buffer,
  resweepable: boolean,
) =>
  computeSIPAAddress({
    sipaFactory: factory,
    implementation,
    intentHash,
    recoveryCommitment: deriveRecoveryCommitment(secret, RECOVERY_ACCOUNT),
    resweepable,
  }).toString()

const depositHash = async (secret: Fr) =>
  keccak256((await computeStealthRecipientHash(secret, RECIPIENT)).toBuffer())

describe("deriveRefundableSipaSources", () => {
  it("derives each deposit event's SIPA on the deposit factory, once per address", async () => {
    const secret = new Fr(99)
    const event = { messageSecret: secret.toString(), resweepable: true }

    const sources = await derive([event, event])

    expect(sources).toEqual([
      {
        sipaAddress: address(
          DEPOSIT_FACTORY,
          DEPOSIT_IMPL,
          secret,
          await depositHash(secret),
          true,
        ),
        recipientL2Address: RECIPIENT.toString(),
        messageSecret: secret.toString(),
        recipientCommitment: (await computeStealthRecipientHash(secret, RECIPIENT)).toString(),
      },
    ])
  })

  it.each([
    ["another recovery protocol", { sipaRecoveryProtocol: "legacy-eoa" }, /recovery protocol/],
    ["no deposit factory", { depositSIPAFactory: undefined }, /no deposit SIPA factory/],
    ["no deposit implementation", { depositSIPAImplementation: undefined }, /no deposit SIPA/],
    ["a zero deposit implementation", { depositSIPAImplementation: ZERO }, /no deposit SIPA/],
  ])("fails closed on a tuple with %s", async (_, over, refusal) => {
    await expect(
      derive([{ messageSecret: new Fr(1).toString(), resweepable: true }], over),
    ).rejects.toThrow(refusal)
  })

  it("fails closed without the owner's recovery account", async () => {
    await expect(
      derive([{ messageSecret: new Fr(1).toString(), resweepable: true }], {}, null),
    ).rejects.toThrow(/recovery account/)
  })

  describe("a SIPA announced with another intent", () => {
    const secret = new Fr(7)
    const intentHash = "0x" + "e1".repeat(32)
    const carried = Buffer.from(intentHash.slice(2), "hex")

    it("derives a registration SIPA on the registration factory from the carried intent hash", async () => {
      const sources = await derive([
        { messageSecret: secret.toString(), resweepable: false, intentHash },
      ])
      expect(sources.map((s) => s.sipaAddress)).toEqual([
        address(REGISTRATION_FACTORY, REGISTRATION_IMPL, secret, carried, false),
      ])
    })

    it("reads a zero intent hash as a deposit", async () => {
      const sources = await derive([
        { messageSecret: secret.toString(), resweepable: false, intentHash: "0x0" },
      ])
      expect(sources.map((s) => s.sipaAddress)).toEqual([
        address(DEPOSIT_FACTORY, DEPOSIT_IMPL, secret, await depositHash(secret), false),
      ])
    })

    it("keeps one salt's SIPAs apart when their intent or resweepability differs", async () => {
      const sources = await derive([
        { messageSecret: secret.toString(), resweepable: false },
        { messageSecret: secret.toString(), resweepable: true },
        { messageSecret: secret.toString(), resweepable: false, intentHash },
      ])
      expect(new Set(sources.map((s) => s.sipaAddress)).size).toBe(3)
    })

    it("fails closed when the tuple names no registration factory", async () => {
      await expect(
        derive([{ messageSecret: secret.toString(), resweepable: false, intentHash }], {
          registrationSIPAFactory: ZERO,
        }),
      ).rejects.toThrow(/no registration SIPA factory/)
    })
  })
})
