/**
 * ClaimFPC sponsorship × TEE-attested OxideToken for the EMAIL paylink: a sponsored create and a
 * sponsored zkJWT claim, then a short-window link that lapses and is refunded through
 * `PaylinkService`.
 *
 * One of the ClaimFPC × OxideToken TEE files that run side by side against one sandbox; see
 * ./suite.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { emptyTransferMeta } from "@obsidion/core/constants"
import {
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../../src/feePaymentMethod/index.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import type { SpendMetadataResolver } from "../../../src/oxide/index.js"
import { buildOperationCall } from "../../../src/services/paylink/claim/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "../../../src/services/paylink/claim/paylinkSpendMetadata.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import { OidcKeyRegistryServer } from "../../../src/services/oidc/OidcKeyRegistryServer.js"
import { sendEmptyTxs } from "../../../src/utils/helper.js"
import {
  TIMEOUT,
  GOOGLE_CLIENT_ID,
  getChainTimestamp,
  restoreFetch,
  waitForPaylinkDepositMined,
} from "../../utils/index.js"
import { escrowTerms } from "../../utils/paylink/escrowTerms.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../../utils/jwt/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../../utils/jwt/generateZkJwtFixture.js"
import { type ClaimFPCFixture, classWitnessFor } from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import {
  PAYLINK_AMOUNT,
  intentsAuthWitHash,
  linkAnnounce,
  setupOxideTeeSuite,
  type OxideTeeSuite,
} from "./suite.js"

describe("ClaimFPC × OxideToken TEE (sponsored email paylink on the real token)", () => {
  let sandbox: OxideTeeSuite["sandbox"]
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountContract: Contract
  let emailArtifact: ContractArtifact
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
      emailArtifact,
      accountWitness,
      userSpendResolver,
    } = await setupOxideTeeSuite({ subscribedUser: true }))
  }, TIMEOUT)

  it(
    "sponsored create + zkJWT claim of a REAL-token EMAIL paylink, TEE-attested",
    async () => {
      const { wallet, node, tokenContract, teeSigner, contractService } = sandbox
      const userAddr = user.getAddress()

      // Registry + a proof bound to this run's user (regenerated per run; never persisted).
      const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())]).toString()
      const registryServer = new OidcKeyRegistryServer(
        wallet as never,
        sandbox.accounts[0]!,
        networkID,
        contractService,
      )
      const registryContract = await registryServer.deployOidcKeyRegistryAndInitialize(
        GOOGLE_CLIENT_ID,
      )
      const fixture = await generateZkJwtFixtureForCaller(userAddr.toString(), { persist: false })
      await registerFixtureRegistryEntries({
        registryServer,
        contractService,
        wallet,
        oidcKeyRegistryAddress: registryContract.address,
        registryArtifact: await contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.oidcKeyRegistry,
        ),
        deployerAccount: sandbox.accounts[0]!,
        fixture,
      })

      // ── Sponsored email CREATE on the oxide token ──────────────────────
      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const preEmailHash = Fr.fromHexString(fixture.public_inputs[2]!)
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        fallbackSecret: Fr.random(),
      })
      const depositArgs = [
        PAYLINK_AMOUNT,
        registryContract.address,
        fixtureVkeyHash(fixture),
        preEmailHash,
        0n,
        untilClaimable,
        untilClaimable,
        tokenContract.address,
        userAddr,
        emptyTransferMeta(),
      ]
      const instance = await getContractInstanceFromInstantiationParams(emailArtifact, {
        salt: new Fr(0n),
        publicKeys: paylinkKeys.publicKeys,
      })
      await registerPaylinkContractWithKeys({
        wallet,
        instance,
        artifact: emailArtifact,
        keyMaterial: paylinkKeys,
      })
      await wallet.registerSender(instance.address)
      const escrow = Contract.at(instance.address, emailArtifact, wallet)
      const emailWitness = await classWitnessFor(instance)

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
          operationClassWitnesses: [emailWitness],
          accountCall: { call: createAuthCall, classWitness: accountWitness },
          intentHashes: [pullIntent],
          combinedAuthWitness: await userAuthProvider.createAuthWit(
            await intentsAuthWitHash(user, [pullIntent]),
          ),
          teeUnsignedInteractions: [await linkAnnounce(wallet, sandbox.contractService)],
        },
      )
      const created = await wallet.sendTx(
        createOp.payload,
        withClaimFpcGasRecord(
          "sponsor[authorize_intents,paylink_email.deposit,link_locator.announce,oxide_token.publish_da]",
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

      // ── Sponsored zkJWT CLAIM back to the user, recipient-authorized ─────
      const balanceBefore = (
        await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })
      ).result
      const { zkProof } = toZkProofClaimInput(fixture)
      const [, emailHash, , audHash, iat, jwkId, hIss] = zkProof.public_inputs.map((hex) =>
        Fr.fromHexString(hex),
      )
      const claimInteraction = escrow.methods.claim!(
        zkProof.vkey,
        zkProof.proof,
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
        hIss,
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
          operationClassWitnesses: [emailWitness],
          accountCall: { call: claimAuthCall, classWitness: accountWitness },
          intentHashes: [claimIntent],
          combinedAuthWitness: await userAuthProvider.createAuthWit(
            await intentsAuthWitHash(user, [claimIntent]),
          ),
        },
      )
      await wallet.sendTx(
        claimOp.payload,
        withClaimFpcGasRecord(
          "sponsor[authorize_intents,paylink_email.claim,oxide_token.publish_da]",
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

      // ── Short-window link through the production surface: expire → sponsored refund ──
      // Exactly the web reclaim path: deposit opens immediately, the claim window lapses
      // unclaimed, and the expired refund branch pays the bound sender back under the sender's
      // authwit (the timestamp check runs at inclusion time, so the refund tx's own block
      // must postdate the window).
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
        registryContract.address,
        teeSigner,
      )
      const creatorBalance = async () =>
        BigInt(
          (await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })).result,
        )
      const balBeforeShort = await creatorBalance()
      const shortUntil = BigInt((await getChainTimestamp(node)) + 30)
      const shortParams = await paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenContract.address,
          window: {
            fromClaimable: 0n,
            untilClaimable: shortUntil,
            refundableUntil: 0n,
          },
          email: {
            address: "johnny@obsidion.xyz",
            registryAddress: registryContract.address,
            vkeyHash: fixtureVkeyHash(fixture),
          },
          masterSecret: Fr.random(),
        },
        {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          gate: rail.gate,
          policy: rail.policy,
        },
      )
      await waitForPaylinkDepositMined(node, shortParams)
      expect(await creatorBalance()).toBe(balBeforeShort - PAYLINK_AMOUNT)

      // Advance chain time past the window by mining blocks (the sandbox clock warps per
      // block, and CI runs --no-ticker so nothing else mines). Bounded so a stuck clock
      // fails loudly instead of spinning.
      for (let i = 0; i < 12 && BigInt(await getChainTimestamp(node)) <= shortUntil; i++) {
        await sendEmptyTxs(wallet, sandbox.accounts[0]!, 1, sandbox.sponsoredFeePaymentMethod)
      }
      expect(BigInt(await getChainTimestamp(node))).toBeGreaterThan(shortUntil)
      const refundTx = await paylinkService.refundSponsoredPaylink(shortParams, {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      })
      expect(refundTx).toBeTruthy()
      expect(await creatorBalance()).toBe(balBeforeShort)
    },
    // The first zkJWT fixture of a job pays a cold nargo compile (~5 min on a CI runner).
    TIMEOUT * 3,
  )

  afterAll(() => {
    // generateZkJwtFixtureForCaller installs the Google/Apple JWKS fetch interceptor.
    restoreFetch()
  })
})
