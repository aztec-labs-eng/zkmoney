/**
 * ClaimFPC sponsorship × TEE-attested AssertedToken: the composition the web
 * paylink rail runs on. A DIRECT paylink holding the REAL (oxide/asserted)
 * token is created AND claimed under ClaimFPC sponsorship, with the TEE
 * signing pipeline riding the wallet's staged execution (single sim) —
 * `buildSponsoredTeeOperation`. An EMAIL-locked paylink is then created
 * through the production `PaylinkService.createSponsoredPaylink` surface and
 * zk-claimed by the recipient on the fee-paying app path (email claim is
 * deliberately not sponsorable).
 *
 * Batch shapes (MAX_SPONSORED_CALLS = 4, exactly):
 *   create: [authorize_intents(pull), deposit, publish_da]
 *   claim:  [authorize_intents(claim), claim,   publish_da]
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract, type ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { TxHash, type Capsule } from "@aztec/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  type ClassWitnessInput,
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
import type { Operation, SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { TokenService } from "../../src/services/TokenService.js"
import {
  TIMEOUT,
  SENDER_ACCOUNT_INDEX,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  getChainTimestamp,
  setupAdditionalPXE,
  restoreFetch,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/zkJwtFixtureHelpers.js"
import { ensureZkJwtFixtureForCaller } from "../utils/generateZkJwtFixture.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"

const MAX_FEE = 10n ** 21n
const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))

describe("ClaimFPC × AssertedToken TEE (sponsored paylink on the real token)", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let paylinkClassId: Fr
  let paylinkEmailArtifact: ContractArtifact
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

    // Fund the user's REAL-token private balance through the bridge rail.
    await sandbox.fundPrivateBalance({
      amount: PAYLINK_AMOUNT * 10n,
      recipient: user.getAddress(),
    })

    accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
    paylinkClassId = (await getContractClassFromArtifact(paylinkArtifact)).id
    // The email whitelist entry MUST derive from the same artifact source
    // `createSponsoredPaylink` resolves through (ContractService), or the
    // in-circuit class-witness check rejects the deposit.
    paylinkEmailArtifact = await sandbox.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    const paylinkEmailClassId = (await getContractClassFromArtifact(paylinkEmailArtifact)).id

    const tokenField = sandbox.tokenContract.address.toField()
    const tokenSelector = async (name: string) => {
      const abi = (sandbox.tokenContract.artifact ?? paylinkArtifact).functions.find(
        (f) => f.name === name,
      )
      if (!abi) throw new Error(`token artifact has no ${name}`)
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }
    const artifactSelector = async (artifact: ContractArtifact, name: string) => {
      const abi = artifact.functions.find((f) => f.name === name)!
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }

    const config = await makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_ADDRESS,
          target: tokenField,
          selector: await tokenSelector("publish_da"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_ADDRESS,
          target: tokenField,
          selector: await tokenSelector("transfer"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_ADDRESS,
          target: tokenField,
          selector: await tokenSelector("withdraw"),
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
          // Email flavor: deposit + the post-expiry sender-authorized refund are
          // sponsorable (claim pays msg_sender and stays app-side; the grace
          // refund is fee-paying only — web links have no grace window).
          kind: KIND_BY_CLASS,
          target: paylinkEmailClassId,
          selector: await artifactSelector(paylinkEmailArtifact, "deposit"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_CLASS,
          target: paylinkEmailClassId,
          selector: await artifactSelector(paylinkEmailArtifact, "refund_post_claim"),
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
      // Allowance: subscribe + direct create/claim + email create/claim leg +
      // short-window create/refund + transfer + withdraw = 9 sponsored batches.
      { maxDailyTx: 10 },
    )
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
  }, TIMEOUT)

  afterAll(() => {
    restoreFetch()
  })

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
        policy: fpc.policy,
        user: userAddr,
        innerCalls: [setupCall],
        classWitnesses: [accountWitness],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([]),
        ),
        claim: witness,
      })
      await wallet.sendTx(
        subscribePayload,
        withClaimFpcGasRecord("subscribe[account_setup]", subscribePayload, {
          from: NO_FROM,
          sendMessagesAs: userAddr,
          additionalScopes: [fpc.fpcAddress, userAddr],
          fee: sponsoredFeeFor("subscribe[account_setup]"),
        }),
      )

      // ── Sponsored CREATE on the asserted token ─────────────────────────────
      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        taggingSecret: Fr.random(),
      })
      const depositArgs = [PAYLINK_AMOUNT, 0n, untilClaimable, tokenContract.address, userAddr]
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

      const pull = tokenContract.methods.transfer!(userAddr, instance.address, PAYLINK_AMOUNT, 0)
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
          policy: fpc.policy,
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
        },
      )
      const created = await wallet.sendTx(
        createOp.payload,
        withClaimFpcGasRecord(
          "sponsor[authorize_intents,paylink_direct.deposit,oxide_token.publish_da]",
          createOp.payload,
          {
            from: NO_FROM,
            sendMessagesAs: userAddr,
            additionalScopes: [fpc.fpcAddress, userAddr, ...createOp.sendOpts.additionalScopes],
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
          policy: fpc.policy,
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
            additionalScopes: [fpc.fpcAddress, userAddr, ...claimOp.sendOpts.additionalScopes],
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
    "sponsors EMAIL paylink create (recipient zk-claims) and a post-expiry sponsored refund",
    async () => {
      const { wallet, node, contractService, tokenContract, teeSigner } = sandbox
      const deployerAccount = sandbox.accounts[0]!
      const userAddr = user.getAddress()

      // The zkJWT fixture proves ownership of this exact email; the create must lock to it.
      const FIXTURE_EMAIL = "johnny@obsidion.xyz"

      // Recipient lives in its own PXE; the fixture binds to its address.
      const receiverSetup = await setupAdditionalPXE(node)
      const recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]!
      const receiverWallet = receiverSetup.wallet
      const fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())

      // OidcKeyRegistry deployed + seeded with the fixture's issuer/jwk/aud.
      const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
      const emailRegistryServer = new OidcKeyRegistryServer(
        // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
        wallet,
        deployerAccount,
        networkID.toString(),
        contractService,
      )
      const emailRegistryContract = await emailRegistryServer.deployOidcKeyRegistryAndInitialize(
        GOOGLE_CLIENT_ID,
      )
      const oidcKeyRegistryAddress = emailRegistryContract.address
      const emailRegistryArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.oidcKeyRegistry,
      )
      await emailRegistryServer.addAudToContract(APPLE_AUD)
      await registerFixtureRegistryEntries({
        registryServer: emailRegistryServer,
        contractService,
        wallet,
        oidcKeyRegistryAddress,
        registryArtifact: emailRegistryArtifact,
        deployerAccount,
        fixture,
      })

      // ── Sponsored EMAIL create through the production SDK surface ─────────
      // Relies on the subscription the first test's subscribe leg wrote.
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
        oidcKeyRegistryAddress,
        teeSigner,
      )
      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const paylinkParams = await paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenContract.address,
          until_claimable: untilClaimable,
          email: {
            address: FIXTURE_EMAIL,
            registryAddress: oidcKeyRegistryAddress,
            vkeyHash: fixtureVkeyHash(fixture),
          },
          masterSecret: Fr.random(),
        },
        { fpcAddress: fpc.fpcAddress, fpcArtifact: fpc.fpcArtifact, policy: fpc.policy },
      )
      expect(paylinkParams.paylinkType).toBe(DEFAULT_CONTRACTS.paylinkEmail)
      expect(paylinkParams.email).toBe(FIXTURE_EMAIL)
      await waitForPaylinkDepositMined(node, paylinkParams)

      // ── Recipient claims with the zkJWT proof (fee-paying app path) ───────
      const tokenInstance = (await node.getContract(
        tokenContract.address,
      )) as ContractInstanceWithAddress
      const emailRegistryInstance = (await node.getContract(
        oidcKeyRegistryAddress,
      )) as ContractInstanceWithAddress
      const tokenArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      await receiverWallet.pxe.registerContractClass(tokenArtifact)
      await receiverWallet.pxe.registerContract(tokenInstance)
      await receiverWallet.pxe.registerContractClass(emailRegistryArtifact)
      await receiverWallet.pxe.registerContract(emailRegistryInstance)
      await receiverWallet.setAccounts([recipientAccount])
      const receiverTokenService = await TokenService.create(
        receiverWallet,
        recipientAccount,
        tokenContract.address,
        teeSigner,
      )
      const receiverPaylinkService = new PaylinkService(
        receiverWallet,
        recipientAccount,
        receiverTokenService,
        contractService,
        oidcKeyRegistryAddress,
        teeSigner,
      )

      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)
      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
      )
      await claimResult.txHash
      await claimResult.txPromise

      const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
      expect(balanceAfter - balanceBefore).toBe(PAYLINK_AMOUNT)

      // ── Short-window link: sponsored create, wait out expiry, sponsored refund ──
      // Exactly the web reclaim path: deposit opens immediately, the claim window
      // lapses unclaimed, and refund_post_claim pays the bound sender back under
      // the sender's authwit (the timestamp check runs at inclusion time, so the
      // refund tx's own block must postdate the window).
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
          until_claimable: shortUntil,
          email: {
            address: FIXTURE_EMAIL,
            registryAddress: oidcKeyRegistryAddress,
            vkeyHash: fixtureVkeyHash(fixture),
          },
          masterSecret: Fr.random(),
        },
        { fpcAddress: fpc.fpcAddress, fpcArtifact: fpc.fpcArtifact, policy: fpc.policy },
      )
      await waitForPaylinkDepositMined(node, shortParams)
      expect(await creatorBalance()).toBe(balBeforeShort - PAYLINK_AMOUNT)

      // Advance chain time past the window by mining blocks (the sandbox clock warps per
      // block, and CI runs --no-ticker so nothing else mines). Bounded so a stuck clock
      // fails loudly instead of spinning.
      for (let i = 0; i < 12 && BigInt(await getChainTimestamp(node)) <= shortUntil; i++) {
        await sendEmptyTxs(wallet, deployerAccount, 1, sandbox.sponsoredFeePaymentMethod)
      }
      expect(BigInt(await getChainTimestamp(node))).toBeGreaterThan(shortUntil)
      const refundTx = await paylinkService.refundSponsoredPaylink(shortParams, false, {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
      })
      expect(refundTx).toBeTruthy()
      expect(await creatorBalance()).toBe(balBeforeShort)
    },
    TIMEOUT,
  )

  it(
    "sponsored direct transfer and sponsored withdraw on the real token, TEE-attested",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      const buildTokenOpCall = (op: Operation, capsules: Capsule[]) => {
        switch (op.kind) {
          case "transfer":
            return tokenContract.methods.transfer!(
              op.from,
              op.to,
              op.amount,
              op.authwitNonce ?? 0,
            ).with({ capsules })
          case "withdraw":
            return tokenContract.methods.withdraw!(
              op.from,
              op.l1Recipient,
              op.amount,
              op.processorTip,
              op.proverTip,
              op.authwitNonce ?? 0,
            ).with({ capsules })
          default:
            throw new Error(`unexpected operation kind "${op.kind}"`)
        }
      }

      // The FPC dispatches the op directly (msg_sender = FPC ≠ from), so each is a delegated
      // spend authorized via the account's intent; the fresh nonce salts the authorize_once hash.
      // Batch shape mirrors TokenService's sponsored rails: [authorize_intents, op, publish_da].
      const sponsoredTokenOp = async (op: Operation, gasFlavor: string) => {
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
            policy: fpc.policy,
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
              await computeIntentsOnlySignatureHash([intentHash]),
            ),
          },
        )
        await wallet.sendTx(
          teeOp.payload,
          withClaimFpcGasRecord(gasFlavor, teeOp.payload, {
            from: NO_FROM,
            sendMessagesAs: userAddr,
            additionalScopes: [fpc.fpcAddress, userAddr, ...teeOp.sendOpts.additionalScopes],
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

      await sponsoredTokenOp(
        {
          kind: "withdraw",
          from: userAddr,
          l1Recipient: EthAddress.fromString(`0x${"ab".repeat(20)}`),
          amount: AMOUNT,
          processorTip: 0n,
          proverTip: 0n,
          authwitNonce: Fr.random(),
        },
        "sponsor[authorize_intents,oxide_token.withdraw,oxide_token.publish_da]",
      )
      expect(afterTransfer - (await balance())).toBe(AMOUNT)
    },
    TIMEOUT,
  )
})
