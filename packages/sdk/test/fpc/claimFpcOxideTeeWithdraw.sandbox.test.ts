import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import {
  Contract,
  type ContractBase,
  type ContractFunctionInteraction,
} from "@aztec/aztec.js/contracts"
import { type ContractArtifact } from "@aztec/stdlib/abi"
import { TxHash, type Capsule } from "@aztec/stdlib/tx"
import { keccak256, toBytes, type Address, type Hex } from "viem"
import {
  deployContract,
  deploySwapEscrowFactory,
  predictSwapEscrowAddress,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import {
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import {
  planSwapOnWithdraw,
  plainUserPayload,
  readFpcFundingCut,
  type PlainWithdrawalContext,
} from "../../src/index.js"
import { readPublishedL1Claim } from "../utils/paylinkL1Claim.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  claimFpcCallGas,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import type { Operation, SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { TokenService } from "../../src/services/TokenService.js"
import { TIMEOUT, getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  fixtureRail,
  nameClaimGate,
  openRailSpec,
  TEST_RAIL_REGISTERED,
  TEST_MAX_FEE_PER_GAS,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
} from "@oxide/oxide-client/broadcaster_calls.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { buildTokenOperationCall } from "../../src/services/tokenOperationCall.js"
import { planWithdrawal } from "../../src/services/plainWithdrawal.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))

/** The message `authorize_intents` verifies for `account`. */
const intentsAuthWitHash = (account: ObsidionAccount, intents: Fr[]) =>
  computeIntentsOnlyAuthWitHash(
    account.getAddress(),
    { chainId: account.getChainId(), version: account.getVersion() },
    intents,
  )

describe("ClaimFPC × OxideToken TEE (sponsored transfers and exits to L1 on the real token)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n
  const L1_RECIPIENT = EthAddress.fromString(`0x${"ab".repeat(20)}`)

  const plainWithdrawal = (): PlainWithdrawalContext => ({
    executor: EthAddress.fromString(sandbox.oxideStack.l1Deployment.plainWithdrawalExecutor),
    ...sandbox.withdrawal.portal,
  })

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
    userSpendResolver = await user.makeSpendMetadataResolver()
    const funding = await sandbox.tokenService.sendToken(
      user.getAddress(),
      (PAYLINK_AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funding.txPromise

    accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 6 })]),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)

    const userAddr = user.getAddress()
    const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
    const authorizeCall = (
      await accountContract.methods.authorize_intents(padIntentHashes([])).request()
    ).calls[0]!
    await wallet.sendTx(
      await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: userAddr,
        innerCalls: [authorizeCall],
        classWitnesses: [accountWitness],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await intentsAuthWitHash(user, []),
        ),
        gate: nameClaimGate(witness),
      }),
      {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [userAddr],
        fee: claimFpcSponsoredFee(rail.policy, []),
      },
    )
  }, TIMEOUT)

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
      // [authorize_intents, op, ...release broadcasts, publish_da].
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
          await accountContract.methods.authorize_intents(padIntentHashes([intentHash])).request()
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

      // What TokenService sends: the burn plus the broadcast that releases it on L1.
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

  it(
    "sponsors real withdrawals with one or two L1 operations in a four-call batch",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      // A subscription initializes the account's empty-intents note, so the account that the
      // shared rail subscribed cannot subscribe again; this rail gets its own funded account.
      const batchAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const batchUser = await wallet.createObsidionAccount(Fr.random(), batchAuthProvider)
      await sandbox.fundPrivateBalance({
        amount: PAYLINK_AMOUNT * 4n,
        recipient: batchUser.getAddress(),
      })
      const batchAccount = Contract.at(batchUser.getAddress(), accountArtifact, wallet)
      const batchWitness = await classWitnessFor(await batchUser.getContractInstance())
      const batchSpendResolver = await batchUser.makeSpendMetadataResolver()
      const artifact = await getBroadcasterArtifact()
      const broadcaster = (
        await BroadcasterContract.deploy(wallet, artifact).send({
          from: sandbox.accounts[0]!.getAddress(),
          fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod },
        })
      ).contract
      const entries = await Promise.all(
        [
          { contract: batchAccount, name: "authorize_intents", classId: batchWitness.classId },
          { contract: tokenContract, name: "withdraw" },
          { contract: tokenContract, name: "publish_da" },
          { contract: broadcaster, name: "broadcast_l1_operation_2k" },
          { contract: broadcaster, name: "broadcast_l1_operation_pair_2k" },
        ].map(async (entry) => {
          const gas = claimFpcCallGas({ name: entry.name })
          return {
            kind: entry.classId ? KIND_BY_CLASS : KIND_BY_ADDRESS,
            target: entry.classId ?? entry.contract.address.toField(),
            selector: (
              await (entry.contract as ContractBase).methods[entry.name]!.selector()
            ).toField(),
            max_fee: (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS,
          }
        }),
      )
      const fixture = await setupClaimFPC(
        wallet,
        sandbox.accounts[0]!,
        sandbox.sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          { name: TEST_RAIL_REGISTERED, gate: "nameClaim", entries, maxTx: 10 },
        ]),
      )
      const policy = fixtureRail(fixture, TEST_RAIL_REGISTERED)
      const userAddress = batchUser.getAddress()
      const { witness } = await makeNameClaimWitness(userAddress, NAME_HASH, BOOTSTRAP_PK)
      const emptyAuth = (
        await batchAccount.methods.authorize_intents(padIntentHashes([])).request()
      ).calls[0]!
      const subscribe = await buildClaimSubscribePayload({
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: policy.railId,
        policy: policy.policy,
        user: userAddress,
        innerCalls: [emptyAuth],
        classWitnesses: [batchWitness],
        combinedAuthWitness: await batchAuthProvider.createAuthWit(
          await intentsAuthWitHash(batchUser, []),
        ),
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(subscribe, {
        from: NO_FROM,
        sendMessagesAs: userAddress,
        additionalScopes: [userAddress],
        fee: claimFpcSponsoredFee(policy.policy, [emptyAuth]),
      })
      for (const pair of [false, true]) {
        const operation: Operation = {
          kind: "withdraw",
          from: userAddress,
          executor: plainWithdrawal().executor,
          userPayload: plainUserPayload(L1_RECIPIENT),
          amount: PAYLINK_AMOUNT,
          proverTip: 0n,
          authwitNonce: Fr.random(),
        }
        const intent = await computeAuthWitMessageHash(
          {
            caller: fixture.fpcAddress,
            action: buildTokenOperationCall(tokenContract, operation, []),
          },
          { chainId: batchUser.getChainId(), version: batchUser.getVersion() },
        )
        const accountCall = (
          await batchAccount.methods.authorize_intents(padIntentHashes([intent])).request()
        ).calls[0]!
        const broadcast = {
          target: EthAddress.fromString(sandbox.oxideStack.l1Deployment.tokenPortal),
          payoutToken: EthAddress.fromString(sandbox.oxideStack.l1Deployment.testToken),
          calldata: Buffer.alloc(2048, 1),
          condition: L1OperationCondition.messageInOutbox(),
        }
        const interaction = pair
          ? broadcastL1OperationPair(broadcaster, [broadcast, broadcast])
          : broadcastL1Operation(broadcaster, broadcast)
        const staged = await buildSponsoredTeeOperation(
          { wallet, node },
          {
            fpcAddress: fixture.fpcAddress,
            fpcArtifact: fixture.fpcArtifact,
            railId: policy.railId,
            policy: policy.policy,
            user: userAddress,
            tokenContract: tokenContract as unknown as Contract,
            signer: teeSigner,
            operations: [operation],
            buildOperationCall: (op, capsules) =>
              buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata: batchSpendResolver,
            resolveDepositSpendMetadata: await batchUser.makeDepositSpendMetadataResolver(),
            operationClassWitnesses: [undefined],
            accountCall: { call: accountCall, classWitness: batchWitness },
            intentHashes: [intent],
            combinedAuthWitness: await batchAuthProvider.createAuthWit(
              await intentsAuthWitHash(batchUser, [intent]),
            ),
            teeUnsignedInteractions: [interaction],
            plainWithdrawal: plainWithdrawal(),
          },
        )
        const flavor = `sponsor[authorize_intents,oxide_token.withdraw,broadcaster.${
          (await interaction.request()).calls[0]!.name
        },oxide_token.publish_da]`
        const sent = await wallet.sendTx(
          staged.payload,
          withClaimFpcGasRecord(flavor, staged.payload, {
            from: NO_FROM,
            sendMessagesAs: userAddress,
            additionalScopes: [userAddress, ...staged.sendOpts.additionalScopes],
            finalize: staged.sendOpts.finalize,
            fee: staged.sendOpts.fee,
          }),
        )
        const hash = TxHash.fromString(sent.receipt.txHash.toString())
        const withdrawals = await readPublishedL1Claim(node, hash, tokenContract.address, teeSigner)
        expect(withdrawals).toHaveLength(1)
        expect(withdrawals[0]!.amount).toBe(PAYLINK_AMOUNT)
        expect(withdrawals[0]!.signedByEnclave).toBe(true)
        const effect = await node.getTxEffect(hash)
        expect(
          effect!.data.publicLogs.filter((log) => log.contractAddress.equals(broadcaster.address)),
        ).toHaveLength(pair ? 2 : 1)
      }
    },
    TIMEOUT * 2,
  )

  // The web swap-on-claim path: a sponsored create, then `claimSponsoredPaylinkToL1` burning to
  // the planned SwapEscrow, the release and the escrow's swap broadcast as one pair riding the same
  // FPC batch — [claim_to_l1, broadcast pair, publish_da], no account intent.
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
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: 0n,
        fpcFundingCut: await readFpcFundingCut(publicClient, l1Deployment.tokenPortal),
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
                swap: { ...plan, l1: publicClient as never },
              },
            },
            sponsor,
          )
        ).txHash,
      )

      const published = await readPublishedL1Claim(node, txHash, tokenContract.address, teeSigner)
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
