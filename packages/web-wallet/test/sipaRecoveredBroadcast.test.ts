import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { Network } from "@obsidion/core/constants"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@oxide/l1-contracts/deposit_tokens.js"
import { buildDepositIntent } from "@obsidion/sdk"
import type { SIPADepositRecord, SipaRecoverCandidate } from "@obsidion/front-core"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const USER = AztecAddress.fromStringUnsafe(`0x${"07".repeat(32)}`)
const IMPLEMENTATION = address("44")
const RECIPIENT_HASH = `0x${"0a".repeat(32)}` as Hex
const TUPLE = {
  l2Broadcaster: `0x${"0b".repeat(32)}`,
  l2Token: `0x${"0c".repeat(32)}`,
  sipaFactory: address("f0"),
  portal: address("90"),
  rollupVersion: "7",
  operationExecutor: address("e0"),
  depositSubsidy: address("5b"),
  token: MAINNET_DAI.toString(),
}

const h = vi.hoisted(() => ({
  broadcasts: [] as any[][],
  sendTx: vi.fn(),
}))

const interaction = (call: unknown) => ({ request: async () => ({ calls: [call] }) })

vi.mock("../src/config/env", async (original) => ({
  ...(await original<object>()),
  getConfig: () => ({ network: Network.MAINNET, l1ChainId: 1 }),
}))
vi.mock("../src/config/oxideTuple", async (original) => ({
  ...(await original<object>()),
  getOxideTuple: async () => TUPLE,
  l1PublicClient: () => ({ getCode: async () => "0x6080" }),
}))
vi.mock("../src/config/classArtifacts", () => ({
  getWebBroadcasterArtifact: async () => ({}),
  getWebOxideToken: async () => ({
    methods: { notify_sipa_recipient: (...args: unknown[]) => interaction({ notify: args }) },
  }),
}))
vi.mock("@obsidion/sdk", async (original) => {
  const broadcast = (...args: any[]) => interaction(h.broadcasts.push(args))
  const methods = new Proxy({}, { get: () => broadcast })
  return {
    ...(await original<object>()),
    BroadcasterContract: { at: () => ({ methods }) },
    buildClaimSponsorPayload: async () => ({}),
    claimFpcSponsoredFee: () => ({}),
  }
})
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<object>()),
  depositSipaImplementation: async () => IMPLEMENTATION,
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({
    fpcAddress: AztecAddress.ZERO,
    fpcArtifact: {},
    railId: 0,
    policy: {},
    subscribe: undefined,
  }),
  noteSubscribed: () => {},
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => ({}), getAuthProvider: async () => ({}) }),
}))

const { getSipaDepositGateway } = await import("../src/features/deposit/sipaGateway")

const { intentHash } = buildDepositIntent({
  implementation: IMPLEMENTATION,
  recipientCommitment: RECIPIENT_HASH,
})
const SIPA = address("22")
const record = {
  sipaAddress: SIPA,
  recipientL2Address: USER.toString(),
  messageSecret: "0x09",
  recipientHash: RECIPIENT_HASH,
} as SIPADepositRecord
const candidate: SipaRecoverCandidate = {
  protocol: "account",
  sipaFactory: TUPLE.sipaFactory,
  args: {
    implementation: IMPLEMENTATION,
    intentHash,
    recoveryCommitment: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 7n,
    resweepable: true,
  },
}
const wallet = {
  createObsidionAccount: async () => ({ getAddress: () => USER }),
  sendTx: h.sendTx,
}
const broadcast = (deployed = candidate) =>
  getSipaDepositGateway().broadcastRecoveredSipa(wallet as never, {} as never, record, deployed)

describe("broadcastRecoveredSipa", () => {
  beforeEach(() => {
    h.broadcasts.length = 0
    h.sendTx.mockReset()
  })

  it("sweeps DAI, USDC and USDT without the factory call", async () => {
    await broadcast()

    expect(h.sendTx).toHaveBeenCalledOnce()
    const tokens = h.broadcasts.map(([target, , , , condition]) => {
      expect(target.toString().toLowerCase()).toBe(TUPLE.depositSubsidy)
      expect(condition.recipient.toString()).toBe(SIPA)
      return condition.token.toString().toLowerCase()
    })
    expect(tokens).toEqual(
      [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map((t) => t.toString().toLowerCase()),
    )
  })

  it("refuses a SIPA from another deployment before it sends anything", async () => {
    await expect(broadcast({ ...candidate, sipaFactory: address("f1") })).rejects.toThrow(
      /another account or network version/,
    )
    expect(h.sendTx).not.toHaveBeenCalled()
  })
})
