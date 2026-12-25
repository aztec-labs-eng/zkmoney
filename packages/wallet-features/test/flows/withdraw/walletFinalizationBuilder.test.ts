/**
 * The call a self-finalize puts to the user's L1 wallet, as the sdk and Oxide encode it from a burn's
 * recovery events or a stored request: it releases the message the exit opened on, whole, whatever
 * amount the user is shown beside it. The node, L1 and the enclave are answers at their own edges.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { SiblingPath } from "@aztec-labs/foundation/trees"
import { BlockHash, Body, L2Block } from "@aztec-labs/stdlib/block"
import { PrivateLog, SiloedTag, Tag } from "@aztec-labs/stdlib/logs"
import { computeTxEffectMembershipWitness, TxEffect, TxHash } from "@aztec-labs/stdlib/tx"
import { computeWithdrawalId, computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import {
  TEE_METADATA_DA_TAG,
  TEE_WITHDRAWAL_MESSAGE_HASHES_DA_TAG,
} from "@oxide/oxide-lib/oxide_constants.gen.js"
import { TEEMetadata, ZERO_K1_NOTE_SIGNATURE, type PortalDomain } from "@oxide/oxide-lib/types.js"
import {
  encodeFinalizationData,
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import { OxidePortalAbi } from "@obsidion/sdk"
import { decodeFunctionData, formatUnits, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import {
  withdrawalRecord,
  type HelperPageChannelParams,
  type WithdrawalBurnFields,
  type WithdrawalMessage,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  openRelease,
  selfFinalize,
  type FinalizeWallet,
  type SelfFinalizeOptions,
} from "../../../src/flows/withdraw/selfFinalize"

const DECIMALS = 2
const PORTAL: PortalDomain = {
  l1Portal: EthAddress.fromNumber(0xa1),
  l1ChainId: 31337n,
  l2Token: AztecAddress.fromNumberUnsafe(3),
  teeRegistry: EthAddress.fromNumber(0xa2),
  rollupVersion: 7n,
}
const EXECUTOR = EthAddress.fromNumber(0xe1)
const OWNER = AztecAddress.fromNumberUnsafe(2)
const BURN = TxHash.fromField(new Fr(7n))
const SENT = `0x${"5e".repeat(32)}` as Hex

const withdrawal = (amount: bigint, proverTip = 0n): WithdrawalFinalizationData => ({
  executor: EXECUTOR,
  amount,
  proverTip,
  randomness: new Fr(amount),
  withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
  userPayload: Buffer.alloc(64, 5),
})
const messageHash = (data: WithdrawalFinalizationData) =>
  computeWithdrawMessageHash(PORTAL, toOutboxWithdrawal(data))
const idOf = (data: WithdrawalFinalizationData) =>
  computeWithdrawalId(BURN, messageHash(data)).toString() as Hex
const requestOf = (data: WithdrawalFinalizationData) =>
  `0x${encodeFinalizationData(data).toString("hex")}` as Hex

/** A log of the L2 token that emits `payload` under one of Oxide's tags. */
async function taggedLog(tag: bigint, payload: Fr[]): Promise<PrivateLog> {
  const { value } = await SiloedTag.computeFromTagAndApp(new Tag(new Fr(tag)), PORTAL.l2Token)
  const fields = PrivateLog.empty().fields.map((zero, i) => [value, ...payload][i] ?? zero)
  return new PrivateLog(fields as PrivateLog["fields"], payload.length + 1)
}

/** A node whose proven block holds the burn that `made` these withdrawals, and its enclave. */
async function chainOf(made: readonly WithdrawalFinalizationData[]) {
  const hashes = made.map(messageHash)
  const metadata = new TEEMetadata(
    ...([1n, 2n, 3n, 4n].map((half) => new Fr(half)) as [Fr, Fr, Fr, Fr]),
    BlockHash.random(),
    new Fr(9n),
  )
  const effect = TxEffect.empty()
  effect.txHash = BURN
  effect.l2ToL1Msgs = hashes
  effect.privateLogs = [
    await taggedLog(TEE_WITHDRAWAL_MESSAGE_HASHES_DA_TAG, hashes),
    await taggedLog(TEE_METADATA_DA_TAG, metadata.toFields()),
  ]
  const { root: txEffectsTreeRoot } = await computeTxEffectMembershipWitness([effect], 0)
  const block = await L2Block.random(BlockNumber(5), { txsPerBlock: 0, txEffectsTreeRoot })
  block.body = new Body([effect])
  const proven = { header: block.header, checkpointNumber: block.checkpointNumber }
  const path = SiblingPath.random(4)
  const node = {
    getTxEffect: async () => ({ data: effect, l2BlockNumber: block.number, txIndexInBlock: 0 }),
    getTxReceipt: async () => ({ blockNumber: block.number }),
    getBlock: async () => block,
    getBlockData: async () => proven,
    getCheckpointsData: async () => [{ archive: { root: Fr.ONE } }],
    getL2ToL1MembershipWitness: async () => ({
      epochNumber: 1,
      numCheckpointsInEpoch: 1,
      leafIndex: 0n,
      siblingPath: path,
    }),
    getBlockHashMembershipWitnessAtArchive: async () => ({ leafIndex: 0n, siblingPath: path }),
    getL1ToL2MessageMembershipWitness: async () => [0n, path],
  }
  const signer = {
    teeRegistry: PORTAL.teeRegistry,
    signWithdrawalFinalization: async (input: { messageHash: Fr }) => ({
      withdrawalId: computeWithdrawalId(BURN, input.messageHash),
      signature: "0x5161",
    }),
  }
  const events = made.flatMap((finalizationData) =>
    chunkRecoveryData({ finalizationData, memo: Buffer.alloc(0) }).map((chunk) => ({
      event: { fields: chunk.map((field) => field.toBigInt()) },
      metadata: { txHash: BURN },
    })),
  )
  return { node, signer, wallet: { getPrivateEvents: async () => events } }
}

