// A direct DAI withdrawal sent as the messages it was planned in: how many one sponsored transaction
// carries, the terms they settle on, what is refused before the account is asked to sign, and the one
// call that asks for every release.
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract, NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { type ContractArtifact, FunctionSelector } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { type Capsule, ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { MAX_L1_OPERATIONS_PER_BATCH } from "@obsidion/app-client/broadcaster_calls.js"
import {
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import { L1_OPERATION_CALLDATA_FIELDS_2K, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { withdrawalsOfOperation } from "@oxide/oxide-client/l2_operations.js"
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
import type { Operation, WithdrawBatchOperation } from "../../../src/oxide/token/l2_operations.js"
import { withdrawalRecoveryChunks } from "../../../src/oxide/withdrawal/plainWithdrawal.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../../../src/services/tee/tokenOperationCall.js"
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
import { PORTAL, TX } from "../../utils/burnEvents.js"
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
  const most = MAX_L1_OPERATIONS_PER_BATCH
  const withoutBatch = (): ContractArtifact => ({
    ...artifact,
    functions: artifact.functions.filter(({ name }) => name !== "withdraw_batch"),
  })
  it.each<[string, () => [ClaimFpcPolicy, ContractArtifact], number]>([
    ["one under a policy that budgets each call", () => [perCallPolicy, artifact], 1],
    ["one for a token that has no withdraw_batch", () => [openPolicy, withoutBatch()], 1],
    ["what the token takes, when less", () => [openPolicy, tokenTaking(most - 1)], most - 1],
    ["what the Broadcaster takes, when less", () => [openPolicy, tokenTaking(most + 1)], most],
  ])("is %s", (_, of, capacity) => {
    expect(sponsoredWithdrawalCapacity(...of())).toBe(capacity)
  })

  it("is several for the token that is deployed, under an open policy", () => {
    expect(sponsoredWithdrawalCapacity(openPolicy, artifact)).toBeGreaterThan(1)
  })
})

type SendOptions = Parameters<ObsidionWallet["sendTx"]>[1]

/** A token service over a PXE that holds every contract, whose account counts its prompts. */
async function exitService() {
  const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
  const instance = await getContractInstanceFromInstantiationParams(accountArtifact, {
    salt: Fr.ONE,
  })
  const sendTx = vi.fn(
    async (_payload: ExecutionPayload, _opts: SendOptions): Promise<unknown> => ({
      receipt: { txHash: TX, blockNumber: 1 },
    }),
  )
  const wallet = {
    pxe: {
      getContractInstance: async () => instance,
      getContractArtifact: async () => ({}),
    },
    node: {},
    registerSender: async () => {},
    ensureTokenImmutablesStored: async () => {},
    tokenImmutables: async () => ({ name: "DAI", symbol: "DAI", decimals: 18 }),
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
    _teeSigner: attestingSigner,
    registration: Promise.resolve(),
    bridgeContract: Promise.resolve(Contract.at(PORTAL.l2Token, artifact, wallet)),
    contractService: {
      getArtifactForInstance: () => getBroadcasterArtifact(),
      getArtifactForContract: async () => accountArtifact,
    },
    emit: () => true,
  }) as TokenService
  const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const sponsor = (policy: ClaimFpcPolicy): ClaimSponsorContext => ({
    fpcAddress: AztecAddress.fromNumberUnsafe(12),
    fpcArtifact,
    railId: 0,
    gate: "none",
    policy,
  })
  const resolvers = {
    resolveSpendMetadata: async () => ({} as never),
    resolveDepositSpendMetadata: async () => ({} as never),
  }
  return { service, account, sponsor, resolvers, prompt, sendTx }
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
    ["a gas share with no recovery", { stablecoin: { route: "DAI", daiForGas: 1n } }],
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

  const dismissed = new Error("dismissed")
  it("leave nothing behind when the account does not sign", async () => {
    const { service, sponsor, resolvers, prompt, sendTx } = await exitService()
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

  it.each<[string, { gate: () => Promise<unknown>; count: number; refusal?: string }]>([
    ["stop at", { gate: () => Promise.reject(dismissed), count: 2, refusal: "dismissed" }],
    ["go on past", { gate: () => Promise.resolve(), count: 2 }],
    [
      "are refused without waiting for",
      { gate: () => new Promise(() => {}), count: 0, refusal: "at least one message" },
    ],
  ])("%s the user's confirmation", async (_, { gate, count, refusal }) => {
    const { service, sponsor, resolvers, prompt, sendTx } = await exitService()
    const settlement = await service.withdrawalSettlement(DAI)
    const confirmGate = gate()
    // It can reject before the withdrawal waits for it.
    void Promise.allSettled([confirmGate])
    const onAuthorized = vi.fn(async () => {})
    const sent = service.exitMessagesToL1Sponsored(
      RECIPIENT,
      messages(count),
      sponsor(openPolicy),
      { settlement, confirmGate, onAuthorized, ...resolvers },
    )
    await (refusal ? expect(sent).rejects.toThrow(refusal) : sent)
    for (const step of [prompt, onAuthorized, sendTx]) {
      expect(step).toHaveBeenCalledTimes(refusal ? 0 : 1)
    }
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

it("one message under a policy that budgets each call is sent as a direct withdrawal is", async () => {
  // Both draw the nonce that sets a burn apart from an equal one.
  const random = vi.spyOn(Fr, "random").mockReturnValue(Fr.ONE)
  const { service, account, sponsor, resolvers, sendTx } = await exitService()
  const entry = async (target: AztecAddress, { functions }: ContractArtifact, method: string) => {
    const { name, parameters } = functions.find((fn) => fn.name === method)!
    const selector = (await FunctionSelector.fromNameAndParameters(name, parameters)).toField()
    return { kind: KIND_BY_ADDRESS, target: target.toField(), selector, max_fee: 1n }
  }
  const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
  const policy = await buildClaimFpcPolicy([
    await entry(account.getAddress(), accountArtifact, "authorize_intents"),
    await entry(PORTAL.l2Token, artifact, "withdraw"),
    await entry(BROADCASTER, await getBroadcasterArtifact(), "broadcast_l1_operation_2k"),
  ])
  const [message] = messages(1)
  const { amount, proverTip } = message!
  await service.exitToL1PrivateSponsored(RECIPIENT, `${amount}`, sponsor(policy), {
    useRawAmount: true,
    withdrawal: DAI,
    proverTip,
    ...resolvers,
  })
  const settlement = await service.withdrawalSettlement(DAI)
  await service.exitMessagesToL1Sponsored(RECIPIENT, [message!], sponsor(policy), {
    settlement,
    ...resolvers,
  })
  random.mockRestore()
  const [direct, planned] = sendTx.mock.calls.map(([payload, { fee, additionalScopes, kind }]) => ({
    payload,
    fee,
    additionalScopes,
    kind,
  }))
  expect(planned).toEqual(direct)
})

describe("the release requests of a withdrawal's messages", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** `terms` through a Broadcaster that notes what each pass asks it to broadcast, and to where. */
  function recorded(terms: WithdrawalSettlement) {
    const broadcasts: { method: string; targets: EthAddress[]; fields: Fr[][] }[] = []
    const { finalizationRequest } = terms
    const { methods } = finalizationRequest.broadcaster
    const recording: typeof methods = {
      ...methods,
      broadcast_l1_operation_2k: (...args) => {
        broadcasts.push({ method: "single", targets: [args[0]], fields: [args[3]] })
        return methods.broadcast_l1_operation_2k(...args)
      },
      broadcast_l1_operation_batch_2k: (...args) => {
        const [targets, fields] = [args[0].slice(0, args[5]), args[3].slice(0, args[5])]
        broadcasts.push({ method: "batch", targets, fields })
        return methods.broadcast_l1_operation_batch_2k(...args)
      },
    }
    const broadcaster = { methods: recording }
    const settlement: WithdrawalSettlement = {
      ...terms,
      finalizationRequest: { ...finalizationRequest, broadcaster },
    }
    return { settlement, broadcasts }
  }

  const planOf = (settlement: WithdrawalSettlement, sent: WithdrawalMessage[]) =>
    planSettledWithdrawal(settlement, {
      from: AztecAddress.fromNumberUnsafe(2),
      recipient: RECIPIENT,
      messages: sent,
      authwitNonce: Fr.ONE,
    })
  type Planned = ReturnType<typeof planOf>["operation"]

  /** A wallet whose simulation burns what `operation` withdraws. */
  const walletBurning = (operation: Planned) =>
    burningWallet(
      withdrawalsOfOperation(operation).map((w, i) => ({
        ...w,
        randomness: new Fr(i + 1),
        withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
      })),
    )

  /**
   * Sends `sent`, which the caller may `edit` once its batch is built: the calls of each pass, their
   * token arguments and broadcasts, and what the send reports.
   */
  async function send(sent: WithdrawalMessage[], edit?: (operation: Planned) => void) {
    const { service } = await exitService()
    const { settlement, broadcasts } = recorded(await service.withdrawalSettlement(DAI))
    const { operation, plainWithdrawal } = planOf(settlement, sent)
    const wallet = walletBurning(operation)
    const burns: unknown[][] = []
    const burn =
      (name: string) =>
      (...args: unknown[]) => {
        burns.push(args)
        return callOf(name)
      }
    const tokenContract = {
      address: PORTAL.l2Token,
      artifact,
      methods: {
        withdraw: burn("withdraw"),
        withdraw_batch: burn("withdraw_batch"),
        publish_da: () => callOf("publish_da"),
      },
    } as unknown as Contract
    const passes: string[][] = []
    const { sendOpts } = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node },
      {
        tokenContract,
        signer: attestingSigner,
        operations: [operation],
        operationClassWitnesses: [undefined],
        buildOperationCall: (op: Operation, capsules: Capsule[]) =>
          buildTokenOperationCall(tokenContract, op, capsules),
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
    edit?.(operation)
    let reported: Parameters<TxHashCallback>[1] | undefined
    await wallet.sendTx(new ExecutionPayload([{} as never], [], [], []), {
      from: NO_FROM,
      wait: NO_WAIT,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      finalize: sendOpts.finalize,
      onTxHash: async (_hash, tx) => void (reported = tx),
    })
    return { passes, burns, broadcasts, withdrawals: reported!.withdrawals! }
  }

  it("ride one batch call in both passes, which carries what the send reports of each", async () => {
    const [equal] = messages(1)
    const sent = [equal!, { ...equal!, proverTip: 0n }, equal!]
    const { passes, broadcasts, withdrawals } = await send(sent)

    const burn = ["withdraw_batch", "broadcast_l1_operation_batch_2k"]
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
    const burn = ["withdraw", "broadcast_l1_operation_2k"]
    expect(passes).toEqual([burn, [...burn, "publish_da"]])
    expect(broadcasts.map(({ method }) => method)).toEqual(["single", "single"])
    expect(withdrawals).toHaveLength(1)
  })

  it("follow the batch as it was built, whatever the caller does to it since", async () => {
    const edited = await send(messages(2), (operation) => {
      const batch = operation as WithdrawBatchOperation
      batch.withdrawals.pop()
      batch.withdrawals[0]!.amount += 1n
      batch.finalizationRequest.target = RECIPIENT
    })
    expect(edited).toEqual(await send(messages(2)))
  })

  it.each([1, 2])("go where the settlement said when %i was sent", async (count) => {
    const { service, sponsor, resolvers, sendTx } = await exitService()
    const { settlement, broadcasts } = recorded(await service.withdrawalSettlement(DAI))
    const { target } = settlement.finalizationRequest
    const sent = messages(count)
    const wallet = walletBurning(planOf(settlement, sent).operation)
    sendTx.mockImplementation(async (payload, opts) => {
      await wallet.sendTx(payload, { ...opts, wait: NO_WAIT })
      return { receipt: { txHash: TX, blockNumber: 1 } }
    })
    await service.exitMessagesToL1Sponsored(RECIPIENT, sent, sponsor(openPolicy), {
      settlement,
      onAuthorized: async () => {
        settlement.finalizationRequest.target = RECIPIENT
      },
      ...resolvers,
    })
    // The check before the prompt, the simulation, and the pass that is proven.
    expect(broadcasts.map(({ targets }) => targets)).toEqual(Array(3).fill(sent.map(() => target)))
  })
})
