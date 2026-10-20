import { describe, expect, it } from "vitest"
import {
  decodeAbiParameters,
  decodeFunctionData,
  erc20Abi,
  recoverAddress,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  StakeEscrowFactoryAbi,
  finishEscrowArgs,
  predictStakeEscrowAddressLocally,
  unstakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { OxideAccountAbi } from "@oxide/l1-contracts"
import {
  QUEUE_NONCE_KEY,
  encodeFinishRun,
  exitQueueAbi,
  queueFinisherAbi,
  signStakingUserOp,
  unstakeCalls,
  type UnstakeDeployment,
} from "../../src/oxide/unstake.js"

const deployment: UnstakeDeployment = {
  stakeEscrowFactory: "0x1000000000000000000000000000000000000001",
  stakeVault: "0x1000000000000000000000000000000000000002",
  operationExecutor: "0x1000000000000000000000000000000000000003",
  dai: "0x1000000000000000000000000000000000000004",
  accountFactory: "0x1000000000000000000000000000000000000005",
  stakeExitQueue: "0x1000000000000000000000000000000000000006",
  ruleAllocator: "0x1000000000000000000000000000000000000007",
}
const account: Address = "0x2000000000000000000000000000000000000001"
const COMMITMENT: Hex = `0x${"0".repeat(63)}9`
const RECOVERY: Hex = `0x${"0".repeat(61)}abc`
const nonce = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`

const finish = (n: number) =>
  finishEscrowArgs({
    recipientCommitment: COMMITMENT,
    recoveryCommitment: RECOVERY,
    maxTip: 5n,
    nonce: nonce(n),
  })

describe("unstakeCalls", () => {
  it("moves the now shares, queues each tranche to its finish escrow, starts an exit, and binds to the leg last", () => {
    const leg = predictStakeEscrowAddressLocally(
      deployment.stakeEscrowFactory,
      unstakeEscrowArgs({
        receiver: account,
        recipientCommitment: COMMITMENT,
        minDai: 1n,
        recoveryCommitment: RECOVERY,
        relayerTip: 1n,
        nonce: nonce(1),
      }),
    )
    const tranches = [
      { shares: 30n, finish: finish(2) },
      { shares: 70n, finish: finish(3) },
    ]
    const calls = unstakeCalls(deployment, { leg, nowShares: 10n, tranches })

    expect(calls.map((c) => c.target)).toEqual([
      deployment.stakeVault,
      deployment.stakeVault,
      deployment.stakeExitQueue,
      deployment.stakeEscrowFactory,
      deployment.stakeExitQueue,
      deployment.stakeEscrowFactory,
      deployment.ruleAllocator,
      deployment.stakeEscrowFactory,
    ])
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[0]!.data }).args).toEqual([leg, 10n])
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[1]!.data }).args).toEqual([
      deployment.stakeExitQueue,
      100n,
    ])
    const firstRequest = decodeFunctionData({ abi: exitQueueAbi, data: calls[2]!.data })
    expect(firstRequest.args).toEqual([
      30n,
      predictStakeEscrowAddressLocally(deployment.stakeEscrowFactory, finish(2)),
    ])
    expect(
      decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: calls[3]!.data }).functionName,
    ).toBe("registerFinish")
    const last = decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: calls[7]!.data })
    expect(last.functionName).toBe("confirmLeg")
    expect(last.args).toEqual([leg])
  })

  it("only binds when nothing moves now and nothing queues", () => {
    const calls = unstakeCalls(
      { ...deployment, ruleAllocator: undefined },
      { leg: account, nowShares: 0n, tranches: [] },
    )
    expect(calls).toHaveLength(1)
  })
})

describe("signStakingUserOp", () => {
  const bootstrap = privateKeyToAccount(`0x${"11".repeat(32)}`)
  const hash: Hex = `0x${"ab".repeat(32)}`
  const client = (code: Hex | undefined) =>
    ({
      getCode: async () => code,
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "getNonce" ? (QUEUE_NONCE_KEY << 64n) + 3n : hash,
    } as never)

  it("signs a zero-fee UserOp with the bootstrap key and deploys the account on its first use", async () => {
    const calls = [{ target: deployment.stakeVault, value: 0n, data: "0x" as Hex }]
    const op = await signStakingUserOp(client(undefined), {
      account,
      accountFactory: deployment.accountFactory,
      bootstrap,
      calls,
      nonceKey: QUEUE_NONCE_KEY,
    })
    expect(op.gasFees).toBe(`0x${"0".repeat(64)}`)
    expect(op.nonce).toBe((QUEUE_NONCE_KEY << 64n) + 3n)
    expect(op.initCode.startsWith(deployment.accountFactory.toLowerCase())).toBe(true)
    expect(await recoverAddress({ hash, signature: op.signature })).toBe(bootstrap.address)
    const execute = decodeFunctionData({ abi: OxideAccountAbi, data: op.callData })
    expect(execute.functionName).toBe("execute")
    const [batch] = decodeAbiParameters(
      [
        {
          type: "tuple[]",
          components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }],
        },
      ],
      (execute.args as [Hex, Hex])[1],
    )
    expect(batch).toHaveLength(1)
  })

  it("keeps a retry's nonce and skips the deploy once the account has code", async () => {
    const op = await signStakingUserOp(client("0x6000"), {
      account,
      accountFactory: deployment.accountFactory,
      bootstrap,
      calls: [],
      nonceKey: 0n,
      nonce: 7n,
    })
    expect(op.nonce).toBe(7n)
    expect(op.initCode).toBe("0x")
  })
})

describe("encodeFinishRun", () => {
  it("releases, pays up to ten requests and runs each finish escrow", () => {
    const data = encodeFinishRun(
      [{ providerId: 51n, stakeIndexes: [0n], assets: 9n }],
      [finish(2), finish(3)],
    )
    const decoded = decodeFunctionData({ abi: queueFinisherAbi, data })
    const [releases, count, runs] = decoded.args as [unknown[], bigint, Hex[]]
    expect(releases).toHaveLength(1)
    expect(count).toBe(10n)
    expect(
      runs.map((run) => decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: run }).functionName),
    ).toEqual(["deployAndExecute", "deployAndExecute"])
  })
})
