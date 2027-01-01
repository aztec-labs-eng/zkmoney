/**
 * Shared deposit capacity against real portals: each suite deploys its own portal with a small bucket,
 * so nothing here drains or refills another suite's bucket. Neither suite warps the clock; the
 * positive-rate portal refills only as the chain produces blocks.
 *
 * - Zero rate: exact boundaries (one atomic unit over the free capacity, exactly the free capacity, an
 *   empty bucket, the operation cap) and a withdrawal while the bucket is empty.
 * - Positive rate: a full bucket still refuses an amount over its ceiling; a deposit that fit when
 *   funded is blocked by competing usage, keeps its funds, and is processed and credited on L2 once
 *   the bucket has refilled.
 *
 * A first sweep of an undeployed SIPA runs as a Multicall3 deploy-and-sweep batch, which replaces the
 * portal's revert data. There the evidence is the rollback, the unchanged SIPA balance and a capacity
 * read at the attempt's block; the classifier sees the cap selector only on a direct sweep of a
 * deployed SIPA.
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import {
  createPublicClient,
  erc20Abi,
  http,
  parseUnits,
  toHex,
  type Address,
  type TransactionReceipt,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  SipaSelfResolver,
  buildSipaSweepCall,
  classifyPortalCapError,
  epochDay,
  readDepositFee,
  readPortalCapacity,
  type PortalCapacitySnapshot,
  type RequestedRelay,
  type SelfResolvedSipa,
  type SipaSweepCall,
} from "../../src/index.js"
import { sendEmptyTx, waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { L1_RPC_URL, SANDBOX_URL, TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { sandboxUser, setupSandboxExits, type SandboxExits } from "../utils/relay/sandboxExits.js"
import {
  HARNESS_FEE_BENEFICIARY,
  HARNESS_WITHDRAWAL_FEE,
  mintTestTokens,
} from "../utils/tee/oxidePortalHarness.js"
import { readSweepEvents, readDepositMessageKey } from "../utils/oxide/sipaSweeps.js"

const DECIMALS = 18
const tokens = (n: bigint) => n * 10n ** BigInt(DECIMALS)
/** Setup deploys the accounts, the L1 stack and the token, and makes the first deposit. */
const SETUP_TIMEOUT = 900_000
/** A reverting call mined on purpose; skips gas estimation, which would refuse it. */
const FORCED_GAS = 3_000_000n
/** Bound on the empty L2 txs the refill may take; each one mines L1 blocks at a later time. */
const REFILL_BLOCKS = 60
/** The race waits for the refill and for the L1→L2 message. */
const RACE_TIMEOUT = 900_000

/** Fail with the endpoint named, instead of deep inside setup, when the selected sandbox is down. */
async function requireSandbox(): Promise<void> {
  try {
    await createAztecNodeClient(SANDBOX_URL).getNodeInfo()
  } catch (err) {
    throw new Error(`No Aztec node at ${SANDBOX_URL} (AZTEC_NODE_URL): ${String(err)}`)
  }
  try {
    await createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }).getChainId()
  } catch (err) {
    throw new Error(`No L1 RPC at ${L1_RPC_URL} (SANDBOX_L1_RPC_URL): ${String(err)}`)
  }
}

