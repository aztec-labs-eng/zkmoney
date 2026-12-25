/**
 * Which of a burn's withdrawals a release built from the owner's recovery events is for. L1 answers
 * that the one asked about is spent, so each case shows the withdrawal the builder settled on.
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { PrivateEvent } from "@aztec-labs/aztec.js/wallet"
import { PRIVATE_LOG_SIZE_IN_FIELDS } from "@aztec-labs/constants"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { PrivateLog, SiloedTag, Tag } from "@aztec-labs/stdlib/logs"
import { TxEffect, TxHash } from "@aztec-labs/stdlib/tx"
import { computeWithdrawalId, computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import { TEE_WITHDRAWAL_MESSAGE_HASHES_DA_TAG } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import {
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import type { Hex, PublicClient } from "viem"
import {
  buildWithdrawFinalizationCall,
  WithdrawFinalizationError,
  type WithdrawFinalizationDeps,
} from "../../../src/oxide/withdrawal/withdrawFinalizationCall.js"

const EXECUTOR = EthAddress.fromNumber(0xe1)
const BURN = TxHash.fromField(new Fr(7n))
const OWNER = AztecAddress.fromNumberUnsafe(2)
const PORTAL: PortalDomain = {
  l1Portal: EthAddress.fromNumber(0xa1),
  l1ChainId: 31337n,
  l2Token: AztecAddress.fromNumberUnsafe(3),
  teeRegistry: EthAddress.fromNumber(0xa2),
  rollupVersion: 7n,
}

const withdrawal = (randomness: bigint): WithdrawalFinalizationData => ({
  executor: EXECUTOR,
  amount: 1_000n,
  proverTip: 0n,
  randomness: new Fr(randomness),
  withdrawalSignature: { rHi: new Fr(1n), rLo: new Fr(2n), sHi: new Fr(3n), sLo: new Fr(4n) },
  userPayload: Buffer.alloc(64, 5),
})
const [FIRST, SECOND, ELSEWHERE] = [1n, 2n, 3n].map(withdrawal) as [
  WithdrawalFinalizationData,
  WithdrawalFinalizationData,
  WithdrawalFinalizationData,
]
const messageHash = (data: WithdrawalFinalizationData) =>
  computeWithdrawMessageHash(PORTAL, toOutboxWithdrawal(data))
const idOf = (data: WithdrawalFinalizationData) =>
  computeWithdrawalId(BURN, messageHash(data)).toString() as Hex

let tag: Fr
beforeAll(async () => {
  const da = new Tag(new Fr(TEE_WITHDRAWAL_MESSAGE_HASHES_DA_TAG))
  tag = (await SiloedTag.computeFromTagAndApp(da, PORTAL.l2Token)).value
})

/** The effect of a burn that made `withdrawals`. */
function effectOf(withdrawals: readonly WithdrawalFinalizationData[]): TxEffect {
  const hashes = withdrawals.map(messageHash)
  const fields = Array.from({ length: PRIVATE_LOG_SIZE_IN_FIELDS }, () => Fr.ZERO)
  ;[tag, ...hashes].forEach((field, i) => (fields[i] = field))
  const effect = TxEffect.empty()
  effect.privateLogs = [new PrivateLog(fields as PrivateLog["fields"], hashes.length + 1)]
  effect.l2ToL1Msgs = hashes
  return effect
}

/**
 * Builds the release of `withdrawalId`, or of the burn's only one, over a burn that `made` some
 * withdrawals and whose owner reads the recovery events of `read`. L1 holds `released` as spent.
 */
function build(burn: {
  made: readonly WithdrawalFinalizationData[]
  read?: readonly WithdrawalFinalizationData[]
  released: WithdrawalFinalizationData
  withdrawalId?: Hex
}) {
  const { made, read = made, released, withdrawalId } = burn
  const events = read.flatMap((finalizationData) =>
    chunkRecoveryData({ finalizationData, memo: Buffer.alloc(0) }).map((chunk) => ({
      event: { fields: chunk.map((field) => field.toBigInt()) },
      metadata: { txHash: BURN },
    })),
  )
  const deps: WithdrawFinalizationDeps = {
    node: { getTxEffect: async () => ({ data: effectOf(made) }) } as unknown as AztecNode,
    wallet: { getPrivateEvents: async <T>() => events as unknown as PrivateEvent<T>[] },
    portal: PORTAL,
    executor: EXECUTOR.toString() as Hex,
    l1: {
      readContract: async ({ args: [id] }: { args: [Hex] }) => id === idOf(released),
    } as unknown as PublicClient,
    // Every case ends before the enclave is asked to sign.
    signer: undefined as never,
  }
  return buildWithdrawFinalizationCall(deps, {
    burnTxHash: BURN.toString() as Hex,
    owner: OWNER,
    withdrawalId,
    tipRecipient: EXECUTOR.toString() as Hex,
  })
}

describe("a release built from the owner's recovery events", () => {
  const settled = { reason: "already-finalized" }

  it("is for the withdrawal its ID names, wherever the burn made it", async () => {
    const made = [FIRST, SECOND]
    for (const released of made) {
      const withdrawalId = idOf(released)
      await expect(build({ made, released, withdrawalId })).rejects.toMatchObject(settled)
    }
  })

  it("is for the only withdrawal of a burn when none is named", async () => {
    await expect(build({ made: [FIRST], released: FIRST })).rejects.toMatchObject(settled)
  })

  it.each([
    ["several, with none named", { made: [FIRST, SECOND] }],
    ["several, of which the owner reads one", { made: [FIRST, SECOND], read: [FIRST] }],
    ["one that is not the one named", { made: [FIRST], withdrawalId: idOf(ELSEWHERE) }],
  ])("is refused for a burn of %s", async (_, burn) => {
    const refusal = await build({ ...burn, released: FIRST }).catch((e: unknown) => e)
    expect(refusal).toBeInstanceOf(Error)
    expect(refusal).not.toBeInstanceOf(WithdrawFinalizationError)
  })
})
