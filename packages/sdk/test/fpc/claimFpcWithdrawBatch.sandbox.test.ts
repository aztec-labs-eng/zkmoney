/**
 * A direct DAI withdrawal sent as the messages it was planned in: one sponsored transaction under one
 * signature, whatever the count, and what its owner recovers from the hash is what was planned.
 *
 * The full withdrawal runs again with real proofs when `AZTEC_NODE_ADMIN_URL` names the admin API of
 * the sandbox's node: the test wallet and the node otherwise skip them. That node needs an admin API
 * with no key (`AZTEC_DISABLE_ADMIN_API_KEY`) and a `BB_WORKING_DIRECTORY`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DA_GAS_PER_FIELD } from "@aztec-labs/constants"
import { FunctionSelector } from "@aztec-labs/stdlib/abi"
import { TxHash } from "@aztec-labs/stdlib/tx"
import {
  extractL1Operations,
  type BroadcastL1Operation,
} from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { keccak256, toBytes, toHex, type Hex } from "viem"
import {
  CLAIM_FPC_BATCH_CAPS,
  claimFpcPolicySponsorsAnyCall,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { AlphaAuthProvider } from "../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { WithdrawalIdentity } from "../../src/oxide/withdrawal/withdrawalIdentity.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import {
  sponsoredWithdrawalCapacity,
  type WithdrawalMessage,
} from "../../src/services/withdrawal/sponsoredWithdrawal.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../utils/claimFpc/claimFpcFixture.js"
import { withRecordedSends } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { readL1Claim } from "../utils/paylink/paylinkL1Claim.js"

const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)
const BOOTSTRAP_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("planned-messages")))
const NODE_ADMIN_URL = process.env.AZTEC_NODE_ADMIN_URL
/** The table's row of a withdrawal of several messages. */
const BATCH_SHAPE =
  "sponsor[authorize_intents,oxide_token.withdraw_batch," +
  "broadcaster.broadcast_l1_operation_batch_2k,oxide_token.publish_da]"

const totalOf = (messages: { amount: bigint }[]) =>
  messages.reduce((total, { amount }) => total + amount, 0n)

/**
 * Switches the node between its real verifiers and those that accept anything. Its first config
 * change edits the object it compares with, and so switches nothing: one that changes nothing goes
 * first.
 */
async function setNodeVerifiesProofs(realProofs: boolean) {
  for (const value of [!realProofs, realProofs]) {
    const response = await fetch(NODE_ADMIN_URL!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "nodeAdmin_setConfig",
        params: [{ realProofs: value }],
      }),
    })
    const { error } = (await response.json()) as { error?: { message: string } }
    if (error) throw new Error(`the node refused its config: ${error.message}`)
  }
}

