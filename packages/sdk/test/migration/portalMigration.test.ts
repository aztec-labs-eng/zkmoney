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
 * predicted deployment-B SIPA as the L1 recipient, TEE-signed `withdrawPublished` finalization on
 * portal A, CREATE2 SIPA deploy, `SIPA.sweep` → `Pool.relayedDeposit` → `portalB.deposit`, private
 * claim on token B. This spec stands up the two portal stacks, drives the service once, and pins
 * value continuity end to end. The step-by-step orchestration this file used to inline lives in
 * the service now.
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
import { withdrawPublished } from "@oxide/oxide-client/l1_operations.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  deployDepositFeeStore,
  deployDepositSubsidyManager,
  encodeDeploySIPAContract,
  encodeSweep,
} from "@oxide/l1-contracts"
import { parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"

import { Fr } from "@aztec/aztec.js/fields"
import { secp256k1 } from "@noble/curves/secp256k1"

import {
  type AssertedTokenContract,
  type ContractService,
  DEFAULT_CONTRACTS,
  IntraRollupMigrationService,
  type SelfResolvedSipa,
  type SipaK1Point,
  SipaSelfResolver,
  TokenService,
} from "../../src/index.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { sendEmptyTxs, waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  initializePortalAndRegisterTeeForAssertedToken,
  setupAssertedTokenSandbox,
  type SandboxTeePortalStack,
} from "../utils/assertedTokenOxideSandbox.js"
import { deployHarnessTeePortalStack, erc20BalanceOf } from "./oxideStackHarness.js"

/** Portal deploy + TEE registration + two proving runs; the sandbox is the slow part. */
const STEP_TIMEOUT = 3_600_000

/** Mirrors `DEPOSIT_FEE` in oxide's DepositFeeStore.sol (0.25 in an 18-decimal token) — a
 *  test-side cross-check of the service's on-chain fee read. */
const DEPOSIT_FEE = 25n * 10n ** 16n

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

  let stackB: SandboxTeePortalStack
  let tokenServiceB: TokenService
  let tokenB: AssertedTokenContract
  let teeSignerB: LocalTeeSigner
  /** SIPA wiring for deployment B: fee store + a subsidy manager bound to portal B. */
  let feeStoreB: Address
  let subsidyManagerB: Address

  /** Funded on token A in `beforeAll`; must land on token B minus the one sweep fee. */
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

    // ---- Deployment B: same rollup, same underlying ERC20, fresh portal + L2 token. ----
    rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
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
    extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      createEthereumChain([L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
    )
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

      // Finalization stand-in: production leaves this to oxide's relayer; the sandbox has none,
      // so the test submits `withdrawPublished` itself, retrying until the burn's checkpoint
      // proves. This is the only L1 signing in the flow — the service itself never signs.
      const finalizeStandIn = async ({ burnTxHash }: { burnTxHash: string }): Promise<void> => {
        const finalizeCtx = {
          portal: stackA.l1Deployment.portal,
          node,
          signer: teeSignerA,
          l2Token: tokenA.address,
        }
        const standInDeadline = Date.now() + STEP_TIMEOUT
        for (;;) {
          try {
            await withdrawPublished(
              finalizeCtx,
              { txHash: TxHash.fromString(burnTxHash), withdrawalIndex: 0 },
              { waitForReceipt: true },
            )
            return
          } catch (err) {
            if (Date.now() >= standInDeadline) throw err
            await sendEmptyTxs(wallet, holder, 1, sponsoredFeePaymentMethod)
          }
        }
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

      // Value continuity, end to end.
      expect(result.grossAmount).toBe(migratedAmount)
      expect(result.forwardedAmount).toBe(migratedAmount - DEPOSIT_FEE)
      expect(await tokenServiceB.getBalance(holder)).toBe(result.forwardedAmount)
      expect(await tokenServiceA.getBalance(holder)).toBe(0n)
      // Escrow physically moved: A released the burn amount, the fee went to the relayer (not
      // escrow), and the SIPA is drained.
      expect(await erc20BalanceOf(stackA.publicClient, underlying, portalA)).toBe(
        escrowABefore - migratedAmount,
      )
      expect(await erc20BalanceOf(stackB.publicClient, underlying, relayerAddr)).toBe(
        relayerBefore + DEPOSIT_FEE,
      )
      expect(await erc20BalanceOf(stackB.publicClient, underlying, result.sipaAddress)).toBe(0n)
    },
    STEP_TIMEOUT,
  )
})
