/**
 * Phase-2 seed — runs in the v4-pinned worktree (copied there with `oxideStackHarness.ts`
 * by `run-migration-tests.sh`), against the harness's node-v4 (:8080).
 *
 * Gives the migration alpha account a PORTAL-BACKED balance: deploys the local TEE portal
 * stack (LocalTeeSigner + self-issued Nitro attestation — no enclave) on the harness anvil,
 * deploys AssertedToken on v4, funds the account via a real L1 deposit → L2 claim, and
 * sends a couple of asserted transfers. Persists everything the post-cutover exit needs:
 * account secrets, the TEE secp key (LocalTeeSigner is reconstructable from it), portal +
 * ERC20 + L2 token addresses, and the PXE data directory (the exit reuses the same store
 * so the notes don't depend on re-sync discovery).
 *
 * Gated on MIGRATION_ASSERTED_SEED=1.
 */
import { describe, it, expect } from "vitest"
import { mkdirSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { dirname } from "node:path"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getSponsoredFeePaymentMethod } from "@obsidion/sdk-impl-v4"
import { DEFAULT_CONTRACTS, TokenService } from "@obsidion/sdk-impl-v4"
import { PaylinkService } from "@obsidion/sdk-impl-v4"
import { sendEmptyTxs } from "@obsidion/sdk-impl-v4/utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "@obsidion/sdk-impl-v4"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { Buffer32 } from "@aztec/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { computeRecipientHash } from "@oxide/oxide-lib/content_hash.js"
import { OxidePortalEventsAbi } from "@oxide/l1-contracts"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { getContract } from "viem"
import type { Address } from "viem"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
} from "./_vendored/utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "./_vendored/utils/tee/oxidePortalHarness.js"
import {
  MIGRATION_RELAYER_KEY,
  deployHarnessTeePortalStack,
  setupHarnessWallet,
} from "./_vendored/migration/oxideStackHarness.js"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const PXE_DIR = process.env.MIGRATION_PXE_DIR
const ENABLED = process.env.MIGRATION_ASSERTED_SEED === "1" && !!HANDOFF && !!PXE_DIR

const SEED_TIMEOUT = 3_600_000

const FUND_AMOUNT = 1_000_000n // 1 USDC at 6 decimals
const TRANSFER_HUMAN = "0.1"
const NUM_TRANSFERS = 2
const DECIMALS = 6
// Unclaimed direct paylink escrow carried across the migration. Chosen so the account
// remainder (FUND − transfers − DIRECT = 500000) and the escrow are both non-zero.
const DIRECT_ESCROW = 300_000n
// Swept-but-never-claimed deposit carried across the migration (frozen-deposit refund substrate).
// Never enters the L2 balance — it stays an unconsumed L1→L2 message behind the portal.
const UNCLAIMED_DEPOSIT = 200_000n

const erc20ApproveAbi = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const

