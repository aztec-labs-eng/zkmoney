/**
 * Same-rollup portal migration: portal A → portal B, via withdraw-to-SIPA.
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
 * The migration itself is `IntraRollupMigrationService.migrate` — burn on token A naming a
 * predicted deployment-B SIPA as the L1 recipient, TEE-signed finalization through
 * `Pool.processWithdrawals` on portal A, CREATE2 SIPA deploy, `SIPA.sweep` →
 * `Pool.relayedDeposit` → `portalB.deposit`, private claim on token B. Before deployment B exists,
 * the fixture also broadcasts, funds and sweeps a separate SIPA into portal A without claiming it.
 * After the deployment changes, the test pins the old deposit's broadcaster note, bounded L1 logs
 * and absent live nullifier — the real chain inputs consumed by front-core's recovery scanner and
 * its web E2E. This verifies the scanner can rely on chain/PXE state rather than wallet deposit
 * storage without importing front-core back into sdk. The spec also drives the migration service
 * once and pins value continuity end to end.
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
  encodeDeploySIPAContract,
  encodeSweep,
} from "@oxide/l1-contracts"
import { parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { L1_CHAIN_ID, L1_RPC_URL, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

import { Fr } from "@aztec/aztec.js/fields"
import { secp256k1 } from "@noble/curves/secp256k1"

import {
  type AssertedTokenContract,
  type ContractService,
  DEFAULT_CONTRACTS,
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  IntraRollupMigrationService,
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
  initializePortalAndRegisterTeeForAssertedToken,
  setupAssertedTokenSandbox,
  type SandboxTeePortalStack,
} from "../utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { deployHarnessTeePortalStack, erc20BalanceOf } from "./oxideStackHarness.js"

/** Portal deploy + TEE registration + two proving runs; the sandbox is the slow part. */
const STEP_TIMEOUT = 3_600_000

/** Mirrors `DEPOSIT_FEE` in oxide's DepositFeeStore.sol (0.25 in an 18-decimal token) — a
 *  test-side cross-check of the service's on-chain fee read. */
const DEPOSIT_FEE = 25n * 10n ** 16n
/** Independent portal-A deposit left in the inbox across the deployment change. */
const REFUNDABLE_DEPOSIT_AMOUNT = 10n * 10n ** 18n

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

