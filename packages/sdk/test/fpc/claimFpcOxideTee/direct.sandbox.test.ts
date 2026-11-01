/**
 * ClaimFPC sponsorship × TEE-attested OxideToken: the composition the web
 * paylink rail runs on. A DIRECT paylink holding the REAL (oxide/asserted)
 * token is created AND claimed under ClaimFPC sponsorship, with the TEE
 * signing pipeline riding the wallet's staged execution (single sim) —
 * `buildSponsoredTeeOperation`.
 *
 * Batch shapes:
 *   create: [authorize_intents(pull), deposit, announce, publish_da]
 *   claim:  [authorize_intents(claim), claim,   publish_da]
 *
 * Also the sponsored transfer, withdraw and swap `claim_to_l1` on the same token. One of the
 * ClaimFPC × OxideToken TEE files that run side by side against one sandbox; see ./suite.ts.
 */
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { TxHash, type Capsule } from "@aztec-labs/stdlib/tx"
import type { Address } from "viem"
import {
  deployContract,
  deploySwapEscrowFactory,
  predictSwapEscrowAddress,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import { planSwapOnWithdraw } from "../../../src/index.js"
import { readEscrowL1Claim } from "../../utils/paylink/paylinkL1Claim.js"
import { escrowTerms } from "../../utils/paylink/escrowTerms.js"
import {
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import type { Operation } from "../../../src/oxide/index.js"
import { buildOperationCall } from "../../../src/services/paylink/claim/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "../../../src/services/paylink/claim/paylinkSpendMetadata.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import type { SpendMetadataResolver } from "../../../src/oxide/index.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import { TIMEOUT, getChainTimestamp, waitForPaylinkDepositMined } from "../../utils/index.js"
import { type ClaimFPCFixture, classWitnessFor } from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import { emptyTransferMeta, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { buildTokenOperationCall } from "../../../src/services/tee/tokenOperationCall.js"
import { planWithdrawal } from "../../../src/services/withdrawal/plainWithdrawal.js"
import {
  L1_RECIPIENT,
  PAYLINK_AMOUNT,
  intentsAuthWitHash,
  linkAnnounce,
  plainWithdrawal,
  setupOxideTeeSuite,
  type OxideTeeSuite,
} from "./suite.js"

describe("ClaimFPC × OxideToken TEE (sponsored paylink on the real token)", () => {
  let sandbox: OxideTeeSuite["sandbox"]
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  beforeAll(async () => {
    ;({
      sandbox,
      fpc,
      rail,
      user,
      userAuthProvider,
      accountContract,
      paylinkArtifact,
      accountWitness,
      userSpendResolver,
    } = await setupOxideTeeSuite({ subscribedUser: true }))
  }, TIMEOUT)

  it(
    "sponsored create + sponsored claim of a REAL-token paylink, TEE-attested, single sim each",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      // ── Sponsored CREATE on the oxide token ─────────────────────────────
      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        fallbackSecret: Fr.random(),
      })
      const depositArgs = [
        PAYLINK_AMOUNT,
        0n,
        untilClaimable,
        untilClaimable,
        tokenContract.address,
        userAddr,
        emptyTransferMeta(),
      ]
      const instance = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
        salt: new Fr(0n),
        publicKeys: paylinkKeys.publicKeys,
      })
      await registerPaylinkContractWithKeys({
        wallet,
        instance,
        artifact: paylinkArtifact,
        keyMaterial: paylinkKeys,
      })
      // The deposit tags every note it mints (the escrow's balance note AND the
      // funder's change note) as sender = the escrow (`set_sender_for_tags`), and
      // oxide-token notes ride the custom message handler — discovered ONLY via
      // sender tags, never via own-tx tracking. Without this the minting PXE
      // itself never sees them.
      await wallet.registerSender(instance.address)
      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const paylinkWitness = await classWitnessFor(instance)

      const pull = tokenContract.methods.transfer!(
        userAddr,
        instance.address,
        PAYLINK_AMOUNT,
        emptyTransferMeta(),
        0,
      )
      const pullIntent = await computeAuthWitMessageHash(
        { caller: instance.address, action: pull },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const createAuthCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([pullIntent])).request()
      ).calls[0]!
      const createWitness = await userAuthProvider.createAuthWit(
        await intentsAuthWitHash(user, [pullIntent]),
      )

      const createOp = await buildSponsoredTeeOperation(
        { wallet, node },
        {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          policy: rail.policy,
          user: userAddr,
          tokenContract: tokenContract as unknown as Contract,
          signer: teeSigner,
          operations: [
            {
              kind: "outerCall",
              interaction: escrow.methods.deposit!(...depositArgs),
              additionalScopes: [instance.address],
            },
          ],
          buildOperationCall,
          resolveSpendMetadata: userSpendResolver,
          resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
          operationClassWitnesses: [paylinkWitness],
          accountCall: { call: createAuthCall, classWitness: accountWitness },
          intentHashes: [pullIntent],
          combinedAuthWitness: createWitness,
          teeUnsignedInteractions: [await linkAnnounce(wallet, sandbox.contractService)],
        },
      )
      const created = await wallet.sendTx(
        createOp.payload,
        withClaimFpcGasRecord(
          "sponsor[authorize_intents,paylink_direct.deposit,link_locator.announce,oxide_token.publish_da]",
          createOp.payload,
          {
            from: NO_FROM,
            sendMessagesAs: userAddr,
            additionalScopes: [userAddr, ...createOp.sendOpts.additionalScopes],
            finalize: createOp.sendOpts.finalize,
            fee: createOp.sendOpts.fee,
          },
        ),
      )
      const depositTxHash = (created as { receipt: { txHash: TxHash } }).receipt.txHash

      // ── Sponsored CLAIM back to the user, recipient-authorized ────────────
      const balanceBefore = (
        await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })
      ).result
      const claimInteraction = escrow.methods.claim!(
        userAddr,
        Fr.random(),
        emptyTransferMeta(),
        await escrowTerms(escrow, userAddr),
      )
      const claimIntent = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimAuthCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([claimIntent])).request()
      ).calls[0]!
      const claimWitness = await userAuthProvider.createAuthWit(
        await intentsAuthWitHash(user, [claimIntent]),
      )
      const claimOp = await buildSponsoredTeeOperation(
        { wallet, node },
        {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          policy: rail.policy,
          user: userAddr,
          tokenContract: tokenContract as unknown as Contract,
          signer: teeSigner,
          operations: [
            {
              kind: "outerCall",
              interaction: claimInteraction,
              additionalScopes: [instance.address],
            },
          ],
          buildOperationCall,
          resolveSpendMetadata: makePaylinkSpendMetadataResolver(
            instance,
            depositTxHash,
            paylinkKeys,
          ),
          operationClassWitnesses: [paylinkWitness],
          accountCall: { call: claimAuthCall, classWitness: accountWitness },
          intentHashes: [claimIntent],
          combinedAuthWitness: claimWitness,
        },
      )
      await wallet.sendTx(
        claimOp.payload,
        withClaimFpcGasRecord(
          "sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]",
          claimOp.payload,
          {
            from: NO_FROM,
            sendMessagesAs: userAddr,
            additionalScopes: [userAddr, ...claimOp.sendOpts.additionalScopes],
            finalize: claimOp.sendOpts.finalize,
            fee: claimOp.sendOpts.fee,
          },
        ),
      )

      const balanceAfter = (
        await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )

  it(
    "sponsored direct transfer and sponsored withdraw on the real token, TEE-attested",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      const buildTokenOpCall = (op: Operation, capsules: Capsule[]) =>
        buildTokenOperationCall(tokenContract, op, capsules)

      // The FPC dispatches the op directly (msg_sender = FPC ≠ from), so each is a delegated
      // spend authorized via the account's intent; the fresh nonce salts the authorize_once hash.
      // Batch shape mirrors TokenService's sponsored rails:
      // [authorize_intents, op, ...broadcasts, ...finalization requests, publish_da].
      const sponsoredTokenOp = async (
        op: Operation,
        gasFlavor: string,
        broadcasts: ContractFunctionInteraction[] = [],
      ) => {
        const intentHash = await computeAuthWitMessageHash(
          { caller: fpc.fpcAddress, action: buildTokenOpCall(op, []) },
          { chainId: user.getChainId(), version: user.getVersion() },
        )
        const authCall = (
          await accountContract.methods.authorize_intents!(padIntentHashes([intentHash])).request()
        ).calls[0]!
        const teeOp = await buildSponsoredTeeOperation(
          { wallet, node },
          {
            fpcAddress: fpc.fpcAddress,
            fpcArtifact: fpc.fpcArtifact,
            railId: rail.railId,
            policy: rail.policy,
            user: userAddr,
            tokenContract: tokenContract as unknown as Contract,
            signer: teeSigner,
            operations: [op],
            buildOperationCall: buildTokenOpCall,
            resolveSpendMetadata: userSpendResolver,
            resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
            operationClassWitnesses: [undefined],
            accountCall: { call: authCall, classWitness: accountWitness },
            intentHashes: [intentHash],
            combinedAuthWitness: await userAuthProvider.createAuthWit(
              await intentsAuthWitHash(user, [intentHash]),
            ),
            teeUnsignedInteractions: broadcasts,
            plainWithdrawal: plainWithdrawal(),
          },
        )
        await wallet.sendTx(
          teeOp.payload,
          withClaimFpcGasRecord(gasFlavor, teeOp.payload, {
            from: NO_FROM,
            sendMessagesAs: userAddr,
            additionalScopes: [userAddr, ...teeOp.sendOpts.additionalScopes],
            finalize: teeOp.sendOpts.finalize,
            fee: teeOp.sendOpts.fee,
          }),
        )
      }

      const balance = async () =>
        BigInt(
          (await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })).result,
        )

      const AMOUNT = PAYLINK_AMOUNT
      const before = await balance()
      await sponsoredTokenOp(
        {
          kind: "transfer",
          from: userAddr,
          to: sandbox.accounts[1]!.getAddress(),
          amount: AMOUNT,
          authwitNonce: Fr.random(),
        },
        "sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]",
      )
      const afterTransfer = await balance()
      expect(before - afterTransfer).toBe(AMOUNT)

      // What TokenService sends: the burn; the batch broadcasts its finalization request.
      const withdrawal = await planWithdrawal(
        wallet,
        sandbox.contractService,
        tokenContract.address,
        { from: userAddr, recipient: L1_RECIPIENT, amount: AMOUNT, authwitNonce: Fr.random() },
        sandbox.withdrawal,
      )
      await sponsoredTokenOp(
        withdrawal.operation,
        "sponsor[authorize_intents,oxide_token.withdraw,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
        withdrawal.broadcasts,
      )
      expect(afterTransfer - (await balance())).toBe(AMOUNT)
    },
    TIMEOUT,
  )

  // The web swap-on-claim path: a sponsored create, then `claimSponsoredPaylinkToL1` burning to
  // the planned SwapEscrow, the escrow's swap broadcast and the burn's finalization request riding
  // the same FPC batch — [claim_to_l1, swap broadcast, finalization request, publish_da], no
  // account intent.
  it(
    "sponsored claim_to_l1 to a planned swap escrow, deploy broadcast riding the batch",
    async () => {
      const { wallet, node, tokenContract, teeSigner, contractService } = sandbox
      const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
      const sponsor: ClaimSponsorContext = {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }

      const userTokenService = await TokenService.create(
        wallet,
        user,
        tokenContract.address,
        teeSigner,
      )
      const paylinkService = new PaylinkService(
        wallet,
        user,
        userTokenService,
        contractService,
        undefined,
        teeSigner,
      )
      const params = await paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenContract.address,
          window: {
            fromClaimable: 0n,
            untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
            refundableUntil: 0n,
          },
          masterSecret: Fr.random(),
        },
        sponsor,
      )
      await waitForPaylinkDepositMined(node, params)

      // Swap routes are not executed here, but the constructor requires a deployed price feed.
      const dai = l1Deployment.testToken as Address
      const marker = (byte: string) => `0x${byte.repeat(20)}` as Address
      const ethUsdFeed = await deployContract(
        relayerWallet as never,
        publicClient as never,
        MockV3AggregatorAbi,
        MockV3AggregatorBytecode,
        [8, 3000n * 10n ** 8n],
      )
      const swapEscrowFactory = await deploySwapEscrowFactory(
        relayerWallet as never,
        publicClient as never,
        {
          dai,
          usdc: marker("aa"),
          usdt: marker("bb"),
          weth: marker("ee"),
          router: marker("cc"),
          threePool: marker("dd"),
          ethUsdFeed,
          daiWethPair: marker("ef"),
        },
      )
      const plan = planSwapOnWithdraw({
        swapEscrowFactoryV2: swapEscrowFactory,
        output: "ETH",
        nonce: Fr.random().toString() as `0x${string}`,
        recovery: { account: marker("ab"), salt: Fr.random() },
        l1Recipient: L1_RECIPIENT.toString() as Address,
        amount: PAYLINK_AMOUNT,
        withdrawalFee: 0n,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: 0n,
        relayerTip: 10n ** 16n,
      })

      const txHash = TxHash.fromString(
        (
          await paylinkService.claimSponsoredPaylinkToL1(
            params,
            EthAddress.fromString(plan.escrow),
            {
              proverTip: 0n,
              withdrawal: {
                ...sandbox.withdrawal,
                tuple: { ...sandbox.withdrawal.tuple!, swapEscrowFactoryV2: swapEscrowFactory },
                l1: publicClient as never,
                swap: plan,
              },
            },
            sponsor,
          )
        ).txHash,
      )

      const published = await readEscrowL1Claim(sandbox, txHash, params)
      expect(published).toHaveLength(1)
      expect(published[0]!.recipient.toString().toLowerCase()).toBe(plan.escrow.toLowerCase())
      expect(published[0]!.amount).toBe(PAYLINK_AMOUNT)
      expect(published[0]!.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
      expect(published[0]!.signedByEnclave).toBe(true)
      expect(
        (
          await predictSwapEscrowAddress(publicClient as never, swapEscrowFactory, plan.escrowArgs)
        ).toLowerCase(),
      ).toBe(plan.escrow.toLowerCase())
      const broadcaster = AztecAddress.fromStringUnsafe(sandbox.withdrawal.tuple!.l2Broadcaster!)
      const effect = await node.getTxEffect(txHash)
      expect(effect!.data.publicLogs.some((log) => log.contractAddress.equals(broadcaster))).toBe(
        true,
      )
      expect(await paylinkService.isPaylinkClaimed(params)).toBe(true)
    },
    TIMEOUT,
  )
})
