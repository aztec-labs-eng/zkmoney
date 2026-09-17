import { beforeEach, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { decodeFunctionData } from "viem"
import { PoolAbi, SwapRoute, predictSwapEscrowAddressLocally } from "@oxide/l1-contracts"
import { L1OperationConditionKind } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { unpackFieldsToBytes } from "@oxide/oxide-lib/field_bytes.js"
import type { OxideEnvTuple } from "@obsidion/core/types"

const f = vi.hoisted(() => ({ calls: [] as { method: string; args: any[] }[], register: vi.fn() }))
vi.mock("@obsidion/contracts", async () => ({
  ...(await vi.importActual<typeof import("@obsidion/contracts")>("@obsidion/contracts")),
  getSipaBroadcasterArtifact: async () => ({}),
  ensureContractRegisteredInPXE: (...args: unknown[]) => f.register(...args),
  SIPABroadcasterContract: {
    at: () => ({
      methods: new Proxy(
        {},
        {
          get:
            (_target, method: string) =>
            (...args: any[]) => {
              const call = { method, args }
              f.calls.push(call)
              return call
            },
        },
      ),
    }),
  },
}))
import { withdrawalBroadcasts } from "../../src/services/withdrawalBroadcasts.js"

const token = AztecAddress.fromBigIntUnsafe(10n)
const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
const tuple = {
  l2Token: token.toString(),
  portal: `0x${"11".repeat(20)}`,
  pool: `0x${"22".repeat(20)}`,
  token: `0x${"33".repeat(20)}`,
  withdrawalSubsidyManager: `0x${"44".repeat(20)}`,
  l2SipaBroadcaster: AztecAddress.fromBigIntUnsafe(11n).toString(),
  swapEscrowFactory: `0x${"55".repeat(20)}`,
  withdrawalProtocol: "l1-operation",
} as OxideEnvTuple
const wallet = { pxe: {}, node: {} } as never
const service = { getOxideClient: () => null, getArtifactForInstance: async () => ({}) } as never
beforeEach(() => {
  f.calls.length = 0
  f.register.mockClear()
})

it("refuses an unknown source instead of silently emitting a legacy burn", async () => {
  await expect(withdrawalBroadcasts(wallet, service, token, recipient)).rejects.toThrow(
    "source deployment tuple",
  )
  expect(f.register).not.toHaveBeenCalled()
})

it("retains the legacy shape only for an explicit known source", async () => {
  const legacy = {} as never
  expect(
    await withdrawalBroadcasts(
      wallet,
      service,
      token,
      recipient,
      { tuple: { ...tuple, withdrawalProtocol: undefined } },
      [legacy],
    ),
  ).toEqual([legacy])
  expect(f.register).not.toHaveBeenCalled()
})

it("broadcasts the exact pool, portal and subsidy manager with a plain burn", async () => {
  const calls = await withdrawalBroadcasts(wallet, service, token, recipient, { tuple })
  expect(calls).toHaveLength(1)
  const call = f.calls[0]!
  expect(call.method).toBe("broadcast_l1_operation_2k")
  expect(call.args[0].toString()).toBe(tuple.pool)
  expect(call.args[1].toString()).toBe(tuple.token)
  const decoded = decodeFunctionData({
    abi: PoolAbi,
    data: `0x${unpackFieldsToBytes(call.args[2], call.args[3]).toString("hex")}`,
  })
  expect(decoded).toMatchObject({
    functionName: "processWithdrawals",
    args: [tuple.portal, tuple.withdrawalSubsidyManager, []],
  })
  expect(call.args[4].kind).toBe(L1OperationConditionKind.MessageInOutbox)
})

it("derives the swap and withdrawal together in one paired call", async () => {
  const swap = {
    route: SwapRoute.USDT,
    recipient: recipient.toString(),
    recoveryAddress: recipient.toString(),
    relayerTip: 1n,
    nonce: `0x${"77".repeat(32)}` as const,
  }
  const escrow = EthAddress.fromString(
    predictSwapEscrowAddressLocally(tuple.swapEscrowFactory as `0x${string}`, swap),
  )
  expect(await withdrawalBroadcasts(wallet, service, token, escrow, { tuple, swap })).toHaveLength(
    1,
  )
  const call = f.calls[0]!
  expect(call.method).toBe("broadcast_l1_operation_pair_2k")
  expect(call.args[0].map((a: EthAddress) => a.toString())).toEqual([
    tuple.pool,
    tuple.swapEscrowFactory,
  ])
  expect(call.args[4].map((condition: { kind: number }) => condition.kind)).toEqual([
    L1OperationConditionKind.MessageInOutbox,
    L1OperationConditionKind.Balance,
  ])
  expect(call.args[4][1].recipient.equals(escrow)).toBe(true)
})

it("refuses a mismatched token, swap recipient or old unsigned-call override before registration", async () => {
  await expect(
    withdrawalBroadcasts(wallet, service, AztecAddress.fromBigIntUnsafe(12n), recipient, { tuple }),
  ).rejects.toThrow("source deployment")
  await expect(
    withdrawalBroadcasts(wallet, service, token, recipient, { tuple }, [{} as never]),
  ).rejects.toThrow("structured swap")
  await expect(
    withdrawalBroadcasts(wallet, service, token, recipient, {
      tuple,
      swap: {
        route: SwapRoute.USDT,
        recipient: recipient.toString(),
        recoveryAddress: recipient.toString(),
        relayerTip: 1n,
        nonce: `0x${"77".repeat(32)}`,
      },
    }),
  ).rejects.toThrow("swap escrow differs")
  expect(f.register).not.toHaveBeenCalled()
})