describe("same-rollup portal migration: portal A → portal B", () => {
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

  let stackA: SandboxTeePortalStack
  let tokenServiceA: TokenService
  let tokenA: AssertedTokenContract
  /** Stack A's registered TEE signer — signs the real withdrawal finalization on portal A. */
  let teeSignerA: LocalTeeSigner
  /** SIPA wiring and chain facts for the independent, pre-migration portal-A deposit. */
  let feeStoreA: Address
  let subsidyManagerA: Address
  let withdrawalSubsidyManagerA: Address
  let refundableSipa: SelfResolvedSipa
  let refundableScanRange: { fromBlock: bigint; toBlock: bigint }

  let stackB: SandboxTeePortalStack
  let tokenServiceB: TokenService
  let tokenB: AssertedTokenContract
  let teeSignerB: LocalTeeSigner
  /** SIPA wiring for deployment B: fee store + a subsidy manager bound to portal B. */
  let feeStoreB: Address
  let subsidyManagerB: Address
  /** Real Publisher used as the chain/PXE source of truth for the refundable portal-A SIPA. */
  let broadcaster: SIPABroadcasterContract

  /** Funded on token A in `beforeAll`; must land on token B minus the processor tip and sweep fee. */
  let migratedAmount: bigint

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "500" })
    ;({
      node,
      wallet,
      contractService,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      tokenDecimals,
      sponsoredFeePaymentMethod,
    } = sandbox)
    stackA = sandbox.oxideStack
    tokenServiceA = sandbox.tokenService
    tokenA = sandbox.tokenContract
    teeSignerA = sandbox.teeSigner
    // `fundPrivateBalance` credits the relayer account (index 0), so that is the migrating holder.
    holder = sandbox.accounts[0]!
    migratedAmount = parseUnits("500", tokenDecimals)
    rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)

    extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      createEthereumChain([L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    const broadcasterArtifact = await getSipaBroadcasterArtifact()
    const deployedBroadcaster = await SIPABroadcasterContract.deploy(
      wallet,
      broadcasterArtifact,
    ).send({
      from: holder.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    broadcaster = deployedBroadcaster.contract
    const broadcasterInstance = await node.getContract(broadcaster.address)
    await wallet.registerContract(broadcasterInstance!, broadcasterArtifact)

    // ---- Independent refundable deposit: broadcast + sweep into A, but never claim it. ----
    // This happens before B is deployed, so it is genuinely old-portal inbox state rather than
    // the migration exit SIPA created by IntraRollupMigrationService below.
    feeStoreA = (await deployDepositFeeStore(extendedClient)).toString() as Address
    const priceFeedA = (
      await deployL1Contract(extendedClient, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
        8,
        3000_00000000n,
      ])
    ).address
    subsidyManagerA = (
      await deployDepositSubsidyManager(
        extendedClient,
        TeeEthAddress.fromString(stackA.relayerWallet.account!.address),
        TeeEthAddress.fromString(stackA.l1Deployment.tokenPortal),
        priceFeedA,
      )
    ).toString() as Address
    withdrawalSubsidyManagerA = (
      await deployWithdrawalSubsidyManager(
        extendedClient,
        TeeEthAddress.fromString(stackA.relayerWallet.account!.address),
        TeeEthAddress.fromString(stackA.l1Deployment.tokenPortal),
        priceFeedA,
      )
    ).toString() as Address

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
      publicClient: stackA.publicClient,
      accountRegistry: stackA.l1Deployment.accountRegistry as Address,
      depositPool: stackA.l1Deployment.pool as Address,
      depositFeeStore: feeStoreA,
      rollupVersion,
    })
    await broadcaster.methods
      .broadcast_sipa(
        holder.getAddress(),
        refundableSipa.resolution.messageSecret,
        EthAddress.fromString(refundableSipa.sipaArgs.recoveryAddress),
        EthAddress.fromString(refundableSipa.sipaArgs.depositPool),
        EthAddress.fromString(refundableSipa.sipaArgs.depositFeeStore),
        refundableSipa.sipaArgs.resweepable,
      )
      .send({
        from: holder.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })

    const refundableFromBlock = await stackA.publicClient.getBlockNumber({ cacheTime: 0 })
    await mintTestTokens(
      stackA.relayerWallet,
      stackA.publicClient,
      stackA.l1Deployment.testToken,
      refundableSipa.sipaAddress,
      REFUNDABLE_DEPOSIT_AMOUNT,
    )
    const refundableDeployHash = await extendedClient.sendTransaction({
      to: stackA.l1Deployment.accountRegistry as Address,
      data: encodeDeploySIPAContract(refundableSipa.sipaArgs),
    })
    const refundableDeployReceipt = await extendedClient.waitForTransactionReceipt({
      hash: refundableDeployHash,
    })
    expect(refundableDeployReceipt.status).toBe("success")
    const refundableSweepHash = await extendedClient.sendTransaction({
      to: refundableSipa.sipaAddress,
      data: encodeSweep({
        token: stackA.l1Deployment.testToken,
        relayer: extendedClient.account!.address,
        subsidyManager: subsidyManagerA,
      }),
    })
    const refundableSweepReceipt = await extendedClient.waitForTransactionReceipt({
      hash: refundableSweepHash,
    })
    expect(refundableSweepReceipt.status).toBe("success")
    refundableScanRange = {
      fromBlock: refundableFromBlock,
      toBlock: refundableSweepReceipt.blockNumber,
    }

    // ---- Deployment B: same rollup, same underlying ERC20, fresh portal + L2 token. ----
    teeSignerB = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: AztecAddress.ZERO,
      rollupVersion,
    })

    stackB = await deployHarnessTeePortalStack(
      node,
      teeSignerB,
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      // Value continuity: B escrows the exact ERC20 A releases.
      stackA.l1Deployment.testToken as Address,
    )

    // The SIPA sweep wiring the resolver would normally hand out for deployment B:
    // `Pool.relayedDeposit` rejects zero for either, and the subsidy manager is bound to portal B
    // at construction. Unfunded manager → subsidy 0, which is fine; the fee leg still runs.
    feeStoreB = (await deployDepositFeeStore(extendedClient)).toString() as Address
    const priceFeed = (
      await deployL1Contract(extendedClient, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
        8,
        3000_00000000n,
      ])
    ).address
    subsidyManagerB = (
      await deployDepositSubsidyManager(
        extendedClient,
        TeeEthAddress.fromString(stackB.relayerWallet.account!.address),
        TeeEthAddress.fromString(stackB.l1Deployment.tokenPortal),
        priceFeed,
      )
    ).toString() as Address

    // NOTE: deployToken re-pins the deploying service to the new token AND writes the registry
    // slot — after this call tokenServiceA points at B until re-created below.
    tokenB = await tokenServiceA.deployToken(
      EthAddress.fromString(stackB.l1Deployment.tokenPortal),
      "BOLD",
      "BOLD",
      tokenDecimals,
      { deployerAccount: holder },
    )

    teeSignerB = teeSignerB.withPortalContext({
      l1Portal: TeeEthAddress.fromString(stackB.l1Deployment.tokenPortal),
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: tokenB.address,
      rollupVersion,
    })

    // The registry slot is single-valued and deployToken already pointed it at B — what a rolled
    // manifest does. Restated here so the intent survives a deployToken refactor.
    await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenB.address)
    await initializePortalAndRegisterTeeForAssertedToken({
      teeSigner: teeSignerB,
      oxideStack: stackB,
      l2BridgeAddress: tokenB.address,
      wallet,
      relayerAccount: holder,
      feePaymentMethod: sponsoredFeePaymentMethod,
      bridgeArtifact: await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken),
    })

    tokenServiceB = await TokenService.create(wallet, holder, tokenB.address, teeSignerB)
    // Re-pin A's service to token A by explicit address — the wallet's legacy-drain shape: a
    // service created with an explicit address holds it; one created without captures whatever
    // the registry had at create time.
    tokenServiceA = await TokenService.create(wallet, holder, tokenA.address, teeSignerA)
  }, STEP_TIMEOUT)

  it("binds each portal to its own L2 token over one shared underlying ERC20", async () => {
    expect(stackA.l1Deployment.tokenPortal.toLowerCase()).not.toBe(
      stackB.l1Deployment.tokenPortal.toLowerCase(),
    )
    expect(tokenA.address.toString()).not.toBe(tokenB.address.toString())

    // Invariant 2 — the wallet's exit-then-enter route is only value-preserving while this holds.
    expect(stackA.l1Deployment.testToken.toLowerCase()).toBe(
      stackB.l1Deployment.testToken.toLowerCase(),
    )

    // Invariant 1 — read the pairing back off L1 rather than trusting the deploy helper.
    const [boundA, boundB] = await Promise.all(
      [stackA, stackB].map((stack) =>
        stack.publicClient.readContract({
          address: stack.l1Deployment.tokenPortal as Address,
          abi: l2PortalAbi,
          functionName: "L2_PORTAL",
        }),
      ),
    )
    expect(String(boundA).toLowerCase()).toBe(tokenA.address.toString().toLowerCase())
    expect(String(boundB).toLowerCase()).toBe(tokenB.address.toString().toLowerCase())
  })

  it(
    "migrates the full balance A → B through IntraRollupMigrationService",
    async () => {
      const underlying = stackA.l1Deployment.testToken as Address
      const relayerAddr = extendedClient.account!.address as Address
      const portalA = stackA.l1Deployment.tokenPortal as Address

      // Opening state: everything on A, nothing on B.
      expect(await tokenServiceA.getBalance(holder)).toBe(migratedAmount)
      expect(await tokenServiceB.getBalance(holder)).toBe(0n)
      const escrowABefore = await erc20BalanceOf(stackA.publicClient, underlying, portalA)
      const relayerBefore = await erc20BalanceOf(stackB.publicClient, underlying, relayerAddr)

      // Self-resolution keys, as the receive flow builds them: the account's stealth scalar ×
      // deployment B's resolver public key (a fresh keypair here — no registry record is needed
      // for pure derivation, and the spec claims directly rather than via discovery).
      const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(
        Fr.random().toBigInt(),
      ).toAffine()
      const resolverPub: SipaK1Point = { x: resolverPoint.x, y: resolverPoint.y }
      const selfResolver = new SipaSelfResolver(Fr.random().toBigInt(), resolverPub)

      const migration = new IntraRollupMigrationService({
        node,
        fromTokenService: tokenServiceA,
        toTokenService: tokenServiceB,
        from: { portal: stackA.l1Deployment.tokenPortal as Hex },
        selfResolver,
        to: {
          portal: stackB.l1Deployment.tokenPortal as Hex,
          accountRegistry: stackB.l1Deployment.accountRegistry as Hex,
          pool: stackB.l1Deployment.pool as Hex,
          depositFeeStore: feeStoreB as Hex,
        },
        publicClient: stackA.publicClient,
      })

      // Finalization stand-in: production leaves this to oxide's relayer; the sandbox has none.
      // This withdrawal carries the standard processor tip, so it must use Pool.processWithdrawals
      // rather than the portal's zero-tip-only direct withdraw entrypoint. Local-network
      // checkpoints are proven synchronously; there is no burn-checkpoint polling loop here.
      const finalizeStandIn = async ({ burnTxHash }: { burnTxHash: string }): Promise<void> => {
        const txHash = TxHash.fromString(burnTxHash)
        const finalizeCtx = {
          portal: stackA.l1Deployment.portal,
          chain: node,
          signer: teeSignerA,
          l2Token: tokenA.address,
        }
        const request = await buildProcessWithdrawalRequest(finalizeCtx, {
          txHash,
          archiveRoot: await resolveBurnCheckpointArchive(node, txHash),
          withdrawalIndex: 0,
        })
        await new PoolContract(extendedClient, stackA.l1Deployment.pool).processWithdrawals(
          TeeEthAddress.fromString(stackA.l1Deployment.tokenPortal),
          TeeEthAddress.fromString(withdrawalSubsidyManagerA),
          [request],
          { waitForReceipt: true, gas: 8_000_000n },
        )
      }

      // Relayer stand-in: production broadcasts via proof + ClaimFPC and oxide's relayer sweeps;
      // here the broadcast hands the address to this local stand-in, which does what the relayer
      // would — wait for the withdrawal to fund the SIPA, then deploy + sweep it into portal B.
      const relayerStandIn = async (sipa: SelfResolvedSipa): Promise<void> => {
        const standInDeadline = Date.now() + STEP_TIMEOUT
        while ((await erc20BalanceOf(stackB.publicClient, underlying, sipa.sipaAddress)) === 0n) {
          if (Date.now() >= standInDeadline) throw new Error("stand-in: SIPA never funded")
          await new Promise((r) => setTimeout(r, 2_000))
        }
        const deployHash = await extendedClient.sendTransaction({
          to: stackB.l1Deployment.accountRegistry as Address,
          data: encodeDeploySIPAContract(sipa.sipaArgs),
        })
        await extendedClient.waitForTransactionReceipt({ hash: deployHash })
        const sweepHash = await extendedClient.sendTransaction({
          to: sipa.sipaAddress,
          data: encodeSweep({
            token: underlying,
            relayer: relayerAddr,
            subsidyManager: subsidyManagerB,
          }),
        })
        await extendedClient.waitForTransactionReceipt({ hash: sweepHash })
      }

      // `amount` omitted: exercises the full-balance default. The broadcast seam launches the
      // stand-in WITHOUT awaiting the sweep — the real broadcast returns once the address is
      // published, long before the relayer acts.
      let relayerRun: Promise<void> | undefined
      const result = await migration.migrate({
        account: holder,
        broadcastSipa: async (sipa) => {
          relayerRun = relayerStandIn(sipa)
        },
        finalizeWithdrawal: finalizeStandIn,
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

      // The old deployment has now been replaced and no SIPADepositStore record was ever written.
      // Pin the three chain facts consumed by front-core's deriveRefundableSipaSources +
      // scanRefundableDeposits abstractions. The web migration E2E invokes those abstractions; this
      // SDK-layer test owns the real portal fixture and must not import front-core back into sdk.
      const notes = await fetchSipaNotes(broadcaster, holder.getAddress())
      const refundableNote = notes.find(
        (note) =>
          note.sharedSecretSalt.toString() === refundableSipa.resolution.messageSecret.toString(),
      )
      expect(refundableNote).toBeDefined()

      const refundableSweeps = await readSweepEvents(
        stackA.publicClient,
        refundableSipa.sipaAddress,
        refundableScanRange.fromBlock,
        refundableScanRange.toBlock,
      )
      expect(refundableSweeps).toHaveLength(1)
      const refundableSweep = refundableSweeps[0]!
      expect(refundableSweep.amount).toBe(REFUNDABLE_DEPOSIT_AMOUNT - DEPOSIT_FEE)
      expect(
        await readDepositMessageKey(
          stackA.publicClient,
          stackA.l1Deployment.tokenPortal,
          refundableSweep.txHash,
          refundableSweep.index,
        ),
      ).not.toBeNull()
      const depositMetadata = await resolveDepositSpendMetadata(holder.getAddress())
      expect(
        await isSipaDepositClaimed(node, {
          l1Portal: stackA.l1Deployment.tokenPortal as Address,
          l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
          l2Token: tokenA.address,
          rollupVersion,
          recipient: holder.getAddress(),
          messageSecret: refundableNote!.sharedSecretSalt,
          amount: refundableSweep.amount,
          inboxIndex: refundableSweep.index,
          masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey,
        }),
      ).toBe(false)

      // Value continuity, end to end.
      expect(result.grossAmount).toBe(migratedAmount)
      expect(result.forwardedAmount).toBe(migratedAmount - WITHDRAW_PROCESSOR_TIP - DEPOSIT_FEE)
      expect(await tokenServiceB.getBalance(holder)).toBe(result.forwardedAmount)
      expect(await tokenServiceA.getBalance(holder)).toBe(0n)
      // Escrow physically moved: A released the burn amount, the processor tip and deposit fee
      // went to the relayer (not escrow), and the SIPA is drained.
      expect(await erc20BalanceOf(stackA.publicClient, underlying, portalA)).toBe(
        escrowABefore - migratedAmount,
      )
      expect(await erc20BalanceOf(stackB.publicClient, underlying, relayerAddr)).toBe(
        relayerBefore + WITHDRAW_PROCESSOR_TIP + DEPOSIT_FEE,
      )
      expect(await erc20BalanceOf(stackB.publicClient, underlying, result.sipaAddress)).toBe(0n)
    },
    STEP_TIMEOUT,
  )
})
