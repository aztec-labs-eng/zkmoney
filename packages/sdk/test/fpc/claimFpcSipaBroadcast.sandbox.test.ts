import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { keccak256, parseUnits, toBytes, type Address, type Hex } from "viem"
import { buildSipaDeployAndSweepOperation } from "@obsidion/l1-contracts/sipa_sweep_operation.js"
import { encodeDeploySIPA } from "@obsidion/l1-contracts/sipa_factory.js"
import { encodeSweep } from "@obsidion/l1-contracts/sipa.js"
import { BroadcasterContract, getHardcodedArtifact } from "@obsidion/contracts"
import {
  SELF_BROADCAST_RESWEEPABLE,
  SipaSelfResolver,
  buildSipaBroadcast,
  L1OperationCondition,
  epochDay,
  fetchSipaEvents,
  getBroadcasterArtifact,
  readDepositFee,
  type SelfResolvedSipa,
} from "../../src/index.js"
import {
  KIND_BY_ADDRESS,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  padIntentHashes,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { withClaimFpcGasRecord } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpc/claimFpcShapes.js"
import {
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTRATION_BROADCAST,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  makeTestRegistrant,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
  type TestRegistrant,
} from "../utils/claimFpc/claimFpcFixture.js"
import { readSweepEvents, readDepositMessageKey } from "../utils/oxide/sipaSweeps.js"

const NONCE = 4242
const DEPOSIT_AMOUNT = 50n * 10n ** 18n
const BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("sipa-broadcast")))
const SETUP_TIMEOUT = 900_000

