/**
 * ClaimFPC sponsorship × TEE-attested AssertedToken: the composition the web
 * paylink rail runs on. A DIRECT paylink holding the REAL (oxide/asserted)
 * token is created AND claimed under ClaimFPC sponsorship, with the TEE
 * signing pipeline riding the wallet's staged execution (single sim) —
 * `buildSponsoredTeeOperation`.
 *
 * Batch shapes (MAX_SPONSORED_CALLS = 4, exactly):
 *   create: [authorize_intents(pull), reset_randomness_index, deposit, publish_da]
 *   claim:  [authorize_intents(claim), reset_randomness_index, claim,   publish_da]
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact, FunctionSelector } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  computeSaltedInitializationHash,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { TxHash } from "@aztec/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"
import { keccak256, toBytes, type Hex } from "viem"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  buildClaimSubscribePayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import { buildOperationCall } from "../../src/services/paylink/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "../../src/services/paylink/paylinkSpendMetadata.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import type { SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { getChainDateInt } from "../utils/obsidionFpcFixture.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import {
  type ClaimFPCFixture,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"

const MAX_FEE = 10n ** 21n
const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))

describe("ClaimFPC × AssertedToken TEE (sponsored paylink on the real token)", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ReturnType<typeof loadContractArtifact>
  let accountContract: Contract
  let paylinkArtifact: ReturnType<typeof loadContractArtifact>
  let paylinkClassId: Fr
  let accountWitness: { classId: Fr; saltedInitializationHash: Fr; publicKeys: never }
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
    userSpendResolver = await user.makeSpendMetadataResolver()

    // Fund the user's REAL-token private balance through the bridge rail.
    await sandbox.fundPrivateBalance({
      amount: PAYLINK_AMOUNT * 10n,
      recipient: user.getAddress(),
    })

    accountArtifact = loadContractArtifact(
      JSON.parse(
        readFileSync(
          resolve(
            __dirname,
            "../../../contracts/src/artifacts/target/alpha_account_test/obsidion_alpha_account_test-ObsidionAccountAlphaTest.json",
          ),
          "utf-8",
        ),
      ) as NoirCompiledContract,
    )
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    const userInstance = (await wallet.pxe.getContractInstance(user.getAddress()))!
    accountWitness = {
      classId: userInstance.originalContractClassId,
      saltedInitializationHash: await computeSaltedInitializationHash(userInstance),
      publicKeys: userInstance.publicKeys.toNoirStruct() as never,
    }

    paylinkArtifact = loadContractArtifact(
      JSON.parse(
        readFileSync(
          resolve(
            __dirname,
            "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
          ),
          "utf-8",
        ),
      ) as NoirCompiledContract,
    )
    paylinkClassId = (await getContractClassFromArtifact(paylinkArtifact)).id

    const tokenField = sandbox.tokenContract.address.toField()
    const tokenSelector = async (name: string) => {
      const abi = (sandbox.tokenContract.artifact ?? paylinkArtifact).functions.find(
        (f) => f.name === name,
      )
      if (!abi) throw new Error(`token artifact has no ${name}`)
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }
    const artifactSelector = async (
      artifact: ReturnType<typeof loadContractArtifact>,
      name: string,
    ) => {
      const abi = artifact.functions.find((f) => f.name === name)!
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }

    const config = makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_ADDRESS,
          target: tokenField,
          selector: await tokenSelector("reset_randomness_index"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_ADDRESS,
          target: tokenField,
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
          target: paylinkClassId,
          selector: await artifactSelector(paylinkArtifact, "claim"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_CLASS,
          target: accountWitness.classId,
          selector: await artifactSelector(accountArtifact, "entrypoint_setup_intents_only"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_CLASS,
          target: accountWitness.classId,
          selector: await artifactSelector(accountArtifact, "authorize_intents"),
          max_fee: MAX_FEE,
        },
      ],
      { defaultUses: 5 },
    )
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
  }, TIMEOUT)

  it(
    "sponsored create + sponsored claim of a REAL-token paylink, TEE-attested, single sim each",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      // Subscribe (setup-only batch, empty intents — the once-per-account use of the empty set).
      const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
      const setupCall = (
        await accountContract.methods
          .entrypoint_setup_intents_only(
            padIntentHashes([]),
            Array.from(pubKeyX),
            Array.from(pubKeyY),
          )
          .request()
      ).calls[0]!
      const subscribePayload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        user: userAddr,
        innerCalls: [setupCall],
        classWitnesses: [accountWitness],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([]),
        ),
        claim: witness,
      })
      await wallet.sendTx(subscribePayload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [fpc.fpcAddress, userAddr],
      })

      // ── Sponsored CREATE on the asserted token ─────────────────────────────
      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const paylinkKeys = await derivePaylinkKeys()
      const depositArgs = [PAYLINK_AMOUNT, 0n, untilClaimable, tokenContract.address, userAddr]
      const instance = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
        constructorArgs: depositArgs,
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
      // The deposit tags every note it mints (the escrow's balance note AND the
      // funder's change note) as sender = the escrow (`set_sender_for_tags`), and
      // oxide-token notes ride the custom message handler — discovered ONLY via
      // sender tags, never via own-tx tracking. Without this the minting PXE
      // itself never sees them.
      await wallet.pxe.registerSender(instance.address)
      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const paylinkWitness = {
        classId: paylinkClassId,
        saltedInitializationHash: await computeSaltedInitializationHash(instance),
        publicKeys: instance.publicKeys.toNoirStruct() as never,
      }

      const pull = tokenContract.methods.transfer_private_to_private!(
        userAddr,
        instance.address,
        PAYLINK_AMOUNT,
        0,
      )
      const pullIntent = await computeAuthWitMessageHash(
        { caller: instance.address, action: pull },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const createAuthCall = (
        await accountContract.methods.authorize_intents(padIntentHashes([pullIntent])).request()
      ).calls[0]!
      const createWitness = await userAuthProvider.createAuthWit(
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
              interaction: escrow.methods.deposit!(...depositArgs),
              additionalScopes: [instance.address],
            },
          ],
          buildOperationCall,
          resolveSpendMetadata: userSpendResolver,
          operationClassWitnesses: [paylinkWitness],
          accountCall: { call: createAuthCall, classWitness: accountWitness },
          intentHashes: [pullIntent],
          combinedAuthWitness: createWitness,
          date: await getChainDateInt(node),
          txIndex: 0,
        },
      )
      const created = await wallet.sendTx(createOp.payload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [fpc.fpcAddress, userAddr, ...createOp.sendOpts.additionalScopes],
        finalize: createOp.sendOpts.finalize,
      })
      const depositTxHash = (created as { receipt: { txHash: TxHash } }).receipt.txHash

      // ── Sponsored CLAIM back to the user, recipient-authorized ────────────
      const balanceBefore = (
        await tokenContract.methods.balance_of_private!(userAddr).simulate({ from: userAddr })
      ).result
      const claimInteraction = escrow.methods.claim!(userAddr, Fr.random())
      const claimIntent = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimAuthCall = (
        await accountContract.methods.authorize_intents(padIntentHashes([claimIntent])).request()
      ).calls[0]!
      const claimWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([claimIntent]),
      )
      const claimOp = await buildSponsoredTeeOperation(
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
          date: await getChainDateInt(node),
          txIndex: 1,
        },
      )
      await wallet.sendTx(claimOp.payload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [fpc.fpcAddress, userAddr, ...claimOp.sendOpts.additionalScopes],
        finalize: claimOp.sendOpts.finalize,
      })

      const balanceAfter = (
        await tokenContract.methods.balance_of_private!(userAddr).simulate({ from: userAddr })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )
})