describe.skipIf(!ENABLED)("migration phase-2 seed: asserted balance on v4", () => {
  it(
    "funds the alpha account with portal-backed AssertedToken and transfers",
    async () => {
      const { node, wallet, contractService } = await setupHarnessWallet({
        proverEnabled: true,
        dataDirectory: PXE_DIR,
      })
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

      // Migration account + a recipient for the transfers (receive-only: no deploy needed).
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      const secretKey = Fr.random()
      const account = await wallet.createObsidionAccount(secretKey, authProvider)
      const recipient = await wallet.createObsidionAccount(
        Fr.random(),
        new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()),
      )

      // TEE signer whose secp key WE own, so the post-cutover exit can reconstruct it.
      const teeSecretKey = Buffer32.fromBuffer(randomBytes(32))
      const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
      let teeSigner = new LocalTeeSigner(teeSecretKey, {
        l1Portal: TeeEthAddress.ZERO,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Bridge: AztecAddress.ZERO,
        rollupVersion,
      })

      const oxideStack = await deployHarnessTeePortalStack(node, teeSigner, MIGRATION_RELAYER_KEY)

      const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
      const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
      const tokenContract = await tokenService.deployToken(
        portalEth,
        "USD Coin",
        "USDC",
        DECIMALS,
        {
          deployerAccount: account,
        },
      )

      // Dual-tree: v5 oxide renamed the signer's context setter
      // withPortalContext(PortalContext{l2Portal}) -> withBridgeContext(BridgeContext{l2Bridge});
      // fields are otherwise identical. Feature-detect so this seed runs against
      // either the frozen v4 snapshot (withPortalContext) or a v5 stack.
      const l1Portal = TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
      const l1ChainId = BigInt(L1_CHAIN_ID.LOCAL)
      const signer = teeSigner as unknown as {
        withBridgeContext?: (c: unknown) => typeof teeSigner
        withPortalContext?: (c: unknown) => typeof teeSigner
      }
      teeSigner =
        typeof signer.withBridgeContext === "function"
          ? signer.withBridgeContext({ l1Portal, l1ChainId, l2Bridge: tokenContract.address, rollupVersion })
          : signer.withPortalContext!({ l1Portal, l1ChainId, l2Portal: tokenContract.address, rollupVersion })
      tokenService.setTeeSigner(teeSigner)

      await contractService.setContractAddress(
        DEFAULT_CONTRACTS.assertedToken,
        tokenContract.address,
      )
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      await initializePortalAndRegisterTeeForAssertedToken({
        teeSigner,
        oxideStack,
        l2BridgeAddress: tokenContract.address,
        wallet,
        relayerAccount: account,
        feePaymentMethod: sponsoredFeePaymentMethod,
        bridgeArtifact,
      })

      // Real L1 deposit → L2 claim into the migration account.
      const bridgeSharedSecret = Fr.random()
      await l1DepositAndClaimPrivateBalance({
        oxideStack,
        wallet,
        feePaymentMethod: sponsoredFeePaymentMethod,
        claimSender: account,
        recipient: account.getAddress(),
        amount: FUND_AMOUNT,
        sharedSecretFr: bridgeSharedSecret,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        teeSigner,
        tokenContract,
      })

      // A few asserted transfers — the "sent transactions on v4" with the real token.
      const resolveSpendMetadata = await account.makeSpendMetadataResolver()
      const txHashes: string[] = []
      for (let i = 0; i < NUM_TRANSFERS; i++) {
        const result = await tokenService.sendToken(recipient.getAddress(), TRANSFER_HUMAN, {
          userAccount: account,
          resolveSpendMetadata,
        })
        const receipt: any = await result.txPromise
        const txHash = receipt?.txHash ?? receipt?.receipt?.txHash
        if (txHash) txHashes.push(String(txHash))
      }
      expect(txHashes.length).toBe(NUM_TRANSFERS)

      const balance = await tokenService.getBalance(account)
      const transferredOut = BigInt(NUM_TRANSFERS) * BigInt(Number(TRANSFER_HUMAN) * 10 ** DECIMALS)
      expect(balance).toBe(FUND_AMOUNT - transferredOut)

      // --- One direct paylink left UNCLAIMED across cutover. `createPaylinkContract`
      // auto-generates the paylink key material and returns `taggingSecret`; we persist
      // {secret, taggingSecret, initHash, txHash, amount} so the exit can rebuild the paylink
      // resolver + escrow note. `as any` bridges the alpha↔ch/v5 PaylinkService arg-shape
      // divergence — this spec only runs in the v4/alpha tree (ch/v5 skips it via env gate).
      // The 6-arg alpha ctor is (wallet, sender, tokenService, contractService, registryAddress?,
      // teeSigner?); the 7-arg ch/v5 form would drop teeSigner and fail getTeeSigner() at runtime.
      const paylinkService: any = new PaylinkService(
        wallet,
        account,
        tokenService,
        contractService,
        undefined,
        teeSigner,
      )
      const until = BigInt(Math.floor(Date.now() / 1000) + 30 * 86_400)

      const directParams = await paylinkService.createPaylinkContract(
        {
          amount: DIRECT_ESCROW,
          hash: 0n,
          token: tokenContract.address,
          from_claimable: 0n,
          until_claimable: until,
        },
        DEFAULT_CONTRACTS.paylinkDirect,
        { resolveSpendMetadata },
      )

      // createPaylinkContract is NO_WAIT — advance the chain until the escrow settles.
      const accountRemainder = FUND_AMOUNT - transferredOut - DIRECT_ESCROW
      let postEscrow = await tokenService.getBalance(account)
      for (let i = 0; postEscrow !== accountRemainder && i < 30; i++) {
        await sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod)
        postEscrow = await tokenService.getBalance(account)
      }
      expect(postEscrow).toBe(accountRemainder)

      const paylinks = [
        {
          type: DEFAULT_CONTRACTS.paylinkDirect,
          secret: directParams.secret.toString(),
          taggingSecret: directParams.taggingSecret?.toString() ?? null,
          initHash: directParams.initHash.toString(),
          txHash: directParams.txHash,
          amount: DIRECT_ESCROW.toString(),
        },
      ]

      // --- One deposit left swept-but-UNCLAIMED across cutover. A direct portal.deposit
      // produces the same L1→L2 message shape a relayer sweep does; no claim ever runs, so
      // after freeze only `refundFrozenDeposit` can move it. All L1 txs from the relayer EOA
      // (acct0 belongs to the sequencers).
      const relayerAddr = oxideStack.relayerWallet.account!.address
      await mintTestTokens(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        oxideStack.l1Deployment.testToken as Address,
        relayerAddr,
        UNCLAIMED_DEPOSIT,
      )
      const erc20 = getContract({
        address: oxideStack.l1Deployment.testToken as Address,
        abi: erc20ApproveAbi,
        client: { public: oxideStack.publicClient, wallet: oxideStack.relayerWallet },
      })
      const approveHash = await erc20.write.approve(
        [oxideStack.l1Deployment.tokenPortal as Address, UNCLAIMED_DEPOSIT],
        { account: oxideStack.relayerWallet.account!, chain: oxideStack.relayerWallet.chain },
      )
      await oxideStack.publicClient.waitForTransactionReceipt({ hash: approveHash })

      const unclaimedSecret = Fr.random()
      const unclaimedHash = computeRecipientHash(unclaimedSecret, account.getAddress())
      const { event: unclaimedEvent } = await oxideStack.l1Deployment.portal.deposit(
        unclaimedHash,
        UNCLAIMED_DEPOSIT,
        { waitForReceipt: true },
      )
      expect(unclaimedEvent).toBeDefined()

      // The refund proof verifies at the freeze archive — a PROVEN checkpoint — so "message
      // ready" (consumability) is not enough. Wait for a membership witness at the proven tip;
      // without it the deposit is unprocessed-deposit territory and the exit leg fails.
      let provenWitness: unknown
      for (let i = 0; !provenWitness && i < 90; i++) {
        await sendEmptyTxs(wallet, account, 2, sponsoredFeePaymentMethod)
        const proven = await node.getProvenBlockNumber()
        if (proven > 0) {
          provenWitness = await node
            .getL1ToL2MessageMembershipWitness(proven, unclaimedEvent!.messageKey)
            .catch(() => undefined)
        }
      }
      expect(provenWitness).toBeDefined()

      // Negative-test inputs: the funding deposit WAS claimed, so a refund build for it must
      // fail. Its Deposit event is read off L1 here — the vendored funding helper discards it
      // and its source is frozen upstream.
      const fundingHash = computeRecipientHash(bridgeSharedSecret, account.getAddress())
      const depositEventAbi = OxidePortalEventsAbi.find(
        (e) => e.type === "event" && e.name === "Deposit",
      )
      const fundingLogs = await oxideStack.publicClient.getLogs({
        address: oxideStack.l1Deployment.tokenPortal as Address,
        event: depositEventAbi as any,
        args: { recipientHash: fundingHash.toString() as `0x${string}` },
        fromBlock: "earliest",
      })
      expect(fundingLogs.length).toBe(1)
      const fundingArgs = (fundingLogs[0] as any).args as { key: `0x${string}`; index: bigint }

      const migratedTotal = accountRemainder + DIRECT_ESCROW + UNCLAIMED_DEPOSIT

      const l2BlockHeight = await node.getBlockNumber()

      mkdirSync(dirname(HANDOFF!), { recursive: true })
      writeFileSync(
        HANDOFF!,
        JSON.stringify(
          {
            nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
            secretKey: secretKey.toString(),
            signingKey: signingKey.toString("hex"),
            accountAddress: account.getAddress().toString(),
            teeSecretKey: teeSecretKey.toString(),
            rollupVersion: rollupVersion.toString(),
            tokenPortal: oxideStack.l1Deployment.tokenPortal,
            testToken: oxideStack.l1Deployment.testToken,
            tokenL2: tokenContract.address.toString(),
            pxeDataDirectory: PXE_DIR,
            decimals: DECIMALS,
            // Account-held remainder after the escrows; migratedTotal adds back the escrow AND
            // the unclaimed deposit (which never entered the L2 balance).
            remainingBalance: postEscrow.toString(),
            paylinks,
            unclaimedDeposit: {
              messageSecret: unclaimedSecret.toString(),
              messageKey: unclaimedEvent!.messageKey.toString(),
              leafIndex: unclaimedEvent!.leafIndex.toString(),
              amount: UNCLAIMED_DEPOSIT.toString(),
            },
            fundingDeposit: {
              messageSecret: bridgeSharedSecret.toString(),
              messageKey: fundingArgs.key,
              leafIndex: fundingArgs.index.toString(),
              amount: FUND_AMOUNT.toString(),
            },
            migratedTotal: migratedTotal.toString(),
            txHashes,
            l2BlockHeight,
          },
          null,
          2,
        ),
      )
    },
    SEED_TIMEOUT,
  )
})
