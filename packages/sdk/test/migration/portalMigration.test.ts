/**
 * Same-rollup portal migration across successive oxide deployments A → B → C, via withdraw-to-SIPA.
 *
 * Distinct from the v4→v5 specs beside it. There the ROLLUP changes, which forces a frozen code
 * snapshot, a second PXE and pinned contract class ids. Here only the oxide DEPLOYMENT rolls — same
 * rollup, same node, same PXE, same artifacts — so the whole `GenerationStack` seam is unnecessary
 * and this is a plain sandbox spec.
 *
 * What forces a new L2 token on a new portal: the oxide token's `portal_address` is a
 * `PublicImmutable` set in its constructor, and it is read for both directions (`message_portal` on
 * withdraw, `store_deposit` on deposit-consume). An existing token instance can therefore only ever
 * talk to its original portal. The portal side is symmetric — `initialize(_l2Portal)` is one-shot.
 *
 * The migration itself is `IntraRollupMigrationService.migrate` — burn on the retiring token naming
 * a predicted new-deployment SIPA as the L1 recipient, TEE-signed finalization through
 * `Pool.processWithdrawals` on the retiring portal, CREATE2 SIPA deploy, `SIPA.sweep` →
 * `Pool.relayedDeposit` → new portal `deposit`, private claim on the new token.
 *
 * Scenarios, in order:
 *   - a withdrawal burned on A but not yet finalized is left alone by a partial A → B migration and
 *     still finalizes afterwards;
 *   - a SIPA swept into A before the roll but never claimed is recoverable from broadcaster note +
 *     L1 logs + absent nullifier alone (front-core's scanner inputs; no wallet deposit storage);
 *   - after a SECOND roll to C, the balance still stranded on A and the balance on B both drain
 *     into C — every historic deployment is migrated, not just the most recent one.
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee/testing"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { retryUntil } from "@aztec/foundation/retry"
import { TxHash } from "@aztec/stdlib/tx"
import { resolveBurnCheckpointArchive } from "@oxide/oxide-client/archive_ref.js"
import { buildProcessWithdrawalRequest } from "@oxide/oxide-client/atlatl/process_withdrawal_request.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  PoolContract,
  deployDepositFeeStore,
  deployDepositSubsidyManager,
  deployWithdrawalSubsidyManager,
  encodeDeploySIPA,
  encodeSweep,
} from "@oxide/l1-contracts"
import { parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { L1_CHAIN_ID, L1_RPC_URL, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

import { Fr } from "@aztec/aztec.js/fields"
import { secp256k1 } from "@noble/curves/secp256k1"

import {
  type OxideTokenContract,
  type ContractService,
  DEFAULT_CONTRACTS,
  buildSipaBroadcast,
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  IntraRollupMigrationService,
  type IntraRollupMigrationResult,
  isSipaDepositClaimed,
  readDepositMessageKey,
  readSweepEvents,
  SIPABroadcasterContract,
  type SelfResolvedSipa,
  type SipaK1Point,
  SipaSelfResolver,
  TokenService,
} from "../../src/index.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  initializePortalAndRegisterTeeForOxideToken,
  setupOxideTokenSandbox,
  type SandboxTeePortalStack,
} from "../utils/oxideTokenSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { deployHarnessTeePortalStack, erc20BalanceOf } from "./oxideStackHarness.js"

/** Portal deploys + TEE registrations + several proving runs; the sandbox is the slow part. */
const STEP_TIMEOUT = 3_600_000

/** Mirrors `DEPOSIT_FEE` in oxide's DepositFeeStore.sol (0.25 in an 18-decimal token) — a
 *  test-side cross-check of the service's on-chain fee read. */
const DEPOSIT_FEE = 25n * 10n ** 16n
/** Independent portal-A deposit left in the inbox across the deployment change. */
const REFUNDABLE_DEPOSIT_AMOUNT = 10n * 10n ** 18n
/** Plain withdrawal burned on A before the first migration and finalized only after it. */
const IN_FLIGHT_WITHDRAWAL = 50n * 10n ** 18n
/** Explicit partial A → B amount; the rest stays stranded on A until the roll to C. */
const FIRST_MIGRATION_AMOUNT = 300n * 10n ** 18n
/** Unrelated EOA receiving the in-flight withdrawal. */
const WITHDRAW_EOA = ("0x" + "99".repeat(20)) as Address

/** `L2_PORTAL()` — the portal's one-shot binding to its L2 counterpart. */
const l2PortalAbi = [
  {
    type: "function",
    name: "L2_PORTAL",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "bytes32" }],
  },
] as const

