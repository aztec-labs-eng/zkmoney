// A direct DAI withdrawal sent as the messages it was planned in: how many one sponsored transaction
// carries, the terms they settle on, what is refused before the account is asked to sign, and the one
// call that asks for every release.
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract, NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { MAX_L1_OPERATIONS_PER_BATCH } from "@obsidion/app-client/broadcaster_calls.js"
import {
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import { L1_OPERATION_CALLDATA_FIELDS_2K, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { type Operation, withdrawalsOfOperation } from "@oxide/oxide-client/l2_operations.js"
import { packBytesToFields } from "@oxide/oxide-lib/field_bytes.js"
import { ZERO_K1_NOTE_SIGNATURE } from "@oxide/oxide-lib/types.js"
import { getAddress, type Hex } from "viem"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import {
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  buildClaimFpcPolicy,
  type ClaimFpcPolicy,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { CLAIM_FPC_BATCH_CAPS } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import { deriveClaimFpcGasBudgets } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasBudgets.js"
import {
  operationBatchMarginal,
  worstWithdrawBatchMarginal,
} from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import { CLAIM_FPC_GAS_TABLE } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasTable.js"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWallet, TxHashCallback } from "../../../src/obsidion/ObsidionWallet.js"
import { withdrawalRecoveryChunks } from "../../../src/oxide/withdrawal/plainWithdrawal.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import type {
  WithdrawalOptions,
  WithdrawalSettlement,
} from "../../../src/services/withdrawal/plainWithdrawal.js"
import {
  WithdrawalCapacityError,
  WithdrawalPayoutError,
  planSettledWithdrawal,
  sponsoredWithdrawalCapacity,
  type WithdrawalMessage,
} from "../../../src/services/withdrawal/sponsoredWithdrawal.js"
import { PORTAL } from "../../utils/burnEvents.js"
import { attestingSigner, burningWallet, callOf } from "../../utils/burningWallet.js"

const FEE = 7n
const BROADCASTER = AztecAddress.fromNumberUnsafe(11)
const RECIPIENT = EthAddress.fromString(`0x${"66".repeat(20)}`)
const tuple = {
  l2Token: PORTAL.l2Token.toString(),
  portal: getAddress(PORTAL.l1Portal.toString()),
  token: getAddress(`0x${"33".repeat(20)}`),
  plainWithdrawalExecutor: getAddress(`0x${"44".repeat(20)}`),
  l2Broadcaster: BROADCASTER.toString(),
  stablecoinWithdrawalExecutor: getAddress(`0x${"5c".repeat(20)}`),
  stablecoinWithdrawalSubsidy: getAddress(`0x${"5d".repeat(20)}`),
} as OxideEnvTuple
/** An L1 whose stablecoin executor takes `FEE` and pays the portal's token. */
const l1 = {
  readContract: async ({ functionName }: { functionName: string }) =>
    functionName === "FEE" ? FEE : tuple.token,
} as never
const DAI: WithdrawalOptions = { tuple, l1, stablecoin: { route: "DAI" } }
const recovery = { account: getAddress(`0x${"5a".repeat(20)}`), salt: new Fr(9n) }
const nonce = `0x${"77".repeat(32)}` as Hex

/** `count` messages of one amount, each worth its fees. */
const messages = (count: number): WithdrawalMessage[] =>
  Array.from({ length: count }, () => ({
    amount: 10n * (FEE + WITHDRAW_RELAYER_TIP),
    proverTip: 1n,
  }))
const totalOf = (sent: readonly WithdrawalMessage[]) =>
  sent.reduce((total, { amount }) => total + amount, 0n)

let artifact: ContractArtifact
let openPolicy: ClaimFpcPolicy
let perCallPolicy: ClaimFpcPolicy
beforeAll(async () => {
  artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  openPolicy = await buildClaimFpcPolicy([
    { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
  ])
  perCallPolicy = await buildClaimFpcPolicy([
    { kind: KIND_BY_ADDRESS, target: new Fr(0x101n), selector: new Fr(0x202n), max_fee: 1n },
  ])
})

/** `artifact` with a `withdraw_batch` of `slots`. */
const tokenTaking = (slots: number): ContractArtifact => ({
  ...artifact,
  functions: artifact.functions.map((fn) =>
    fn.name !== "withdraw_batch"
      ? fn
      : {
          ...fn,
          parameters: fn.parameters.map((p) =>
            p.type.kind === "array" ? { ...p, type: { ...p.type, length: slots } } : p,
          ),
        },
  ),
})

describe("the capacity of one sponsored withdrawal", () => {
  it("is one under a policy that budgets each call", () => {
    expect(sponsoredWithdrawalCapacity(perCallPolicy, artifact)).toBe(1)
  })

  it("is one for a token that has no withdraw_batch", () => {
    const functions = artifact.functions.filter(({ name }) => name !== "withdraw_batch")
    expect(sponsoredWithdrawalCapacity(openPolicy, { ...artifact, functions })).toBe(1)
  })

  it("is what both the token and the Broadcaster take, under an open policy", () => {
    const fewer = MAX_L1_OPERATIONS_PER_BATCH - 1
    expect(sponsoredWithdrawalCapacity(openPolicy, tokenTaking(fewer))).toBe(fewer)
    expect(
      sponsoredWithdrawalCapacity(openPolicy, tokenTaking(MAX_L1_OPERATIONS_PER_BATCH + 1)),
    ).toBe(MAX_L1_OPERATIONS_PER_BATCH)
    expect(sponsoredWithdrawalCapacity(openPolicy, artifact)).toBeGreaterThan(1)
  })
})

/** A token service over a PXE that holds every contract, whose account counts its prompts. */
async function exitService() {
  const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
  const instance = await getContractInstanceFromInstantiationParams(accountArtifact, {
    salt: Fr.ONE,
  })
  const sendTx = vi.fn()
  const wallet = {
    pxe: {
      getContractInstance: async () => instance,
      getContractArtifact: async () => ({}),
    },
    node: {},
    registerSender: async () => {},
    ensureTokenImmutablesStored: async () => {},
    getChainInfo: async () => ({ chainId: new Fr(1n), version: new Fr(1n) }),
    simulateTx: sendTx,
    sendTx,
  } as unknown as ObsidionWallet
  const prompt = vi.fn(async () => ({}))
  const account = Object.create(ObsidionAccount.prototype, {
    getAddress: { value: () => instance.address },
    getAuthProvider: { value: () => ({ createAuthWit: prompt }) },
  }) as ObsidionAccount
  const service = Object.assign(Object.create(TokenService.prototype), {
    wallet,
    account,
    contractAddress: PORTAL.l2Token,
    registration: Promise.resolve(),
    bridgeContract: Promise.resolve(Contract.at(PORTAL.l2Token, artifact, wallet)),
    contractService: {
      getArtifactForInstance: () => getBroadcasterArtifact(),
      getArtifactForContract: async () => accountArtifact,
    },
    emit: () => true,
  }) as TokenService
  const sponsor = (policy: ClaimFpcPolicy): ClaimSponsorContext => ({
    fpcAddress: AztecAddress.fromNumberUnsafe(12),
    fpcArtifact: {} as never,
    railId: 0,
    gate: "none",
    policy,
  })
  const resolvers = {
    resolveSpendMetadata: async () => ({} as never),
    resolveDepositSpendMetadata: async () => ({} as never),
  }
  return { service, sponsor, resolvers, prompt, sendTx }
}

describe("the settlement of a direct DAI withdrawal", () => {
  it("is what the deployed executor takes and pays through, and the relayer's tip", async () => {
    const { service } = await exitService()
    const settlement = await service.withdrawalSettlement(DAI)
    expect(settlement).toMatchObject({
      token: PORTAL.l2Token,
      executor: {
        address: EthAddress.fromString(tuple.stablecoinWithdrawalExecutor!),
        fee: FEE,
        subsidy: EthAddress.fromString(tuple.stablecoinWithdrawalSubsidy!),
      },
      relayerTip: WITHDRAW_RELAYER_TIP,
    })
    expect((settlement.finalizationRequest.broadcaster as BroadcasterContract).address).toEqual(
      BROADCASTER,
    )
  })

  const swapped = { minOut: 1n, recovery, nonce }
  it.each<[string, Partial<WithdrawalOptions>]>([
    ["a swap to USDC", { stablecoin: { route: "USDC", ...swapped } }],
    ["a gas share", { stablecoin: { route: "DAI", daiForGas: 1n, ...swapped } }],
    ["the plain executor", { stablecoin: undefined }],
    ["a swap through an escrow", { swap: {} as never }],
    ["an escrow's own operations", { escrow: {} as never }],
    ["a vault move", { multiStep: {} as never }],
  ])("is refused for %s", async (_, over) => {
    const { service } = await exitService()
    await expect(service.withdrawalSettlement({ ...DAI, ...over })).rejects.toBeInstanceOf(
      WithdrawalPayoutError,
    )
  })
})

describe("the gas of a full withdrawal", () => {
  it("fits what an open policy sponsors, from the most fragmented account it budgets", async () => {
    const { service, sponsor } = await exitService()
    const capacity = sponsoredWithdrawalCapacity(openPolicy, artifact)
    const { operation } = planSettledWithdrawal(await service.withdrawalSettlement(DAI), {
      from: sponsor(openPolicy).fpcAddress,
      recipient: RECIPIENT,
      messages: messages(1),
      authwitNonce: Fr.ONE,
    })
    if (operation.kind !== "withdraw") throw new Error("one message goes through withdraw")

    const { base, mAuth, mPublishDa } = deriveClaimFpcGasBudgets()
    const lone = CLAIM_FPC_GAS_TABLE["sponsor[broadcaster.broadcast_l1_operation_2k]"]!
    const pair = CLAIM_FPC_GAS_TABLE["sponsor[broadcaster.broadcast_l1_operation_pair_2k]"]!
    const parts = [
      base,
      mAuth,
      worstWithdrawBatchMarginal(capacity, withdrawalRecoveryChunks(operation)),
      operationBatchMarginal(lone, capacity, base, pair.daGas - lone.daGas),
      mPublishDa,
    ]
    const sum = (gas: (part: (typeof parts)[number]) => number) =>
      parts.reduce((total, part) => total + gas(part), 0)
    expect(sum(({ daGas }) => daGas)).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.daGas)
    expect(sum(({ l2Gas }) => l2Gas)).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.l2Gas)
  })
})

describe("a withdrawal's messages", () => {
  it.each<[string, (capacity: number) => object]>([
    [
      "more messages than one transaction carries",
      (capacity) => ({
        sent: messages(capacity + 1),
        refusal: new WithdrawalCapacityError(capacity + 1, capacity),
      }),
    ],
    [
      "two messages under a policy that budgets each call",
      () => ({
        policy: perCallPolicy,
        sent: messages(2),
        refusal: new WithdrawalCapacityError(2, 1),
      }),
    ],
    ["no message", () => ({ sent: [], refusal: /at least one message/ })],
    [
      "a message that pays nothing",
      () => ({
        sent: [...messages(1), { amount: 0n, proverTip: 0n }],
        refusal: /not above the fee/,
      }),
    ],
    [
      "a message its fees use up",
      () => ({
        sent: [...messages(1), { amount: FEE + WITHDRAW_RELAYER_TIP, proverTip: 1n }],
        refusal: /relayer tip .* exceeds the amount after the fee/,
      }),
    ],
    [
      "another token's settlement",
      () => ({
        sent: messages(1),
        terms: { token: AztecAddress.fromNumberUnsafe(4) },
        refusal: /differs from its source deployment/,
      }),
    ],
    [
      "several messages through a Broadcaster with no batch call",
      () => ({
        sent: messages(2),
        terms: { finalizationRequest: { broadcaster: { methods: {} } } },
        refusal: /broadcast_l1_operation_batch_2k/,
      }),
    ],
  ])("are refused before the prompt: %s", async (_, caseOf) => {
    const { service, sponsor, resolvers, prompt, sendTx } = await exitService()
    const capacity = sponsoredWithdrawalCapacity(openPolicy, artifact)
    const { sent, refusal, policy, terms } = caseOf(capacity) as {
      sent: WithdrawalMessage[]
      refusal: Error | RegExp
      policy?: ClaimFpcPolicy
      terms?: Partial<WithdrawalSettlement>
    }
    const settlement = await service.withdrawalSettlement(DAI)
    await expect(
      service.exitMessagesToL1Sponsored(RECIPIENT, sent, sponsor(policy ?? openPolicy), {
        settlement: { ...settlement, ...terms },
        ...resolvers,
      }),
    ).rejects.toThrow(refusal)
    expect(prompt).not.toHaveBeenCalled()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("leave nothing behind when the account does not sign", async () => {
    const { service, sponsor, resolvers, prompt, sendTx } = await exitService()
    const dismissed = new Error("dismissed")
    prompt.mockRejectedValue(dismissed)
    const onAuthorized = vi.fn(async () => {})
    await expect(
      service.exitMessagesToL1Sponsored(RECIPIENT, messages(2), sponsor(openPolicy), {
        settlement: await service.withdrawalSettlement(DAI),
        onAuthorized,
        ...resolvers,
      }),
    ).rejects.toBe(dismissed)
    expect(onAuthorized).not.toHaveBeenCalled()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("are neither simulated nor sent when the caller cannot record the signature", async () => {
    const { service, sponsor, resolvers, prompt, sendTx } = await exitService()
    const unrecorded = new Error("the record did not commit")
    await expect(
      service.exitMessagesToL1Sponsored(RECIPIENT, messages(2), sponsor(openPolicy), {
        settlement: await service.withdrawalSettlement(DAI),
        onAuthorized: async () => {
          throw unrecorded
        },
        ...resolvers,
      }),
    ).rejects.toBe(unrecorded)
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(sendTx).not.toHaveBeenCalled()
  })
})

describe("the release requests of a withdrawal's messages", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** Sends `sent` through a recording Broadcaster: the calls of each pass, and what the send reports. */
  async function send(sent: WithdrawalMessage[]) {
    const { service } = await exitService()
    const broadcasts: { method: string; fields: Fr[][] }[] = []
    const recording = {
      broadcast_l1_operation_2k: (...args: [unknown, unknown, unknown, Fr[]]) => {
        broadcasts.push({ method: "single", fields: [args[3]] })
        return callOf("broadcast_single")
      },
      broadcast_l1_operation_batch_2k: (
        ...args: [unknown, unknown, unknown, Fr[][], unknown, number]
      ) => {
        broadcasts.push({ method: "batch", fields: args[3].slice(0, args[5]) })
        return callOf("broadcast_batch")
      },
    }
    const settlement = await service.withdrawalSettlement(DAI)
    const { operation, plainWithdrawal } = planSettledWithdrawal(
      {
        ...settlement,
        finalizationRequest: {
          ...settlement.finalizationRequest,
          broadcaster: { methods: recording } as never,
        },
      } satisfies WithdrawalSettlement,
      {
        from: AztecAddress.fromNumberUnsafe(2),
        recipient: RECIPIENT,
        messages: sent,
        authwitNonce: Fr.ONE,
      },
    )
    const withdrawals = withdrawalsOfOperation(operation as Operation).map((w, i) => ({
      executor: w.executor,
      amount: w.amount,
      proverTip: w.proverTip,
      randomness: new Fr(i + 1),
      withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
      userPayload: w.userPayload,
    }))
    const wallet = burningWallet(withdrawals)
    const passes: string[][] = []
    const { sendOpts } = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node },
      {
        tokenContract: {
          address: PORTAL.l2Token,
          methods: { publish_da: () => callOf("publish_da") },
        },
        signer: attestingSigner,
        operations: [operation],
        operationClassWitnesses: [undefined],
        buildOperationCall: () => callOf(operation.kind),
        plainWithdrawal,
        expectedWithdrawalAmount: totalOf(sent),
      } as never,
      {
        buildClaimSponsorPayload: async ({ innerCalls }: { innerCalls: { name: string }[] }) => {
          passes.push(innerCalls.map(({ name }) => name))
          return new ExecutionPayload([], [], [], [])
        },
        claimFpcSponsoredFee: () => ({}),
      } as never,
    )
    let reported: Parameters<TxHashCallback>[1] | undefined
    await wallet.sendTx(new ExecutionPayload([{} as never], [], [], []), {
      from: NO_FROM,
      wait: NO_WAIT,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      finalize: sendOpts.finalize,
      onTxHash: async (_hash, tx) => void (reported = tx),
    })
    return { passes, broadcasts, withdrawals: reported!.withdrawals! }
  }

  it("ride one batch call in both passes, which carries what the send reports of each", async () => {
    const [equal] = messages(1)
    const sent = [equal!, { ...equal!, proverTip: 0n }, equal!]
    const { passes, broadcasts, withdrawals } = await send(sent)

    const burn = ["withdrawBatch", "broadcast_batch"]
    expect(passes).toEqual([burn, [...burn, "publish_da"]])
    expect(broadcasts.map(({ method, fields }) => [method, fields.length])).toEqual(
      passes.map(() => ["batch", sent.length]),
    )
    expect(withdrawals.map(({ amount }) => amount)).toEqual(sent.map(({ amount }) => amount))
    expect(new Set(withdrawals.map(({ messageHash }) => messageHash)).size).toBe(sent.length)
    expect(broadcasts.at(-1)!.fields).toEqual(
      withdrawals.map(({ finalizationRequest }) =>
        packBytesToFields(
          Buffer.from(finalizationRequest.slice(2), "hex"),
          L1_OPERATION_CALLDATA_FIELDS_2K,
        ),
      ),
    )
  })

  it("is the plain withdraw's single call when there is one message", async () => {
    const { passes, broadcasts, withdrawals } = await send(messages(1))
    const burn = ["withdraw", "broadcast_single"]
    expect(passes).toEqual([burn, [...burn, "publish_da"]])
    expect(broadcasts.map(({ method }) => method)).toEqual(["single", "single"])
    expect(withdrawals).toHaveLength(1)
  })
})