describe("a withdrawal sent as planned messages", () => {
  let sandbox: OxideTokenSandbox
  let sponsor: ClaimSponsorContext
  let acting: ObsidionAccount
  /** The most one message may carry, as the portal enforces it. */
  let cap: bigint
  let prompts = 0
  type Proven = Awaited<ReturnType<OxideTokenSandbox["wallet"]["pxe"]["proveTx"]>>
  const proven: Proven[] = []

  const balance = () => sandbox.tokenService.getBalance(acting)

  /** Adds `total` to the account's balance, in deposits the portal takes. */
  const fund = async (total: bigint) => {
    for (let left = total; left > 0n; left -= cap) {
      const amount = left < cap ? left : cap
      await sandbox.fundPrivateBalance({ recipient: acting.getAddress(), amount })
    }
  }

  const send = async (messages: WithdrawalMessage[], under = sponsor) => {
    const started = proven.length
    let provenWhenAuthorized: number | undefined
    let reported: WithdrawalIdentity[] = []
    const result = await sandbox.tokenService.exitMessagesToL1Sponsored(
      L1_RECIPIENT,
      messages,
      under,
      {
        userAccount: acting,
        settlement: await sandbox.tokenService.withdrawalSettlement(sandbox.withdrawal),
        onAuthorized: async () => void (provenWhenAuthorized = proven.length),
        onTxHash: async (_hash, tx) => void (reported = tx.withdrawals ?? []),
      },
    )
    expect(provenWhenAuthorized).toBe(started)
    return { ...result, reported }
  }

  /** The release requests the tx broadcast, as their encoded finalization data. */
  const requestsOf = async (txHash: TxHash) => {
    const tx = (await sandbox.node.getTxByHash(txHash))!
    const broadcaster = AztecAddress.fromStringUnsafe(sandbox.withdrawal.tuple!.l2Broadcaster!)
    const selector = await FunctionSelector.fromSignature("l1_operation_event()")
    const operations = extractL1Operations(tx, selector, broadcaster)
    return operations.map(({ calldata }: BroadcastL1Operation) => toHex(calldata))
  }

  /** Withdraws `messages` and checks the chain holds exactly them, under one signature. */
  const withdraw = async (messages: WithdrawalMessage[], under = sponsor) => {
    const before = await balance()
    const prompted = prompts
    const { txHash, amount, reported } = await send(messages, under)
    const total = totalOf(messages)
    expect(amount).toBe(total)
    expect(await balance()).toBe(before - total)
    expect(prompts - prompted).toBe(1)

    const mined = TxHash.fromString(txHash)
    const recovered = await readL1Claim(sandbox, mined, acting.getAddress())
    expect(recovered).toHaveLength(messages.length)
    for (const { recipient, amount: part, signedByEnclave } of recovered) {
      expect(recipient).toEqual(L1_RECIPIENT)
      expect(part).toBeGreaterThan(0n)
      expect(part).toBeLessThanOrEqual(cap)
      expect(signedByEnclave).toBe(true)
    }
    expect(totalOf(recovered)).toBe(total)

    // What the send named, message by message, is what the chain attests and asks L1 to release.
    expect(reported.map((message) => message.amount)).toEqual(messages.map((m) => m.amount))
    const attested = recovered.map(({ messageHash }) => messageHash.toString())
    expect(new Set(attested).size).toBe(messages.length)
    expect(reported.map(({ messageHash }) => messageHash).sort()).toEqual(attested.sort())
    expect((await requestsOf(mined)).sort()).toEqual(
      reported.map(({ finalizationRequest }) => finalizationRequest).sort(),
    )
    return mined
  }

  /** The token functions the last proven tx ran. */
  const tokenCalls = () =>
    proven
      .at(-1)!
      .stats!.timings.perFunction.map(({ functionName }) => functionName.split(":").at(-1)!)
      .filter((name) => name.startsWith("withdraw"))

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    const { wallet } = sandbox
    cap = await sandbox.oxideStack.l1Deployment.portal.getTxAmountCap()
    const prove = wallet.pxe.proveTx.bind(wallet.pxe)
    wallet.pxe.proveTx = async (...args) => {
      const tx = await prove(...args)
      proven.push(tx)
      return tx
    }

    const key = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const counting: AlphaAuthProvider = {
      getPubkeys: () => key.getPubkeys(),
      getPasskeySet: () => key.getPasskeySet(),
      createAuthWit: (hash) => {
        prompts += 1
        return key.createAuthWit(hash)
      },
    }
    acting = await wallet.createObsidionAccount(Fr.random(), counting)
    const fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 10 })]),
    )
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    sponsor = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }

    // One message, in the transaction that also subscribes the account.
    const { witness } = await makeNameClaimWitness(acting.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    await fund(cap)
    await withdraw([{ amount: cap / 2n, proverTip: 0n }], {
      ...sponsor,
      subscribe: { gate: nameClaimGate(witness) },
    })
    expect(tokenCalls()).toEqual(["withdraw"])
  }, TIMEOUT * 3)

  afterAll(async () => {
    await sandbox?.wallet.stop()
  })

  it(
    "takes a total over the network's maximum, in equal messages and a smaller one",
    async () => {
      await fund(3n * cap)
      await withdraw([
        { amount: cap, proverTip: 0n },
        { amount: cap, proverTip: 0n },
        { amount: cap / 3n, proverTip: 1n },
      ])
      expect(tokenCalls()).toEqual(["withdraw_batch"])
    },
    TIMEOUT * 2,
  )

  it.each([
    { shape: "the only message", others: 0 },
    { shape: "one of several", others: 2 },
  ])(
    "is refused by the token when $shape is over the maximum, with nothing sent",
    async ({ others }) => {
      const messages = [cap + 1n, ...Array<bigint>(others).fill(cap / 3n)].map((amount) => ({
        amount,
        proverTip: 0n,
      }))
      await fund(totalOf(messages))
      const before = await balance()
      const started = proven.length
      await expect(send(messages)).rejects.toThrow("amount exceeds max note amount")
      expect(await balance()).toBe(before)
      expect(proven).toHaveLength(started)
    },
    TIMEOUT * 2,
  )

  /** As many messages of the maximum as one transaction carries. */
  const full = () => {
    const capacity = sponsoredWithdrawalCapacity(sponsor.policy, sandbox.tokenContract.artifact)
    return Array.from({ length: capacity }, () => ({ amount: cap, proverTip: 1n }))
  }

  /** What the last proven tx declared and used, against the open policy's caps. */
  const expectWithinCaps = async (txHash: TxHash, count: number) => {
    const { publicInputs, stats } = proven.at(-1)!
    const { gasLimits } = publicInputs.constants.txContext.gasSettings
    const declared = { daGas: gasLimits.daGas, l2Gas: gasLimits.l2Gas }
    const { blockNumber } = await sandbox.node.getTxReceipt(txHash)
    const block = (await sandbox.node.getBlock(blockNumber!, { includeTransactions: true }))!
    // Alone in its block, so the block's gas is its own, public calls included.
    expect(block.body.txEffects).toHaveLength(1)
    const used = {
      daGas: block.body.txEffects[0]!.getNumBlobFields() * DA_GAS_PER_FIELD,
      l2Gas: Number(block.header.totalManaUsed.toBigInt()),
    }
    console.log(
      `[withdraw-batch] ${count} messages`,
      JSON.stringify({
        sponsorsAnyCall: claimFpcPolicySponsorsAnyCall(sponsor.policy),
        declared,
        used,
        provingMs: stats?.timings.proving,
      }),
    )
    expect(declared).toEqual(CLAIM_FPC_BATCH_CAPS)
    expect(used.daGas).toBeLessThanOrEqual(declared.daGas)
    expect(used.l2Gas).toBeLessThanOrEqual(declared.l2Gas)
  }

  it(
    "takes as many messages of the maximum as one transaction carries",
    async () => {
      const messages = full()
      await fund(totalOf(messages))
      const mined = await withRecordedSends(sandbox.wallet, BATCH_SHAPE, () => withdraw(messages))
      expect(tokenCalls()).toEqual(["withdraw_batch"])
      await expectWithinCaps(mined, messages.length)
    },
    TIMEOUT * 3,
  )

  it.skipIf(!NODE_ADMIN_URL)(
    "takes them with a real proof, and is refused with none",
    async () => {
      const messages = full()
      await fund(totalOf(messages))
      const prover = sandbox.wallet.pxe as unknown as { proverEnabled: boolean }
      await setNodeVerifiesProofs(true)
      try {
        await expect(send(messages)).rejects.toThrow("Invalid proof")
        prover.proverEnabled = true
        await expectWithinCaps(await withdraw(messages), messages.length)
        expect(proven.at(-1)!.stats!.timings.proving).toBeGreaterThan(0)
      } finally {
        prover.proverEnabled = false
        await setNodeVerifiesProofs(false)
      }
    },
    TIMEOUT * 6,
  )
})