describe("ClaimFPC: subscription-gated SIPA self-broadcast (e2e)", () => {
  let sandbox: OxideTokenSandbox
  let admin: BaseAccount
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let broadcaster: BroadcasterContract
  let fpc: ClaimFPCFixture
  let sponsoredRail: ClaimFpcRailPolicy
  let resolver: SipaSelfResolver
  let day: number
  let resolved: SelfResolvedSipa
  let sipaFactory: Address
  let fpcContract: Contract
  let messageLeafIndex: bigint
  let registrant: TestRegistrant

  function resolveSipa(nonce: number): Promise<SelfResolvedSipa> {
    return resolver.resolveAddress({
      user: user.getAddress(),
      recoveryAccount: sandbox.oxideStack.relayerWallet.account!.address,
      day,
      nonce,
      publicClient: sandbox.oxideStack.publicClient,
      generation: sandbox.oxideStack.l1Deployment.generation,
      rollupVersion: sandbox.rollupVersion,
    })
  }

  async function publishCalls(sipa: SelfResolvedSipa) {
    const interactions = buildSipaBroadcast(
      sandbox.tokenContract,
      broadcaster,
      {
        recipient: user.getAddress(),
        sharedSecretSalt: sipa.resolution.messageSecret,
        resweepable: SELF_BROADCAST_RESWEEPABLE,
        intentHash: sipa.intent.intentHash,
      },
      [
        buildSipaDeployAndSweepOperation({
          sipa: sipa.sipaAddress,
          sipaFactory,
          deployArgs: sipa.sipaArgs,
          sweepArgs: {
            token: sandbox.oxideStack.l1Deployment.testToken,
            relayer: sandbox.oxideStack.relayerWallet.account!.address,
            intentData: sipa.intent.intentData,
            proofs: sipa.intent.proofs,
          },
          payoutToken: sandbox.oxideStack.l1Deployment.testToken,
          condition: L1OperationCondition.balance(
            EthAddress.fromString(sandbox.oxideStack.l1Deployment.testToken),
            EthAddress.fromString(sipa.sipaAddress),
          ),
        }),
      ],
    )
    return Promise.all(
      interactions.map(async (interaction) => (await interaction.request()).calls[0]!),
    )
  }

  async function sponsoredBroadcast(
    sipa = resolved,
    rail = sponsoredRail,
    fixture = fpc,
  ): Promise<ExecutionPayload> {
    return buildClaimSponsorPayload({
      fpcAddress: fixture.fpcAddress,
      fpcArtifact: fixture.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls: await publishCalls(sipa),
    })
  }

  const PUBLISH = "oxide_token.notify_sipa_recipient,broadcaster.broadcast_l1_operation_2k"
  const LONE_PUBLISH = `sponsor[${PUBLISH}]`

  function sendBroadcast(
    payload: ExecutionPayload,
    gasFlavor = LONE_PUBLISH,
    rail = sponsoredRail,
  ) {
    const opts = {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: sponsoredFeeFor(rail.policy, gasFlavor),
    }
    return sandbox.wallet.sendTx(payload, withClaimFpcGasRecord(gasFlavor, payload, opts))
  }

  function subscriptionUses(rail = sponsoredRail, contract = fpcContract) {
    return contract.methods.get_subscription_uses!(user.getAddress(), rail.railId)
      .simulate({ from: user.getAddress() })
      .then((r) => Number((r as { result: bigint }).result))
  }

  function railMaxTx(rail: ClaimFpcRailPolicy, fixture = fpc): number {
    return fixture.config.rails[rail.railId]!.max_tx
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    admin = sandbox.accounts[0]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const broadcasterArtifact = await getBroadcasterArtifact()
    const deployed = await BroadcasterContract.deploy(wallet, broadcasterArtifact).send({
      from: admin.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    broadcaster = deployed.contract
    const broadcasterInstance = await node.getContract(broadcaster.address)
    await wallet.registerContract(broadcasterInstance!, broadcasterArtifact)

    const { l1Deployment } = sandbox.oxideStack
    sipaFactory = l1Deployment.depositSIPAFactory

    resolver = new SipaSelfResolver({
      stealthScalar: Fr.random().toBigInt(),
      selfSipaKey: Fr.random(),
    })
    day = epochDay(await getChainTimestamp(node))
    resolved = await resolveSipa(NONCE)

    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ gate: "registration", maxTx: 10 })]),
    )
    sponsoredRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    fpcContract = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)

    const nodeInfo = await node.getNodeInfo()
    registrant = makeTestRegistrant()
    const message = await sendRegistrationMessage(
      testL1Client(testNamePortalAccount()),
      nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex,
      fpc.fpcAddress,
      registrant,
      { rollupVersion: nodeInfo.rollupVersion },
    )
    await waitForSandboxL1ToL2Message(wallet.node, message.messageHash, { timeoutSeconds: 120 })
    messageLeafIndex = message.leafIndex
  }, SETUP_TIMEOUT)

  it(
    "subscribes and broadcasts a self-resolved SIPA in ONE tx",
    async () => {
      await sendBroadcast(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sponsoredRail.railId,
          policy: sponsoredRail.policy,
          user: user.getAddress(),
          innerCalls: await publishCalls(resolved),
          gate: registrationGate(registrant, {
            leafIndex: messageLeafIndex,
          }),
        }),
        `subscribe[registration,${PUBLISH}]`,
      )

      const events = await fetchSipaEvents(
        sandbox.wallet,
        sandbox.tokenContract.address,
        user.getAddress(),
      )
      expect(events.map((e) => e.sharedSecretSalt.toString())).toContain(
        resolved.resolution.messageSecret.toString(),
      )
      expect(await subscriptionUses()).toBe(railMaxTx(sponsoredRail) - 1)
    },
    TIMEOUT,
  )

  describe("the strict registration-broadcast rail", () => {
    let strictFpc: ClaimFPCFixture
    let strictRail: ClaimFpcRailPolicy
    let strictContract: Contract

    beforeAll(async () => {
      const { wallet, sponsoredFeePaymentMethod, tokenContract } = sandbox
      const broadcastEntries = [
        {
          contract: tokenContract.address,
          name: "notify_sipa_recipient",
          selector: await tokenContract.methods.notify_sipa_recipient.selector(),
        },
        {
          contract: broadcaster.address,
          name: "broadcast_l1_operation_2k",
          selector: await broadcaster.methods.broadcast_l1_operation_2k.selector(),
        },
      ].map(({ contract, name, selector }) => {
        const gas = claimFpcCallGas({ name })
        return {
          kind: KIND_BY_ADDRESS,
          target: contract.toField(),
          selector: selector.toField(),
          max_fee: (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS,
        }
      })
      strictFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          {
            name: TEST_RAIL_REGISTRATION_BROADCAST,
            gate: "nameClaim",
            entries: broadcastEntries,
            maxTx: 1,
            refillPeriodSeconds: 0n,
          },
        ]),
      )
      strictRail = fixtureRail(strictFpc, TEST_RAIL_REGISTRATION_BROADCAST)
      strictContract = Contract.at(strictFpc.fpcAddress, strictFpc.fpcArtifact, wallet)
    }, SETUP_TIMEOUT)

    it(
      "sponsors a registration broadcast and nothing else",
      async () => {
        const strictSipa = await resolveSipa(NONCE + 2)
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)

        await sendBroadcast(
          await buildClaimSubscribePayload({
            fpcAddress: strictFpc.fpcAddress,
            fpcArtifact: strictFpc.fpcArtifact,
            railId: strictRail.railId,
            policy: strictRail.policy,
            user: user.getAddress(),
            innerCalls: await publishCalls(strictSipa),
            gate: nameClaimGate(witness),
          }),
          `subscribe[nameClaim,${PUBLISH}]`,
          strictRail,
        )

        const accountArtifact = await getHardcodedArtifact(
          DEFAULT_CONTRACTS.obsidionAccountAlphaTest,
        )
        const authorizeCall = (
          await Contract.at(user.getAddress(), accountArtifact, sandbox.wallet).methods
            .authorize_intents!(padIntentHashes([])).request()
        ).calls[0]!
        await expect(
          buildClaimSponsorPayload({
            fpcAddress: strictFpc.fpcAddress,
            fpcArtifact: strictFpc.fpcArtifact,
            railId: strictRail.railId,
            policy: strictRail.policy,
            user: user.getAddress(),
            innerCalls: [authorizeCall, ...(await publishCalls(strictSipa))],
            classWitnesses: [await classWitnessFor(await user.getContractInstance())],
          }),
        ).rejects.toThrow(/policy has no entry/i)

        expect(await subscriptionUses(strictRail, strictContract)).toBe(0)
        await expect(
          sendBroadcast(
            await sponsoredBroadcast(strictSipa, strictRail, strictFpc),
            LONE_PUBLISH,
            strictRail,
          ),
        ).rejects.toThrow(/allowance exhausted/i)
      },
      TIMEOUT,
    )
  })

  it(
    "allows re-broadcasting the same resolution; discovery dedups the identical events",
    async () => {
      await sendBroadcast(await sponsoredBroadcast())

      const events = await fetchSipaEvents(
        sandbox.wallet,
        sandbox.tokenContract.address,
        user.getAddress(),
      )
      expect(
        events.filter(
          (e) => e.sharedSecretSalt.toString() === resolved.resolution.messageSecret.toString(),
        ),
      ).toHaveLength(2)
      expect(await subscriptionUses()).toBe(railMaxTx(sponsoredRail) - 2)
    },
    TIMEOUT,
  )

  it(
    "funds the predicted SIPA, sweeps as the relayer, and the deposit becomes claimable",
    async () => {
      const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
      const relayerAddress = relayerWallet.account!.address

      const sipa = resolved.sipaAddress

      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1Deployment.testToken,
        sipa,
        DEPOSIT_AMOUNT,
      )

      const { sipaArgs } = resolved
      if ("recoveryAddress" in sipaArgs) throw new Error("Resolved a legacy-protocol SIPA")
      const deployHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: sipaFactory,
        data: encodeDeploySIPA(sipaArgs),
      })
      const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash })
      expect(deployReceipt.status).toBe("success")
      expect(await publicClient.getCode({ address: sipa })).toBeTruthy()

      const sweepHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: sipa,
        data: encodeSweep({
          token: l1Deployment.testToken,
          relayer: relayerAddress,
          intentData: resolved.intent.intentData,
          proofs: resolved.intent.proofs,
        }),
      })
      const sweepReceipt = await publicClient.waitForTransactionReceipt({ hash: sweepHash })
      expect(sweepReceipt.status).toBe("success")

      const sweeps = await readSweepEvents(publicClient, sipa)
      expect(sweeps).toHaveLength(1)
      expect(sweeps[0]!.blockNumber).toBe(sweepReceipt.blockNumber)
      const fee = await readDepositFee(publicClient, {
        forwardingTable: l1Deployment.forwardingTable,
        token: l1Deployment.testToken,
        rowKey: l1Deployment.depositSIPAFactory,
      })
      expect(sweeps[0]!.amount).toBe(DEPOSIT_AMOUNT - fee)

      const messageKey = await readDepositMessageKey(
        publicClient,
        l1Deployment.tokenPortal,
        sweeps[0]!.txHash,
        sweeps[0]!.index,
      )
      expect(messageKey).not.toBeNull()
      await waitForSandboxL1ToL2Message(sandbox.node, messageKey!, { timeoutSeconds: 300 })

      const balanceBefore = await sandbox.tokenService.getBalance(user)
      await sandbox.wallet.atAnchor(
        () =>
          sandbox.tokenContract
            .withWallet(sandbox.wallet)
            .methods.store_deposit(
              new Fr(sweeps[0]!.index),
              sweeps[0]!.amount,
              user.getAddress(),
              resolved.resolution.messageSecret,
            )
            .simulate({ from: user.getAddress() }),
        { fresh: true },
      )
      const balanceAfter = await sandbox.tokenService.getBalance(user)
      expect(balanceAfter - balanceBefore).toBe(sweeps[0]!.amount)

      const transferHuman = "10"
      const transferAmount = parseUnits(transferHuman, sandbox.tokenDecimals)
      const adminBalanceBefore = await sandbox.tokenService.getBalance(admin)
      const transfer = await sandbox.tokenService.sendToken(admin.getAddress(), transferHuman, {
        userAccount: user,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
      })
      await transfer.txPromise

      expect(await sandbox.tokenService.getBalance(user)).toBe(balanceAfter - transferAmount)
      expect(await sandbox.tokenService.getBalance(admin)).toBe(adminBalanceBefore + transferAmount)
    },
    TIMEOUT,
  )
})