/** What the user is shown and what they sign, confirming the exit `record` opens. */
async function confirmed(record: WithdrawalRecord, wallet: object) {
  const signed = {} as { display: HelperPageChannelParams["display"]; data: Hex }
  const session = {
    withdrawals: { get: async () => record, apply: async () => undefined },
    page: {
      config: { l1ChainId: Number(PORTAL.l1ChainId) },
      platform: {
        l1: {
          viaHelperPage: () => true,
          helperPageChannel: ({ destination, display }: HelperPageChannelParams) => ({
            target: destination,
            sendTransaction: async (_to: Address, data: Hex) => {
              Object.assign(signed, { display, data })
              return SENT
            },
            waitForReceipt: async () => true,
          }),
        },
      },
      chain: {
        l1Client: () => ({
          readContract: async () => false,
          multicall: async () =>
            record.messages.map(({ released }) => ({ status: "success", result: released })),
        }),
        portalDomain: () => ({ read: async () => PORTAL }),
      },
    },
  } as unknown as SelfFinalizeOptions["session"]
  const target = await openRelease(record, [], session)
  await selfFinalize(record, target, wallet as FinalizeWallet, { session })
  const call = decodeFunctionData({ abi: OxidePortalAbi, data: signed.data })
  if (call.functionName !== "withdraw") throw new Error(call.functionName)
  const [shown] = Object.fromEntries(signed.display.lines).Amount.split(" ")
  return { shown, call: call.args[0] }
}

const recordOf = (
  messages: readonly WithdrawalMessage[],
  fields: Partial<WithdrawalBurnFields>,
): WithdrawalRecord => ({
  ...withdrawalRecord({
    localId: "w1",
    phase: "finalizing_l1",
    l2TxHash: BURN.toString() as Hex,
    recipient: `0x${"dd".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "0",
    tokenSymbol: "DAI",
    tokenDecimals: DECIMALS,
    startTime: 1_000,
    deployment: {
      portal: PORTAL.l1Portal.toString() as Address,
      l2Token: PORTAL.l2Token.toString() as Hex,
      executor: EXECUTOR.toString() as Hex,
    },
    ...fields,
  }),
  messages,
})

describe("the release of the second of a burn's two messages", () => {
  const FIRST = withdrawal(300n)
  const SECOND = withdrawal(450n)
  const two = (fields: Partial<WithdrawalMessage>) =>
    recordOf(
      [
        { withdrawalId: idOf(FIRST), amount: String(FIRST.amount), released: true },
        { withdrawalId: idOf(SECOND), amount: String(SECOND.amount), released: false, ...fields },
      ],
      { amount: formatUnits(FIRST.amount + SECOND.amount, DECIMALS) },
    )

  it.each([
    ["its owner's recovery events", {}, true],
    ["its own request, with no account", { finalizationRequest: requestOf(SECOND) }, false],
  ])("is built from %s", async (_, fields, unlocked) => {
    const { node, signer, wallet } = await chainOf([FIRST, SECOND])
    const account = unlocked ? { wallet, owner: OWNER } : {}
    const { shown, call } = await confirmed(two(fields), { node, signer, ...account })
    expect(call).toMatchObject({
      withdrawalId: idOf(SECOND),
      content: { amount: SECOND.amount },
    })
    expect(shown).toBe(formatUnits(SECOND.amount, DECIMALS))
  })
})

describe("the release of a payment link's burn", () => {
  const GROSS = 1_000n
  const FEE = 20n
  const RELAYER_TIP = 50n
  const PROVER_TIP = 7n

  it.each([
    ["claimed by its own holder", 0n],
    ["claimed through a sponsor", PROVER_TIP],
  ])("%s shows what the recipient gets, and moves all of it", async (_, proverTip) => {
    const burned = withdrawal(GROSS, proverTip)
    const net = formatUnits(GROSS - FEE - RELAYER_TIP - proverTip, DECIMALS)
    const record = recordOf(
      [
        {
          withdrawalId: idOf(burned),
          amount: String(GROSS),
          finalizationRequest: requestOf(burned),
          released: false,
        },
      ],
      {
        source: "paylink",
        amount: net,
        rawAmount: String(GROSS),
        withdrawalFee: String(FEE),
        relayerTip: String(RELAYER_TIP),
        proverTip: String(proverTip),
      },
    )
    const { node, signer } = await chainOf([burned])
    const { shown, call } = await confirmed(record, { node, signer })
    expect(shown).toBe(net)
    expect(call.content).toMatchObject({ amount: GROSS, proverTip })
  })
})
