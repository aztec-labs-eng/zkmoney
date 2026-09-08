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
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { dirname } from "node:path"
import { EthCheatCodes, RollupCheatCodes } from "@aztec/ethereum/test"
import { computeClaimMessageHash, computeClaimMessageNullifier } from "@oxide/oxide-lib/hash.js"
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
import {
  OxidePortalEventsAbi,
  SIPAAbi,
  DepositSIPAAbi,
  DepositSIPABytecode,
  SubsidyManagerAbi,
  SubsidyManagerBytecode,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  RegistryAbi,
  deployContract,
  deployRegistryAndSIPAFactory,
  predictSIPA,
} from "@oxide/l1-contracts"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { getContract, parseEventLogs } from "viem"
import type { Address } from "viem"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
} from "./_vendored/utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "./_vendored/utils/tee/oxidePortalHarness.js"
import {
  MIGRATION_RELAYER_KEY,
  deployHarnessTeePortalStack,
  deriveEnclaveEncryptionKeypair,
  setupHarnessWallet,
} from "./_vendored/migration/oxideStackHarness.js"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const PXE_DIR = process.env.MIGRATION_PXE_DIR
const ENABLED = process.env.MIGRATION_ASSERTED_SEED === "1" && !!HANDOFF && !!PXE_DIR

const SEED_TIMEOUT = 3_600_000