/** One oxide deployment: portal + L2 token + TEE signer + the SIPA wiring the resolver hands out. */
interface Deployment {
  stack: SandboxTeePortalStack
  token: OxideTokenContract
  tokenService: TokenService
  teeSigner: LocalTeeSigner
  feeStore: Address
  subsidyManager: Address
  withdrawalSubsidyManager: Address
}

describe("same-rollup portal migration: A → B → C", () => {
  let node: AztecNode
  let wallet: ObsidionWalletTest
  let contractService: ContractService
  let holder: BaseAccount
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let tokenDecimals: number
  let rollupVersion: bigint
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let extendedClient: ExtendedViemWalletClient
  /** Shared underlying ERC20 — value continuity across every deployment. */
  let underlying: Address
  let relayerAddr: Address

  let A: Deployment
  let B: Deployment
  let C: Deployment

  /** SIPA chain facts for the independent, pre-migration portal-A deposit. */
  let refundableSipa: SelfResolvedSipa
  let refundableScanRange: { fromBlock: bigint; toBlock: bigint }
  /** Real Publisher used as the chain/PXE source of truth for the refundable portal-A SIPA. */
  let broadcaster: SIPABroadcasterContract

  /** Claim inputs for the swept-unclaimed portal-A SIPA, pinned by the discovery test. */
  let refundableClaim: { sharedSecretSalt: Fr; amount: bigint; inboxIndex: bigint }

  /** Funded on token A in `beforeAll`. */
  let initialBalance: bigint
  let inFlightBurnTxHash: string

  /** Fee store + portal-bound subsidy managers. `Pool.relayedDeposit` rejects zero for either;
   *  unfunded managers → subsidy 0, which is fine, the fee leg still runs. */
  async function wireSipa(stack: SandboxTeePortalStack) {
    const feeStore = (await deployDepositFeeStore(extendedClient)).toString() as Address
    const priceFeed = (
      await deployL1Contract(extendedClient, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
        8,
        3000_00000000n,
      ])
    ).address
    const relayer = TeeEthAddress.fromString(stack.relayerWallet.account!.address)
    const portal = TeeEthAddress.fromString(stack.l1Deployment.tokenPortal)
    const subsidyManager = (
      await deployDepositSubsidyManager(extendedClient, relayer, portal, priceFeed)
    ).toString() as Address
    const withdrawalSubsidyManager = (
      await deployWithdrawalSubsidyManager(extendedClient, relayer, portal, priceFeed)
    ).toString() as Address
    return { feeStore, subsidyManager, withdrawalSubsidyManager }
  }

  /** A fresh deployment on the shared ERC20. Re-points the registry slot at its token, as a rolled
   *  manifest does — callers must re-pin any service for an older token by explicit address. */
  async function rollDeployment(symbol: string, deployer: TokenService): Promise<Deployment> {
    let teeSigner = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: AztecAddress.ZERO,
      rollupVersion,
    })
    const stack = await deployHarnessTeePortalStack(
      node,
      teeSigner,
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      underlying,
    )
    const wiring = await wireSipa(stack)

    // NOTE: deployToken re-pins `deployer` to the new token AND writes the registry slot.
    const token = await deployer.deployToken(
      EthAddress.fromString(stack.l1Deployment.tokenPortal),
      symbol,
      symbol,
      tokenDecimals,
      { deployerAccount: holder },
    )
    teeSigner = teeSigner.withPortalContext({
      l1Portal: TeeEthAddress.fromString(stack.l1Deployment.tokenPortal),
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: token.address,
      rollupVersion,
    })
    await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, token.address)
    await initializePortalAndRegisterTeeForOxideToken({
      teeSigner,
      oxideStack: stack,
      l2BridgeAddress: token.address,
      wallet,
      relayerAccount: holder,
      feePaymentMethod: sponsoredFeePaymentMethod,
      bridgeArtifact: await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
    })
    const tokenService = await TokenService.create(wallet, holder, token.address, teeSigner)
    return { stack, token, tokenService, teeSigner, ...wiring }
  }

  /** Finalization stand-in: production leaves this to oxide's relayer; the sandbox has none. The
   *  burn carries the standard processor tip, so it goes through Pool.processWithdrawals. Retries
   *  until the burn's checkpoint is proven — the receipt lands before the witness is available. */
  async function finalizeOn(dep: Deployment, burnTxHash: string): Promise<void> {
    const txHash = TxHash.fromString(burnTxHash)
    const ctx = {
      portal: dep.stack.l1Deployment.portal,
      chain: node,
      signer: dep.teeSigner,
      l2Token: dep.token.address,
    }
    const request = await retryUntil(
      async () => {
        try {
          return await buildProcessWithdrawalRequest(ctx, {
            txHash,
            archiveRoot: await resolveBurnCheckpointArchive(node, txHash),
            withdrawalIndex: 0,
          })
        } catch (error) {
          if (!String(error).includes("membership witness not available")) throw error
          return undefined
        }
      },
      "awaitBurnCheckpoint",
      { deadline: new Date(Date.now() + STEP_TIMEOUT) },
    )
    await new PoolContract(extendedClient, dep.stack.l1Deployment.pool).processWithdrawals(
      TeeEthAddress.fromString(dep.stack.l1Deployment.tokenPortal),
      TeeEthAddress.fromString(dep.withdrawalSubsidyManager),
      [request],
      { waitForReceipt: true, gas: 8_000_000n },
    )
  }

  /** Relayer stand-in: wait for the withdrawal to fund the SIPA, then deploy + sweep it into `dep`. */
  async function sweepInto(dep: Deployment, sipa: SelfResolvedSipa): Promise<void> {
    const deadline = Date.now() + STEP_TIMEOUT
    while ((await erc20BalanceOf(dep.stack.publicClient, underlying, sipa.sipaAddress)) === 0n) {
      if (Date.now() >= deadline) throw new Error("stand-in: SIPA never funded")
      await new Promise((r) => setTimeout(r, 2_000))
    }
    const deployHash = await extendedClient.sendTransaction({
      to: dep.stack.l1Deployment.sipaFactory as Address,
      data: encodeDeploySIPA(sipa.sipaArgs),
    })
    await extendedClient.waitForTransactionReceipt({ hash: deployHash })
    const sweepHash = await extendedClient.sendTransaction({
      to: sipa.sipaAddress,
      data: encodeSweep({
        token: underlying,
        relayer: relayerAddr,
        subsidyManager: dep.subsidyManager,
        intentData: sipa.intent.intentData,
        proofs: sipa.intent.proofs,
      }),
    })
    await extendedClient.waitForTransactionReceipt({ hash: sweepHash })
  }

  /** Drive the service `from` → `to`. `amount` omitted exercises the full-balance default. */
  async function migrate(
    from: Deployment,
    to: Deployment,
    amount?: bigint,
  ): Promise<IntraRollupMigrationResult> {
    // Self-resolution keys, as the receive flow builds them: the account's stealth scalar × the
    // new deployment's resolver public key (a fresh keypair here — the spec claims directly).
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(Fr.random().toBigInt()).toAffine()
    const resolverPub: SipaK1Point = { x: resolverPoint.x, y: resolverPoint.y }
    const service = new IntraRollupMigrationService({
      node,
      fromTokenService: from.tokenService,
      toTokenService: to.tokenService,
      from: { portal: from.stack.l1Deployment.tokenPortal as Hex },
      selfResolver: new SipaSelfResolver(Fr.random().toBigInt(), resolverPub),
      to: {
        portal: to.stack.l1Deployment.tokenPortal as Hex,
        sipaFactory: to.stack.l1Deployment.sipaFactory as Hex,
        pool: to.stack.l1Deployment.pool as Hex,
        depositFeeStore: to.feeStore as Hex,
      },
      publicClient: from.stack.publicClient,
    })
    // The broadcast seam launches the sweep stand-in WITHOUT awaiting it — the real broadcast
    // returns once the address is published, long before the relayer acts.
    let relayerRun: Promise<void> | undefined
    const result = await service.migrate({
      account: holder,
      amount,
      broadcastSipa: async (sipa) => {
        relayerRun = sweepInto(to, sipa)
      },
      finalizeWithdrawal: ({ burnTxHash }) => finalizeOn(from, burnTxHash),
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      waitForL1ToL2Message: (messageHash, timeoutSeconds) =>
        waitForSandboxL1ToL2Message(wallet, holder, messageHash, {
          timeoutSeconds,
          feePaymentMethod: sponsoredFeePaymentMethod,
        }),
      timeoutMs: STEP_TIMEOUT,
    })
    await relayerRun
    return result
  }

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "500" })
    ;({
      node,
      wallet,
      contractService,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      tokenDecimals,
      sponsoredFeePaymentMethod,
    } = sandbox)
    // `fundPrivateBalance` credits the relayer account (index 0), so that is the migrating holder.
    holder = sandbox.accounts[0]!
    initialBalance = parseUnits("500", tokenDecimals)
    rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
    underlying = sandbox.oxideStack.l1Deployment.testToken as Address

    extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      createEthereumChain([L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
    )
    relayerAddr = extendedClient.account!.address as Address

    A = {
      stack: sandbox.oxideStack,
      token: sandbox.tokenContract,
      tokenService: sandbox.tokenService,
      teeSigner: sandbox.teeSigner,
      ...(await wireSipa(sandbox.oxideStack)),
    }

    const broadcasterArtifact = await getSipaBroadcasterArtifact()
    broadcaster = (
      await SIPABroadcasterContract.deploy(wallet, broadcasterArtifact).send({
        from: holder.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })
    ).contract
    await wallet.registerContract(
      (await node.getContract(broadcaster.address))!,
      broadcasterArtifact,
    )

    // ---- Independent refundable deposit: broadcast + sweep into A, but never claim it. ----
    // This happens before B is deployed, so it is genuinely old-portal inbox state rather than
    // the migration exit SIPA created by IntraRollupMigrationService below.
    const refundableResolverPoint = secp256k1.ProjectivePoint.BASE.multiply(
      Fr.random().toBigInt(),
    ).toAffine()
    const refundableSipaResolver = new SipaSelfResolver(Fr.random().toBigInt(), {
      x: refundableResolverPoint.x,
      y: refundableResolverPoint.y,
    })
    const preMigrationBlock = await node.getBlock("latest" as never)
    if (!preMigrationBlock) throw new Error("portal migration test: no L2 block")
    refundableSipa = await refundableSipaResolver.resolveAddress({
      user: holder.getAddress(),
      day: Number(preMigrationBlock.header.globalVariables.timestamp / 86_400n),
      nonce: 1,
      publicClient: A.stack.publicClient,
      sipaFactory: A.stack.l1Deployment.sipaFactory as Address,
      depositPool: A.stack.l1Deployment.pool as Address,
      depositFeeStore: A.feeStore,
      rollupVersion,
    })
    await buildSipaBroadcast(broadcaster, {
      recipient: holder.getAddress(),
      sharedSecretSalt: refundableSipa.resolution.messageSecret,
      implementation: EthAddress.fromString(refundableSipa.sipaArgs.implementation),
      recoveryAddress: EthAddress.fromString(refundableSipa.sipaArgs.recoveryAddress),
      depositPool: EthAddress.fromString(refundableSipa.sipaArgs.depositPool),
      depositFeeStore: EthAddress.fromString(refundableSipa.sipaArgs.depositFeeStore),
      resweepable: refundableSipa.sipaArgs.resweepable,
      intent: refundableSipa.intent,
    }).send({ from: holder.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })

    const refundableFromBlock = await A.stack.publicClient.getBlockNumber({ cacheTime: 0 })
    await mintTestTokens(
      A.stack.relayerWallet,
      A.stack.publicClient,
      underlying,
      refundableSipa.sipaAddress,
      REFUNDABLE_DEPOSIT_AMOUNT,
    )
    const refundableDeployReceipt = await extendedClient.waitForTransactionReceipt({
      hash: await extendedClient.sendTransaction({
        to: A.stack.l1Deployment.sipaFactory as Address,
        data: encodeDeploySIPA(refundableSipa.sipaArgs),
      }),
    })
    expect(refundableDeployReceipt.status).toBe("success")
    const refundableSweepReceipt = await extendedClient.waitForTransactionReceipt({
      hash: await extendedClient.sendTransaction({
        to: refundableSipa.sipaAddress,
        data: encodeSweep({
          token: underlying,
          relayer: relayerAddr,
          subsidyManager: A.subsidyManager,
          intentData: refundableSipa.intent.intentData,
          proofs: refundableSipa.intent.proofs,
        }),
      }),
    })
    expect(refundableSweepReceipt.status).toBe("success")
    refundableScanRange = {
      fromBlock: refundableFromBlock,
      toBlock: refundableSweepReceipt.blockNumber,
    }

    // ---- In-flight withdrawal: burned on A now, finalized only after the first migration. ----
    inFlightBurnTxHash = (
      await (
        await A.tokenService.exitToL1Private(
          EthAddress.fromString(WITHDRAW_EOA),
          IN_FLIGHT_WITHDRAWAL.toString(),
          {
            userAccount: holder,
            useRawAmount: true,
            resolveSpendMetadata,
            resolveDepositSpendMetadata,
          },
        )
      ).txPromise
    ).txHash

    // ---- Deployment B: same rollup, same underlying ERC20, fresh portal + L2 token. ----
    B = await rollDeployment("BOLD", A.tokenService)
    // Re-pin A by explicit address — the wallet's historic-drain shape: a service created with an
    // explicit address holds it; one created without captures whatever the registry had.
    A.tokenService = await TokenService.create(wallet, holder, A.token.address, A.teeSigner)
  }, STEP_TIMEOUT)

  it("binds each portal to its own L2 token over one shared underlying ERC20", async () => {
    expect(A.stack.l1Deployment.tokenPortal.toLowerCase()).not.toBe(
      B.stack.l1Deployment.tokenPortal.toLowerCase(),
    )
    expect(A.token.address.toString()).not.toBe(B.token.address.toString())
    // The wallet's exit-then-enter route is only value-preserving while this holds.
    expect(B.stack.l1Deployment.testToken.toLowerCase()).toBe(underlying.toLowerCase())

    // Read the pairing back off L1 rather than trusting the deploy helper.
    const [boundA, boundB] = await Promise.all(
      [A, B].map((d) =>
        d.stack.publicClient.readContract({
          address: d.stack.l1Deployment.tokenPortal as Address,
          abi: l2PortalAbi,
          functionName: "L2_PORTAL",
        }),
      ),
    )
    expect(String(boundA).toLowerCase()).toBe(A.token.address.toString().toLowerCase())
    expect(String(boundB).toLowerCase()).toBe(B.token.address.toString().toLowerCase())
  })

  it(
    "migrates part of A → B without touching the in-flight withdrawal, which still finalizes",
    async () => {
      const portalA = A.stack.l1Deployment.tokenPortal as Address
      const afterBurn = initialBalance - IN_FLIGHT_WITHDRAWAL
      expect(await A.tokenService.getBalance(holder)).toBe(afterBurn)
      expect(await B.tokenService.getBalance(holder)).toBe(0n)
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, WITHDRAW_EOA)).toBe(0n)
      const escrowABefore = await erc20BalanceOf(A.stack.publicClient, underlying, portalA)
      const relayerBefore = await erc20BalanceOf(A.stack.publicClient, underlying, relayerAddr)

      const result = await migrate(A, B, FIRST_MIGRATION_AMOUNT)

      expect(result.grossAmount).toBe(FIRST_MIGRATION_AMOUNT)
      expect(result.forwardedAmount).toBe(
        FIRST_MIGRATION_AMOUNT - WITHDRAW_PROCESSOR_TIP - DEPOSIT_FEE,
      )
      expect(await B.tokenService.getBalance(holder)).toBe(result.forwardedAmount)
      expect(await A.tokenService.getBalance(holder)).toBe(afterBurn - FIRST_MIGRATION_AMOUNT)
      // Escrow physically moved: A released only the migrated amount; the in-flight withdrawal's
      // escrow is still held and its recipient still empty.
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, portalA)).toBe(
        escrowABefore - FIRST_MIGRATION_AMOUNT,
      )
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, relayerAddr)).toBe(
        relayerBefore + WITHDRAW_PROCESSOR_TIP + DEPOSIT_FEE,
      )
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, result.sipaAddress)).toBe(0n)
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, WITHDRAW_EOA)).toBe(0n)

      // The earlier burn finalizes on portal A exactly as if no migration had happened.
      await finalizeOn(A, inFlightBurnTxHash)
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, WITHDRAW_EOA)).toBe(
        IN_FLIGHT_WITHDRAWAL - WITHDRAW_PROCESSOR_TIP,
      )
      expect(await erc20BalanceOf(A.stack.publicClient, underlying, portalA)).toBe(
        escrowABefore - FIRST_MIGRATION_AMOUNT - IN_FLIGHT_WITHDRAWAL,
      )
    },
    STEP_TIMEOUT,
  )

  it("surfaces the unclaimed portal-A SIPA from broadcaster note + L1 logs alone", async () => {
    // No SIPADepositStore record was ever written. Pin the three chain facts consumed by
    // front-core's deriveRefundableSipaSources + scanRefundableDeposits; the web migration E2E
    // invokes those abstractions, and sdk must not import front-core back.
    const notes = await fetchSipaNotes(broadcaster, holder.getAddress())
    const refundableNote = notes.find(
      (note) =>
        note.sharedSecretSalt.toString() === refundableSipa.resolution.messageSecret.toString(),
    )
    expect(refundableNote).toBeDefined()

    const sweeps = await readSweepEvents(
      A.stack.publicClient,
      refundableSipa.sipaAddress,
      refundableScanRange.fromBlock,
      refundableScanRange.toBlock,
    )
    expect(sweeps).toHaveLength(1)
    const sweep = sweeps[0]!
    expect(sweep.amount).toBe(REFUNDABLE_DEPOSIT_AMOUNT - DEPOSIT_FEE)
    expect(
      await readDepositMessageKey(
        A.stack.publicClient,
        A.stack.l1Deployment.tokenPortal,
        sweep.txHash,
        sweep.index,
      ),
    ).not.toBeNull()
    const depositMetadata = await resolveDepositSpendMetadata(holder.getAddress())
    expect(
      await isSipaDepositClaimed(node, {
        l1Portal: A.stack.l1Deployment.tokenPortal as Address,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Token: A.token.address,
        rollupVersion,
        recipient: holder.getAddress(),
        messageSecret: refundableNote!.sharedSecretSalt,
        amount: sweep.amount,
        inboxIndex: sweep.index,
        masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey,
      }),
    ).toBe(false)
    refundableClaim = {
      sharedSecretSalt: refundableNote!.sharedSecretSalt,
      amount: sweep.amount,
      inboxIndex: sweep.index,
    }
  })

  it(
    "recovers the unclaimed portal-A SIPA: a private claim on the retired token makes it balance",
    async () => {
      const before = await A.tokenService.getBalance(holder)
      // The sweep's L1→L2 message ripened long ago (the A→B migration mined many blocks since).
      await A.tokenService.claimSweptDeposit({
        ...refundableClaim,
        recipient: holder.getAddress(),
      })
      expect(await A.tokenService.getBalance(holder)).toBe(before + refundableClaim.amount)
      // The claim is a PXE-side capsule write; its deposit nullifier reaches L2 only when the
      // claimed notes are spent — asserted after the A → C drain below.
    },
    STEP_TIMEOUT,
  )

  it(
    "after a second roll to C, drains both the stranded A balance and the B balance into C",
    async () => {
      C = await rollDeployment("COLD", B.tokenService)
      B.tokenService = await TokenService.create(wallet, holder, B.token.address, B.teeSigner)

      const strandedOnA = await A.tokenService.getBalance(holder)
      const onB = await B.tokenService.getBalance(holder)
      // What was left after the partial A→B migration, plus the SIPA deposit claimed above.
      expect(strandedOnA).toBe(
        initialBalance -
          IN_FLIGHT_WITHDRAWAL -
          FIRST_MIGRATION_AMOUNT +
          (REFUNDABLE_DEPOSIT_AMOUNT - DEPOSIT_FEE),
      )
      expect(onB).toBeGreaterThan(0n)
      expect(await C.tokenService.getBalance(holder)).toBe(0n)

      // Each historic deployment drains straight to current — A never passes through B.
      const fromA = await migrate(A, C)
      const fromB = await migrate(B, C)

      expect(fromA.grossAmount).toBe(strandedOnA)
      expect(fromB.grossAmount).toBe(onB)
      // The drain spent the claimed SIPA deposit, so its nullifier is now live on L2.
      const depositMetadata = await resolveDepositSpendMetadata(holder.getAddress())
      expect(
        await isSipaDepositClaimed(node, {
          l1Portal: A.stack.l1Deployment.tokenPortal as Address,
          l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
          l2Token: A.token.address,
          rollupVersion,
          recipient: holder.getAddress(),
          messageSecret: refundableClaim.sharedSecretSalt,
          amount: refundableClaim.amount,
          inboxIndex: refundableClaim.inboxIndex,
          masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey,
        }),
      ).toBe(true)
      expect(await A.tokenService.getBalance(holder)).toBe(0n)
      expect(await B.tokenService.getBalance(holder)).toBe(0n)
      expect(await C.tokenService.getBalance(holder)).toBe(
        fromA.forwardedAmount + fromB.forwardedAmount,
      )
      // Both retired portals are fully drained — the claimed SIPA deposit left A with the rest.
      expect(
        await erc20BalanceOf(
          C.stack.publicClient,
          underlying,
          A.stack.l1Deployment.tokenPortal as Address,
        ),
      ).toBe(0n)
      expect(
        await erc20BalanceOf(
          C.stack.publicClient,
          underlying,
          B.stack.l1Deployment.tokenPortal as Address,
        ),
      ).toBe(0n)
    },
    STEP_TIMEOUT,
  )
})