/** The one portal a suite owns, with the L1 reads and writes its cases share. */
function portalFixture(sandbox: OxideTokenSandbox) {
  const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
  const account = relayerWallet.account!
  const portal = l1Deployment.tokenPortal as Address
  const token = l1Deployment.testToken as Address
  const resolver = new SipaSelfResolver({
    stealthScalar: Fr.random().toBigInt(),
    selfSipaKey: Fr.random(),
  })

  const capacity = (): Promise<PortalCapacitySnapshot> =>
    readPortalCapacity(publicClient, { portal, token, chainId: L1_CHAIN_ID.LOCAL })

  const availableAt = (blockNumber: bigint) =>
    publicClient.readContract({
      address: portal,
      abi: OxidePortalAbi,
      functionName: "getCurrentAvailable",
      blockNumber,
    })

  const balanceOf = (holder: Address) =>
    publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })

  const resolve = async (recipient: BaseAccount, nonce: number): Promise<SelfResolvedSipa> =>
    resolver.resolveAddress({
      user: recipient.getAddress(),
      recoveryAccount: account.address,
      day: epochDay(await getChainTimestamp(sandbox.node)),
      nonce,
      publicClient,
      generation: l1Deployment.generation,
      rollupVersion: sandbox.rollupVersion,
    })

  const sweepCall = async (sipa: SelfResolvedSipa): Promise<SipaSweepCall> =>
    buildSipaSweepCall({
      deployed: Boolean(await publicClient.getCode({ address: sipa.sipaAddress })),
      sipaFactory: l1Deployment.depositSIPAFactory,
      sipa: sipa.sipaAddress,
      deployArgs: sipa.sipaArgs,
      sweepArgs: {
        token,
        relayer: account.address,
        intentData: sipa.intent.intentData,
        proofs: sipa.intent.proofs,
      },
    })

  /** The revert a sweep would hit now, or undefined when it would succeed. */
  const simulate = (call: SipaSweepCall): Promise<unknown> =>
    publicClient.call({ account, to: call.to, data: call.data }).then(
      () => undefined,
      (err: unknown) => err ?? new Error("call reverted without an error"),
    )

  const send = async (call: SipaSweepCall, gas?: bigint): Promise<TransactionReceipt> => {
    const hash = await relayerWallet.sendTransaction({
      account,
      chain: relayerWallet.chain,
      to: call.to,
      data: call.data,
      gas,
    })
    return publicClient.waitForTransactionReceipt({ hash })
  }

  /** Top the SIPA up so its sweep would forward exactly `credit` to the portal. */
  const fundCredit = async (sipa: Address, credit: bigint, fee: bigint) => {
    const target = credit + fee
    const held = await balanceOf(sipa)
    expect(held).toBeLessThanOrEqual(target)
    if (held < target) await mintTestTokens(relayerWallet, publicClient, token, sipa, target - held)
    expect(await balanceOf(sipa)).toBe(target)
  }

  /** Competing usage: a portal deposit by someone else, which draws from the same bucket. */
  const depositDirect = async (amount: bigint) => {
    await mintTestTokens(relayerWallet, publicClient, token, account.address, amount)
    const approve = await relayerWallet.writeContract({
      account,
      chain: relayerWallet.chain,
      address: token,
      abi: erc20Abi,
      functionName: "approve",
      args: [portal, amount],
    })
    await publicClient.waitForTransactionReceipt({ hash: approve })
    const hash = await relayerWallet.writeContract({
      account,
      chain: relayerWallet.chain,
      address: portal,
      abi: OxidePortalAbi,
      functionName: "deposit",
      args: [toHex(Fr.random().toBuffer()), amount],
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    expect(receipt.status).toBe("success")
  }

  /**
   * A sweep that must fail: the simulated revert, then the same call mined with fixed gas so the
   * rollback is on chain. Returns the simulated error and the reverted receipt.
   */
  const failSweep = async (sipa: SelfResolvedSipa) => {
    const call = await sweepCall(sipa)
    const balance = await balanceOf(sipa.sipaAddress)
    const code = await publicClient.getCode({ address: sipa.sipaAddress })
    const err = await simulate(call)
    expect(err).toBeDefined()
    const receipt = await send(call, FORCED_GAS)
    expect(receipt.status).toBe("reverted")
    expect(await balanceOf(sipa.sipaAddress)).toBe(balance)
    expect(await publicClient.getCode({ address: sipa.sipaAddress })).toBe(code)
    return { call, err, receipt }
  }

  return {
    publicClient,
    portal,
    token,
    capacity,
    availableAt,
    balanceOf,
    resolve,
    sweepCall,
    simulate,
    send,
    fundCredit,
    depositDirect,
    failSweep,
    depositFee: () =>
      readDepositFee(publicClient, {
        forwardingTable: l1Deployment.forwardingTable,
        token,
        rowKey: l1Deployment.depositSIPAFactory,
      }),
  }
}

// The cases run in order: with no refill, each starts from the bucket the previous one left.
describe("deposit capacity: zero-rate portal, exact boundaries", () => {
  const GLOBAL_LIMIT = tokens(30n)
  const INITIAL_FUND = tokens(5n)
  let sandbox: OxideTokenSandbox
  let exits: SandboxExits
  let fx: ReturnType<typeof portalFixture>
  let holder: BaseAccount
  let fee: bigint
  /** Deployed by an exact-capacity sweep, then refunded for the direct-sweep cases. */
  let deployed: SelfResolvedSipa

  beforeAll(async () => {
    await requireSandbox()
    sandbox = await setupOxideTokenSandbox({
      initialFundHuman: "5",
      caps: { rate: 0n, globalLimit: GLOBAL_LIMIT },
    })
    exits = await setupSandboxExits(sandbox)
    fx = portalFixture(sandbox)
    holder = sandbox.accounts[2]!
    fee = await fx.depositFee()
  }, SETUP_TIMEOUT)

  it(
    "reads the deployed bucket at one block: zero rate, its ceiling, and the setup deposit drawn",
    async () => {
      const snapshot = await fx.capacity()
      expect(snapshot.chainId).toBe(L1_CHAIN_ID.LOCAL)
      expect(snapshot.portal.toLowerCase()).toBe(fx.portal.toLowerCase())
      expect(snapshot.token.toLowerCase()).toBe(fx.token.toLowerCase())
      expect(snapshot.decimals).toBe(DECIMALS)
      expect(snapshot.rateAtomicPerSecond).toBe(0n)
      expect(snapshot.globalLimitAtomic).toBe(GLOBAL_LIMIT)
      expect(snapshot.availableAtomic).toBe(GLOBAL_LIMIT - INITIAL_FUND)
      const block = await fx.publicClient.getBlock({ blockNumber: snapshot.blockNumber })
      expect(snapshot.blockTimestamp).toBe(block.timestamp)
      expect(await fx.availableAt(snapshot.blockNumber)).toBe(snapshot.availableAtomic)
    },
    TIMEOUT,
  )

  it(
    "a first sweep one atomic unit over the free capacity rolls back, keeps the funds, and hides the cap selector",
    async () => {
      const sipa = await fx.resolve(holder, 1)
      const { availableAtomic } = await fx.capacity()
      const required = availableAtomic + 1n
      await fx.fundCredit(sipa.sipaAddress, required, fee)

      const { err, receipt } = await fx.failSweep(sipa)
      // Multicall3 replaces the portal's revert data with its own error.
      expect(String(err)).toMatch(/Multicall3: call failed/)
      expect(classifyPortalCapError(err)).toBeUndefined()
      // The blocker the attempt met, read at its own block.
      expect(await fx.availableAt(receipt.blockNumber)).toBe(availableAtomic)
      expect(await fx.balanceOf(sipa.sipaAddress)).toBe(required + fee)
    },
    TIMEOUT,
  )

  it(
    "exactly the free capacity sweeps and leaves the bucket empty",
    async () => {
      deployed = await fx.resolve(holder, 2)
      const { availableAtomic } = await fx.capacity()
      await fx.fundCredit(deployed.sipaAddress, availableAtomic, fee)

      const receipt = await fx.send(await fx.sweepCall(deployed))
      expect(receipt.status).toBe("success")
      const sweeps = await readSweepEvents(fx.publicClient, deployed.sipaAddress)
      expect(sweeps.map((s) => s.amount)).toEqual([availableAtomic])
      expect((await fx.capacity()).availableAtomic).toBe(0n)
      expect(await fx.balanceOf(deployed.sipaAddress)).toBe(0n)
    },
    TIMEOUT,
  )

  it(
    "a direct sweep of a deployed SIPA carries the portal's selector: empty bucket, operation cap",
    async () => {
      expect(deployed, "runs after the exact-capacity case").toBeDefined()
      expect(await fx.publicClient.getCode({ address: deployed.sipaAddress })).toBeTruthy()

      // Empty bucket: one atomic unit is already one unit too many.
      await fx.fundCredit(deployed.sipaAddress, 1n, fee)
      const empty = await fx.failSweep(deployed)
      expect(classifyPortalCapError(empty.err)).toBe("global-limit")
      expect(await fx.availableAt(empty.receipt.blockNumber)).toBe(0n)

      // Above the per-operation cap, which the portal checks before the bucket.
      const txAmountCap = await sandbox.oxideStack.l1Deployment.portal.getTxAmountCap()
      await fx.fundCredit(deployed.sipaAddress, txAmountCap + 1n, fee)
      const operation = await fx.failSweep(deployed)
      expect(classifyPortalCapError(operation.err)).toBe("tx-limit")
      expect(await fx.balanceOf(deployed.sipaAddress)).toBe(txAmountCap + 1n + fee)
    },
    TIMEOUT,
  )

  it(
    "a withdrawal completes while the bucket is empty, and neither it nor new blocks refill the bucket",
    async () => {
      expect((await fx.capacity()).availableAtomic).toBe(0n)
      const amount = tokens(2n)
      // The empty bucket takes no deposit, so the spender's funds come from the setup's on L2.
      const spender = await sandboxUser(sandbox)
      const funding = await sandbox.tokenService.sendToken(
        spender.getAddress(),
        amount.toString(),
        {
          userAccount: sandbox.accounts[0]!,
          useRawAmount: true,
          resolveSpendMetadata: sandbox.resolveSpendMetadata,
          resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
        },
      )
      await funding.txPromise
      const recipient = privateKeyToAccount(generatePrivateKey()).address
      const feeJarBefore = await fx.balanceOf(HARNESS_FEE_BENEFICIARY)
      let relays: RequestedRelay[] | undefined
      await sandbox.tokenService.exitToL1PrivateSponsored(
        EthAddress.fromString(recipient),
        amount.toString(),
        await exits.sponsor(spender.getAddress()),
        {
          userAccount: spender,
          useRawAmount: true,
          withdrawal: await exits.withdrawal(),
          onTxHash: async (_hash, tx) => {
            relays = tx.relays
          },
        },
      )
      expect(relays).toHaveLength(1)
      await exits.release(relays![0]!)

      // The relayer's release pays the recipient all but the executor's fee, which goes to the fee jar.
      expect(await fx.balanceOf(recipient)).toBe(amount - HARNESS_WITHDRAWAL_FEE)
      expect((await fx.balanceOf(HARNESS_FEE_BENEFICIARY)) - feeJarBefore).toBe(
        HARNESS_WITHDRAWAL_FEE,
      )
      const after = await fx.capacity()
      expect(after.availableAtomic).toBe(0n)
      expect(after.rateAtomicPerSecond).toBe(0n)
    },
    TIMEOUT,
  )
})

describe("deposit capacity: positive-rate portal, funded race and real refill", () => {
  const GLOBAL_LIMIT = tokens(200n)
  const RATE = parseUnits("0.1", DECIMALS)
  const REQUIRED = tokens(60n)
  /** What competing usage leaves missing: far more than a few blocks of refill. */
  const SHORTFALL = tokens(40n)
  let sandbox: OxideTokenSandbox
  let fx: ReturnType<typeof portalFixture>
  let admin: BaseAccount
  let recipient: BaseAccount

  /** Chain progress until the bucket satisfies `done`; returns the first and last reads and the L2 blocks sent. */
  async function progressUntil(done: (s: PortalCapacitySnapshot) => boolean) {
    const start = await fx.capacity()
    let now = start
    let blocks = 0
    while (!done(now) && blocks < REFILL_BLOCKS) {
      await sendEmptyTx(sandbox.wallet, admin, sandbox.sponsoredFeePaymentMethod)
      blocks++
      now = await fx.capacity()
    }
    return { start, now, blocks }
  }

  beforeAll(async () => {
    await requireSandbox()
    sandbox = await setupOxideTokenSandbox({
      initialFundHuman: "5",
      caps: { rate: RATE, globalLimit: GLOBAL_LIMIT },
    })
    fx = portalFixture(sandbox)
    admin = sandbox.accounts[0]!
    recipient = sandbox.accounts[2]!
  }, SETUP_TIMEOUT)

  it(
    "a full bucket refuses an amount over its ceiling",
    async () => {
      const { now: full } = await progressUntil((s) => s.availableAtomic === GLOBAL_LIMIT)
      expect(full.availableAtomic).toBe(GLOBAL_LIMIT)
      const sipa = await fx.resolve(recipient, 2)
      const overCeiling = GLOBAL_LIMIT + 1n
      await fx.fundCredit(sipa.sipaAddress, overCeiling, await fx.depositFee())

      const { receipt } = await fx.failSweep(sipa)
      expect(await fx.availableAt(receipt.blockNumber)).toBe(GLOBAL_LIMIT)
    },
    TIMEOUT,
  )

  it(
    "a deposit that fit when funded waits after competing usage, keeps its funds, and is credited after the bucket refills",
    async () => {
      const fee = await fx.depositFee()
      const sipa = await fx.resolve(recipient, 1)

      // Funding: the amount fits the capacity read at that moment. The read reserves nothing.
      const atFunding = await fx.capacity()
      expect(atFunding.rateAtomicPerSecond).toBe(RATE)
      expect(atFunding.availableAtomic).toBeGreaterThanOrEqual(REQUIRED)
      await fx.fundCredit(sipa.sipaAddress, REQUIRED, fee)

      // Competing usage after the transfer leaves the deposit short.
      const beforeCompeting = await fx.capacity()
      await fx.depositDirect(beforeCompeting.availableAtomic - (REQUIRED - SHORTFALL))
      expect((await fx.capacity()).availableAtomic).toBeLessThan(REQUIRED)

      // The first sweep fails and rolls back; the funds stay at the deposit address.
      const blocked = await fx.failSweep(sipa)
      expect(classifyPortalCapError(blocked.err)).toBeUndefined()
      expect(await fx.availableAt(blocked.receipt.blockNumber)).toBeLessThan(REQUIRED)
      expect(await fx.balanceOf(sipa.sipaAddress)).toBe(REQUIRED + fee)

      // Refill: only chain progress, no clock warp. Each empty L2 tx mines L1 blocks at later times.
      const { start, now, blocks } = await progressUntil((s) => s.availableAtomic >= REQUIRED)
      console.log(
        `[depositCapacity] refill: ${blocks} L2 blocks, L1 ${start.blockNumber}->${now.blockNumber}, ` +
          `${now.blockTimestamp - start.blockTimestamp}s, ` +
          `available ${start.availableAtomic}->${now.availableAtomic} of ${REQUIRED} required`,
      )
      expect(now.availableAtomic).toBeGreaterThanOrEqual(REQUIRED)

      // Processing: the same deploy-and-sweep now succeeds and the portal credits the whole amount.
      const receipt = await fx.send(await fx.sweepCall(sipa))
      expect(receipt.status).toBe("success")
      const sweeps = await readSweepEvents(fx.publicClient, sipa.sipaAddress)
      expect(sweeps).toHaveLength(1)
      expect(sweeps[0]!.amount).toBe(REQUIRED)
      expect(await fx.balanceOf(sipa.sipaAddress)).toBe(0n)

      // Credit observed on L2.
      const messageKey = await readDepositMessageKey(
        fx.publicClient,
        fx.portal,
        sweeps[0]!.txHash,
        sweeps[0]!.index,
      )
      expect(messageKey).not.toBeNull()
      await waitForSandboxL1ToL2Message(sandbox.node, messageKey!, { timeoutSeconds: 300 })
      const before = await sandbox.tokenService.getBalance(recipient)
      await sandbox.wallet.atAnchor(
        () =>
          sandbox.tokenContract
            .withWallet(sandbox.wallet)
            .methods.store_deposit(
              new Fr(sweeps[0]!.index),
              sweeps[0]!.amount,
              recipient.getAddress(),
              sipa.resolution.messageSecret,
            )
            .simulate({ from: recipient.getAddress() }),
        { fresh: true },
      )
      expect((await sandbox.tokenService.getBalance(recipient)) - before).toBe(REQUIRED)
    },
    RACE_TIMEOUT,
  )
})
