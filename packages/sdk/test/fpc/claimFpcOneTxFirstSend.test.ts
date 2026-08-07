/**
 * Reproduction of the staging "first send without prior SIPA" failure: a fresh
 * account that only ever RECEIVED funds (no tx of its own) runs its first
 * ClaimFPC-sponsored TEE operation with the subscribe leg folded in — the exact
 * shape `PaylinkService.createSponsoredPaylink` produces when
 * `sponsor.subscribe` is set (post-#776 deferred onboarding).
 *
 * ONE tx: subscribe_with_name_claim → [entrypoint_setup_intents_only(pull),
 * deposit, publish_da]. The account is uninitialized and unsubscribed until
 * this very tx.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  type ClassWitnessInput,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import { buildOperationCall } from "../../src/services/paylink/paylinkClaimSubmit.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import { depositParamsCapsule } from "../../src/services/PaylinkService.js"
import type { SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"

const MAX_FEE = 10n ** 21n
const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-onetx")))

describe("ClaimFPC one-tx first send (subscribe + setup + TEE op folded)", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
    userSpendResolver = await user.makeSpendMetadataResolver()

    // The user only ever RECEIVES funds — no tx of their own before the send.
    // Funded by someone else's TRANSFER (foreign-tagged notes), the staging
    // "someone sends them cash" shape — not a stored bridge deposit.
    const holder = sandbox.accounts[0]!
    const funding = await sandbox.tokenService.sendToken(
      user.getAddress(),
      (PAYLINK_AMOUNT * 10n).toString(),
      {
        userAccount: holder,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funding.txPromise

    accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
    const paylinkClassId = (await getContractClassFromArtifact(paylinkArtifact)).id

    const tokenSelector = async (name: string) => {
      const abi = sandbox.tokenContract.artifact.functions.find((f) => f.name === name)
      if (!abi) throw new Error(`token artifact has no ${name}`)
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }
    const artifactSelector = async (artifact: ContractArtifact, name: string) => {
      const abi = artifact.functions.find((f) => f.name === name)!
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }

    const config = makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_ADDRESS,
          target: sandbox.tokenContract.address.toField(),
          selector: await tokenSelector("publish_da"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_CLASS,
          target: paylinkClassId,
          selector: await artifactSelector(paylinkArtifact, "deposit"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_CLASS,
          target: accountWitness.classId,
          selector: await artifactSelector(accountArtifact, "entrypoint_setup_intents_only"),
          max_fee: MAX_FEE,
        },
      ],
      { maxDailyTx: 5 },
    )
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
  }, TIMEOUT)

  it(
    "subscribe_with_name_claim carrying [setup(pull), deposit, publish_da] in ONE tx",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()

      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const paylinkKeys = await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
      const depositArgs = [PAYLINK_AMOUNT, 0n, untilClaimable, tokenContract.address, userAddr]
      const instance = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
        constructorArgs: [],
        constructorArtifact: "deposit",
        salt: new Fr(0n),
        publicKeys: paylinkKeys.publicKeys,
      })
      await registerPaylinkContractWithKeys({
        wallet,
        instance,
        artifact: paylinkArtifact,
        keyMaterial: paylinkKeys,
      })
      await wallet.registerSender(instance.address)
      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const paylinkWitness = await classWitnessFor(instance)

      const pull = tokenContract.methods.transfer!(userAddr, instance.address, PAYLINK_AMOUNT, 0)
      const pullIntent = await computeAuthWitMessageHash(
        { caller: instance.address, action: pull },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      // The setup variant takes the account-call slot: same intents-only hash,
      // so the single assertion covers init + intent + subscribe.
      const setupAuthCall = (
        await accountContract.methods
          .entrypoint_setup_intents_only(
            padIntentHashes([pullIntent]),
            Array.from(pubKeyX),
            Array.from(pubKeyY),
          )
          .request()
      ).calls[0]!
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([pullIntent]),
      )

      const createOp = await buildSponsoredTeeOperation(
        { wallet, node },
        {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          user: userAddr,
          tokenContract: tokenContract as unknown as Contract,
          signer: teeSigner,
          operations: [
            {
              kind: "outerCall",
              interaction: escrow.methods
                .deposit!()
                .with({ capsules: [depositParamsCapsule(instance.address, depositArgs)] }),
              additionalScopes: [instance.address],
            },
          ],
          buildOperationCall,
          resolveSpendMetadata: userSpendResolver,
          resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
          operationClassWitnesses: [paylinkWitness],
          accountCall: { call: setupAuthCall, classWitness: accountWitness },
          intentHashes: [pullIntent],
          combinedAuthWitness: combinedWitness,
          claim: witness,
        },
      )
      const created = await wallet.sendTx(createOp.payload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [fpc.fpcAddress, userAddr, ...createOp.sendOpts.additionalScopes],
        finalize: createOp.sendOpts.finalize,
        fee: createOp.sendOpts.fee,
      })
      expect((created as { receipt?: { txHash?: unknown } }).receipt?.txHash).toBeTruthy()

      const userBalance = (
        await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })
      ).result
      expect(BigInt(userBalance)).toBe(PAYLINK_AMOUNT * 9n)
    },
    TIMEOUT,
  )
})
