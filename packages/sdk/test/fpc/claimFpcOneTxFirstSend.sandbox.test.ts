/**
 * Reproduction of the staging "first send without prior SIPA" failure: a fresh
 * account that only ever RECEIVED funds (no tx of its own) runs its first
 * ClaimFPC-sponsored TEE operation with the subscribe leg folded in — the exact
 * shape `PaylinkService.createSponsoredPaylink` produces when
 * `sponsor.subscribe` is set (post-#776 deferred onboarding).
 *
 * ONE tx: subscribe → [authorize_intents(pull), deposit, publish_da]. The
 * account is unsubscribed until this very tx.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../src/services/tee/sponsoredTeeOperation.js"
import { buildOperationCall } from "../../src/services/paylink/claim/paylinkClaimSubmit.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/escrow/paylinkKeys.js"
import type { SpendMetadataResolver } from "../../src/oxide/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  fixtureRail,
  nameClaimGate,
  openRailSpec,
  TEST_RAIL_REGISTERED,
  setupClaimFPC,
} from "../utils/claimFpc/claimFpcFixture.js"
import { emptyTransferMeta } from "@obsidion/core/constants"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-onetx")))

describe("ClaimFPC one-tx first send (subscribe + TEE op folded)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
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

    const config = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 5 })])
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  }, TIMEOUT)

  it(
    "subscribe carrying [authorize_intents(pull), deposit, publish_da] in ONE tx",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)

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
      // The account call authorizes the pull; the single assertion covers intent + subscribe.
      const authorizeCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([pullIntent])).request()
      ).calls[0]!
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlyAuthWitHash(
          user.getAddress(),
          { chainId: user.getChainId(), version: user.getVersion() },
          [pullIntent],
        ),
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
          accountCall: { call: authorizeCall, classWitness: accountWitness },
          intentHashes: [pullIntent],
          combinedAuthWitness: combinedWitness,
          gate: nameClaimGate(witness),
        },
      )
      const created = await wallet.sendTx(createOp.payload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [userAddr, ...createOp.sendOpts.additionalScopes],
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
