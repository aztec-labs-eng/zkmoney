/**
 * ClaimFPC sponsorship × TEE-attested OxideToken for real withdrawals: one or two L1 operations
 * broadcast beside the burn's finalization request, on a rail that lists exactly those calls.
 *
 * One of the ClaimFPC × OxideToken TEE files that run side by side against one sandbox; see
 * ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract, type ContractBase } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
} from "@oxide/oxide-client/broadcaster_calls.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { plainUserPayload } from "../../../src/index.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  claimFpcSponsoredFee,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import type { Operation } from "../../../src/oxide/index.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../../../src/services/tee/tokenOperationCall.js"
import { TIMEOUT } from "../../utils/index.js"
import { readL1Claim } from "../../utils/paylink/paylinkL1Claim.js"
import {
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  setupClaimFPC,
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTERED,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import {
  BOOTSTRAP_PK,
  L1_RECIPIENT,
  NAME_HASH,
  PAYLINK_AMOUNT,
  intentsAuthWitHash,
  plainWithdrawal,
  setupOxideTeeSuite,
  type OxideTeeSuite,
} from "./suite.js"

describe("ClaimFPC × OxideToken TEE (sponsored withdrawals with L1 operations)", () => {
  let sandbox: OxideTeeSuite["sandbox"]
  let accountArtifact: ContractArtifact

  beforeAll(async () => {
    ;({ sandbox, accountArtifact } = await setupOxideTeeSuite({ subscribedUser: false }))
  }, TIMEOUT)

  it(
    "sponsors real withdrawals with one or two L1 operations beside the finalization request",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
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
        await batchAccount.methods.authorize_intents!(padIntentHashes([])).request()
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
      const portal = EthAddress.fromString(sandbox.oxideStack.l1Deployment.tokenPortal)
      const payoutToken = EthAddress.fromString(sandbox.oxideStack.l1Deployment.testToken)
      for (const pair of [false, true]) {
        const operation: Operation = {
          kind: "withdraw",
          from: userAddress,
          executor: plainWithdrawal().executor,
          userPayload: plainUserPayload(L1_RECIPIENT),
          amount: PAYLINK_AMOUNT,
          proverTip: 0n,
          authwitNonce: Fr.random(),
          finalizationRequestBroadcastParams: { broadcaster, portal, payoutToken },
        }
        const intent = await computeAuthWitMessageHash(
          {
            caller: fixture.fpcAddress,
            action: buildTokenOperationCall(tokenContract, operation, []),
          },
          { chainId: batchUser.getChainId(), version: batchUser.getVersion() },
        )
        const accountCall = (
          await batchAccount.methods.authorize_intents!(padIntentHashes([intent])).request()
        ).calls[0]!
        const broadcast = {
          target: portal,
          payoutToken,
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
        },broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]`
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
        const withdrawals = await readL1Claim(sandbox, hash, userAddress)
        expect(withdrawals).toHaveLength(1)
        expect(withdrawals[0]!.amount).toBe(PAYLINK_AMOUNT)
        expect(withdrawals[0]!.signedByEnclave).toBe(true)
        const effect = await node.getTxEffect(hash)
        // The test's operations and the finalization request.
        expect(
          effect!.data.publicLogs.filter((log) => log.contractAddress.equals(broadcaster.address)),
        ).toHaveLength((pair ? 2 : 1) + 1)
      }
    },
    TIMEOUT * 2,
  )
})