// Amounts are at 18 decimals: TokenService fixes decimals via tokenDecimalsForNetwork (18 on
// every network) and never reads the on-chain view, so human amounts parse at 1e18.
const DECIMALS = 18
const FUND_AMOUNT = 1_000_000_000_000_000_000n // 1.0 token
const TRANSFER_HUMAN = "0.1"
const TRANSFER_AMOUNT = 100_000_000_000_000_000n // TRANSFER_HUMAN at DECIMALS
const NUM_TRANSFERS = 2
// Unclaimed direct paylink escrow carried across the migration. Chosen so the account
// remainder (FUND − transfers − DIRECT = 0.5) and the escrow are both non-zero.
const DIRECT_ESCROW = 300_000_000_000_000_000n
// Swept-but-never-claimed deposit carried across the migration (frozen-deposit refund substrate).
// Never enters the L2 balance — it stays an unconsumed L1→L2 message behind the portal.
const UNCLAIMED_DEPOSIT = 200_000_000_000_000_000n
// Claim-erased ("dave"): deposited + PROVEN, then claimed only in the unproven window behind the
// prove-ceiling, so at freeze the claim exists solely in erased history. Separate identity — his
// claim must not touch the alpha account's note set. His deposit arrives through a REAL SIPA
// sweep (deployed via the Registry, swept into the Pool), so this is the NET amount the Sweep
// log carries; the gross funding adds the implementation's sweep fee on top.
const DAVE_DEPOSIT = 150_000_000_000_000_000n
/** The sweep fee this seed's deposit implementation is deployed with. */
const SEED_DEPOSIT_FEE = 500_000_000_000_000_000n
const DAVE_TRANSFER_HUMAN = "0.05"
// Unprocessed absorption ("erin"): deposited under the ceiling; inbox subtree closed via cheat,
// absorption never proven. Recipient is the alpha account (she never claims — no extra identity).
const ERIN_DEPOSIT = 120_000_000_000_000_000n
// Inbox subtree size (oxide SUBTREE_SIZE): a deposit's checkpoint is leafIndex/1024 + 1.
const INBOX_SUBTREE_SIZE = 1024n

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

      // Real P-256 enclave-encryption key on the TEE binding (LocalTeeSigner's placeholder is
      // the zero point, which RemoteTeeSigner cannot HPKE-seal to). Derived from a persisted
      // seed so the exit's in-process enclave can reconstruct the private half.
      const enclaveEncryptionSeed = randomBytes(32)
      const enclaveEncryption = await deriveEnclaveEncryptionKeypair(enclaveEncryptionSeed)

      const oxideStack = await deployHarnessTeePortalStack(
        node,
        teeSigner,
        MIGRATION_RELAYER_KEY,
        undefined,
        enclaveEncryption.publicKey,
      )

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
      // registerTee must present the SAME enc key the fixture attests; the helper reads it off
      // the signer, so hand it a minimal view with the derived key (it only reads these three).
      const registrationTeeSigner = {
        publicKey: teeSigner.publicKey,
        ethAddress: teeSigner.ethAddress,
        encryptionPublicKey: enclaveEncryption.publicKey,
      } as any
      await initializePortalAndRegisterTeeForAssertedToken({
        teeSigner: registrationTeeSigner,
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
      const transferredOut = BigInt(NUM_TRANSFERS) * TRANSFER_AMOUNT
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
          masterSecret: Fr.random(),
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

      // ── Ceiling-staged categories: dave (claim-erased) and erin (unprocessed absorption).
      // Both need the harness state dir to reach the driver's prove-ceiling file.
      const harnessDir = process.env.MIGRATION_HARNESS_DIR
      expect(harnessDir, "MIGRATION_HARNESS_DIR must point at the dual-rollup harness").toBeTruthy()
      const v4Rollup: string = JSON.parse(
        readFileSync(`${harnessDir}/state/addresses.json`, "utf8"),
      ).v4.rollup
      const rollupCheats = new RollupCheatCodes(new EthCheatCodes(["http://localhost:8545"]), {
        rollupAddress: TeeEthAddress.fromString(v4Rollup),
      } as any)

      // dave's deposit must be PROVEN-absorbed first — the frozen-deposit refund needs message
      // inclusion at the freeze anchor; only his CLAIM goes into the unproven window.
      const daveSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const daveSecretKey = Fr.random()
      const dave = await wallet.createObsidionAccount(
        daveSecretKey,
        new EcdsaK256AlphaAuthProvider(daveSigningKey),
      )
      const daveMessageSecret = Fr.random()

      // dave arrives through the REAL relayer-shaped path: SIPA clone (via the Registry) swept
      // into the harness Pool, which escrows the net amount in the portal and emits the SIPA
      // `Sweep(index, amount)` log the production readers consume. One-time SIPA-side stack:
      // fee store + price feed + subsidy manager (deposit config zeroed → subsidy 0, no funding
      // needed) + Registry linked with SIPAFactory (verifier unused by deploySIPAContract).
      const relayerAccountOpts = {
        account: oxideStack.relayerWallet.account!,
        chain: oxideStack.relayerWallet.chain,
      }
      // The sweep fee is a constructor immutable on the implementation, so the seed reads it off
      // the same implementation its SIPAs derive against.
      const depositImplementation = await deployContract(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        DepositSIPAAbi,
        DepositSIPABytecode,
        [oxideStack.l1Deployment.pool as Address, SEED_DEPOSIT_FEE],
      )
      const priceFeed = await deployContract(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        MockV3AggregatorAbi,
        MockV3AggregatorBytecode,
        [8, 3_000_00000000n],
      )
      const subsidyManager = await deployContract(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        SubsidyManagerAbi,
        SubsidyManagerBytecode,
        [relayerAddr, oxideStack.l1Deployment.tokenPortal, priceFeed.toString()],
      )
      const { registry: sipaRegistry } = await deployRegistryAndSIPAFactory(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        relayerAddr,
        relayerAddr,
      )
      const depositFee = (await oxideStack.publicClient.readContract({
        address: depositImplementation.toString() as Address,
        abi: DepositSIPAAbi,
        functionName: "depositFee",
      })) as bigint
      const daveGross = DAVE_DEPOSIT + depositFee

      const daveRecipientHash = computeRecipientHash(daveMessageSecret, dave.getAddress())
      const daveSipaArgs = [
        daveRecipientHash.toString() as `0x${string}`,
        relayerAddr,
        rollupVersion,
        oxideStack.l1Deployment.pool as Address,
        feeStore.toString() as Address,
      ] as const
      const daveSipa = (await predictSIPA(
        oxideStack.publicClient,
        sipaRegistry.toString() as Address,
        ...daveSipaArgs,
      )) as Address
      const deploySipaHash = await oxideStack.relayerWallet.writeContract({
        address: sipaRegistry.toString() as Address,
        abi: RegistryAbi,
        functionName: "deploySIPAContract",
        args: [...daveSipaArgs],
        ...relayerAccountOpts,
      })
      await oxideStack.publicClient.waitForTransactionReceipt({ hash: deploySipaHash })

      // Fund the SIPA itself (senders pay the counterfactual address) and sweep.
      await mintTestTokens(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        oxideStack.l1Deployment.testToken as Address,
        daveSipa,
        daveGross,
      )
      const sweepHash = await oxideStack.relayerWallet.writeContract({
        address: daveSipa,
        abi: SIPAAbi,
        functionName: "sweep",
        args: [
          oxideStack.l1Deployment.testToken as Address,
          relayerAddr,
          subsidyManager.toString() as Address,
        ],
        ...relayerAccountOpts,
      })
      const sweepReceipt = await oxideStack.publicClient.waitForTransactionReceipt({
        hash: sweepHash,
      })
      const sweepLogs = parseEventLogs({
        abi: SIPAAbi,
        eventName: "Sweep",
        logs: sweepReceipt.logs,
      }) as any[]
      expect(sweepLogs.length).toBe(1)
      // The Sweep log's NET amount is the refundable escrow — gross minus the relayer fee.
      expect(BigInt(sweepLogs[0].args.amount)).toBe(DAVE_DEPOSIT)
      const depositLogs = (
        parseEventLogs({
          abi: OxidePortalEventsAbi,
          eventName: "Deposit",
          logs: sweepReceipt.logs,
        }) as any[]
      ).filter(
        (l) =>
          l.address.toLowerCase() === (oxideStack.l1Deployment.tokenPortal as string).toLowerCase(),
      )
      expect(depositLogs.length).toBe(1)
      expect(BigInt(depositLogs[0].args.index)).toBe(BigInt(sweepLogs[0].args.index))
      const daveEvent = {
        messageKey: Fr.fromString(depositLogs[0].args.key),
        leafIndex: BigInt(depositLogs[0].args.index),
      }

      let daveWitness: unknown
      for (let i = 0; !daveWitness && i < 90; i++) {
        await sendEmptyTxs(wallet, account, 2, sponsoredFeePaymentMethod)
        const proven = await node.getProvenBlockNumber()
        if (proven > 0) {
          daveWitness = await node
            .getL1ToL2MessageMembershipWitness(proven, daveEvent.messageKey)
            .catch(() => undefined)
        }
      }
      expect(daveWitness).toBeDefined()

      // ── Engage the prove-ceiling: pin v4's proven tip at the current checkpoint. From here
      // until the exit's freeze() the driver caps markAsProven; there is deliberately NO release
      // on failure paths (see harness/README.md — recovery is FORCE_SEED=1).
      const { proven: provenCheckpoint } = await rollupCheats.getTips()
      writeFileSync(
        `${harnessDir}/state/prove-ceiling-${v4Rollup.toLowerCase()}`,
        provenCheckpoint.toString(),
      )
      const provenBlockAtCeiling = Number(await node.getProvenBlockNumber())

      // dave claims and spends UNDER the ceiling — the claim nullifier lands in pending-only
      // history. His local state now says "claimed"; frozen history will disagree.
      await tokenContract
        .withWallet(wallet)
        .methods.store_unclaimed_deposit(
          new Fr(daveEvent.leafIndex),
          DAVE_DEPOSIT,
          dave.getAddress(),
          { message_secret: daveMessageSecret },
        )
        .simulate({ from: dave.getAddress() })
      const daveTokenService = await TokenService.create(wallet, dave, undefined, teeSigner)
      const daveResolve = await dave.makeSpendMetadataResolver()
      const daveTransfer = await daveTokenService.sendToken(
        recipient.getAddress(),
        DAVE_TRANSFER_HUMAN,
        { userAccount: dave, resolveSpendMetadata: daveResolve },
      )
      await daveTransfer.txPromise

      // Invariant: dave's claim nullifier is present at latest but absent at the pinned proven
      // tip (the low-nullifier witness query FAILS when the nullifier is in the tree).
      const daveMessageHash = computeClaimMessageHash(
        {
          l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
          l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
          l2Portal: tokenContract.address,
          rollupVersion,
        },
        {
          messageSecret: daveMessageSecret,
          recipient: dave.getAddress(),
          amount: DAVE_DEPOSIT,
          messageLeafIndex: new Fr(daveEvent.leafIndex),
        },
      )
      const daveNullifier = await computeClaimMessageNullifier(tokenContract.address, daveMessageHash)
      const daveAbsentAtProven = await node
        .getLowNullifierMembershipWitness(provenBlockAtCeiling, daveNullifier)
        .catch(() => undefined)
      expect(daveAbsentAtProven).toBeDefined()
      const davePresentAtLatest = await node
        .getLowNullifierMembershipWitness("latest", daveNullifier)
        .catch(() => undefined)
      expect(davePresentAtLatest).toBeUndefined()

      // erin: deposited under the ceiling, recipient = the alpha account. Close her inbox
      // subtree via the cheat (the L1 sibling path needs a fixed subtree) — absorption can then
      // only exist in unproven history.
      const erinSecret = Fr.random()
      await mintTestTokens(
        oxideStack.relayerWallet,
        oxideStack.publicClient,
        oxideStack.l1Deployment.testToken as Address,
        relayerAddr,
        ERIN_DEPOSIT,
      )
      const erinApprove = await erc20.write.approve(
        [oxideStack.l1Deployment.tokenPortal as Address, ERIN_DEPOSIT],
        { account: oxideStack.relayerWallet.account!, chain: oxideStack.relayerWallet.chain },
      )
      await oxideStack.publicClient.waitForTransactionReceipt({ hash: erinApprove })
      const { event: erinEvent } = await oxideStack.l1Deployment.portal.deposit(
        computeRecipientHash(erinSecret, account.getAddress()),
        ERIN_DEPOSIT,
        { waitForReceipt: true },
      )
      expect(erinEvent).toBeDefined()
      const erinCheckpoint = erinEvent!.leafIndex / INBOX_SUBTREE_SIZE + 1n
      let inboxInProgress = await rollupCheats.advanceInboxInProgress(1n)
      for (let i = 0; inboxInProgress <= erinCheckpoint && i < 8; i++) {
        inboxInProgress = await rollupCheats.advanceInboxInProgress(1n)
      }
      expect(inboxInProgress > erinCheckpoint).toBe(true)
      // A couple of pending blocks so the (unproven) L2 side absorbs the closed subtree.
      await sendEmptyTxs(wallet, account, 2, sponsoredFeePaymentMethod)
      const erinAtProven = await node
        .getL1ToL2MessageMembershipWitness(provenBlockAtCeiling, erinEvent!.messageKey)
        .catch(() => undefined)
      expect(erinAtProven).toBeUndefined()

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
            // Persisted so the exit's in-process enclave can rebuild the registered HPKE key.
            enclaveEncryptionSeed: enclaveEncryptionSeed.toString("hex"),
            // Claim-erased: locally claimed, but the claim exists only in erased history at
            // freeze — refundable via the frozen-deposit flavor with dave's own identity.
            // `amount` is the Sweep log's NET; `grossAmount` funded the SIPA (net + fee).
            daveDeposit: {
              secretKey: daveSecretKey.toString(),
              signingKey: daveSigningKey.toString("hex"),
              address: dave.getAddress().toString(),
              messageSecret: daveMessageSecret.toString(),
              messageKey: daveEvent.messageKey.toString(),
              leafIndex: daveEvent.leafIndex.toString(),
              amount: DAVE_DEPOSIT.toString(),
              grossAmount: daveGross.toString(),
              sipaAddress: daveSipa,
              sweepTxHash: sweepHash,
            },
            // Unprocessed absorption: subtree closed, absorption unproven; recipient is the
            // alpha account, so the exit reuses its derived key material.
            erinDeposit: {
              messageSecret: erinSecret.toString(),
              messageKey: erinEvent!.messageKey.toString(),
              leafIndex: erinEvent!.leafIndex.toString(),
              amount: ERIN_DEPOSIT.toString(),
              checkpoint: erinCheckpoint.toString(),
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
