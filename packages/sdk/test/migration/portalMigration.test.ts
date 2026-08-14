/**
 * Same-rollup portal migration: portal A → portal B.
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
 * The invariants this pins:
 *   1. Two portal stacks coexist on ONE rollup, each bound to its own L2 token, with the pairing
 *      readable from L1 (`L2_PORTAL()`).
 *   2. Both stacks escrow the SAME underlying ERC20 — the precondition that makes exit-then-enter
 *      value-preserving. A future deployment that changed the underlying would break the migration,
 *      so the wallet must check this rather than assume it.
 *   3. One PXE + one account holds independent balances on both token instances, and value moves
 *      A → B without loss.
 *
 * NOT covered: the L1 finalization leg (`OxidePortal.withdraw`). Building its args needs archived
 * tx effects plus outbox membership witnesses, which only oxide's relayer produces — this tree
 * carries the read side alone (`L1WithdrawalFinalizationReader`). Step 4 below therefore stands in
 * for it, and the burn is still asserted to leave portal A's escrow untouched, so a wrong-portal
 * withdrawal cannot pass silently. A relayer-backed variant belongs in a shell harness like
 * `run-migration-tests.sh`, not a vitest.
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee/testing"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { parseUnits } from "viem"
import type { Address } from "viem"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

import {
  type AssertedTokenContract,
  type ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
} from "../../src/index.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  setupAssertedTokenSandbox,
  type SandboxTeePortalStack,
} from "../utils/assertedTokenOxideSandbox.js"
import { deployHarnessTeePortalStack, erc20BalanceOf } from "./oxideStackHarness.js"

/** The L1 address the exit releases to. Fixed, non-zero — the withdraw circuit rejects zero. */
const EXIT_RECIPIENT = EthAddress.fromString(`0x${"22".repeat(20)}`)

/** Portal deploy + TEE registration + two proving runs; the sandbox is the slow part. */
const STEP_TIMEOUT = 3_600_000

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

  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  let stackA: SandboxTeePortalStack
  let tokenServiceA: TokenService
  let tokenA: AssertedTokenContract

  let stackB: SandboxTeePortalStack
  let tokenServiceB: TokenService
  let tokenB: AssertedTokenContract
  let teeSignerB: LocalTeeSigner

  /** Funded on token A in `beforeAll`; the full amount must land on token B. */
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
    // `fundPrivateBalance` credits the relayer account (index 0), so that is the migrating holder.
    holder = sandbox.accounts[0]!
    migratedAmount = parseUnits("500", tokenDecimals)

    // ---- Deployment B: same rollup, same underlying ERC20, fresh portal + L2 token. ----
    const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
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

    // Deployed through a service bound to A's address; the returned instance is what B's own
    // service is then pinned to, so neither service ever resolves the other's token.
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

    // The registry slot is single-valued, so pointing it at B is what a rolled manifest does. A's
    // service keeps working because it captured its address at create time — that is invariant 3.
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
    "moves the full balance from portal A to portal B with one account and one PXE",
    async () => {
      // ---- 1. Opening state: everything on A, nothing on B. ----
      expect(await tokenServiceA.getBalance(holder)).toBe(migratedAmount)
      expect(await tokenServiceB.getBalance(holder)).toBe(0n)

      const portalA = stackA.l1Deployment.tokenPortal as Address
      const escrowBefore = await erc20BalanceOf(
        stackA.publicClient,
        stackA.l1Deployment.testToken as Address,
        portalA,
      )

      // ---- 2. Exit A. The burn reads token A's own immutable portal, so it can only ever
      //         message portal A — no client-side portal argument exists to get wrong. ----
      const exit = await tokenServiceA.exitToL1Private(EXIT_RECIPIENT, migratedAmount.toString(), {
        userAccount: holder,
        useRawAmount: true,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      const settled = await exit.txPromise
      expect(settled.amount).toBe(migratedAmount)
      expect(await tokenServiceA.getBalance(holder)).toBe(0n)

      // ---- 3. The escrow is untouched until L1 finalization runs. A burn that had messaged the
      //         WRONG portal would look identical on L2, so pin the escrow rather than the L2 side. ----
      expect(
        await erc20BalanceOf(
          stackA.publicClient,
          stackA.l1Deployment.testToken as Address,
          portalA,
        ),
      ).toBe(escrowBefore)

      // ---- 4. Stand-in for the relayer's `OxidePortal.withdraw` + the user's re-deposit (see the
      //         header note). Mints B's escrow rather than routing A's, so this asserts the L2
      //         entry path on a second deployment, not the L1 release. ----
      await l1DepositAndClaimPrivateBalance({
        oxideStack: stackB,
        wallet,
        feePaymentMethod: sponsoredFeePaymentMethod,
        claimSender: holder,
        recipient: holder.getAddress(),
        amount: migratedAmount,
        sharedSecretFr: Fr.random(),
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        teeSigner: teeSignerB,
        tokenContract: tokenB,
      })

      // ---- 5. Full value on B, nothing stranded on A. ----
      expect(await tokenServiceB.getBalance(holder)).toBe(migratedAmount)
      expect(await tokenServiceA.getBalance(holder)).toBe(0n)
    },
    STEP_TIMEOUT,
  )
})
