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
 */
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  Contract,
  type ContractBase,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import { type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { TxHash, type Capsule } from "@aztec-labs/stdlib/tx"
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
  type PlainWithdrawalContext,
} from "../../src/index.js"
import { readEscrowL1Claim, readL1Claim } from "../utils/paylink/paylinkL1Claim.js"
import { escrowTerms } from "../utils/paylink/escrowTerms.js"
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
import { buildSponsoredTeeOperation } from "../../src/services/tee/sponsoredTeeOperation.js"
import {
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../src/services/paylink/link/linkLocator.js"
import type { Operation } from "../../src/oxide/index.js"
import { buildOperationCall } from "../../src/services/paylink/claim/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "../../src/services/paylink/claim/paylinkSpendMetadata.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/escrow/paylinkKeys.js"
import type { SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService } from "../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../src/services/token/TokenService.js"
import {
  TIMEOUT,
  GOOGLE_CLIENT_ID,
  getChainTimestamp,
  restoreFetch,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/jwt/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../utils/jwt/generateZkJwtFixture.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../src/services/oidc/OidcKeyRegistryServer.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"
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
} from "../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpc/claimFpcShapes.js"
import { emptyTransferMeta, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
} from "@oxide/oxide-client/broadcaster_calls.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { buildTokenOperationCall } from "../../src/services/tee/tokenOperationCall.js"
import { planWithdrawal } from "../../src/services/withdrawal/plainWithdrawal.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))

/** The message `authorize_intents` verifies for `account`. */
const intentsAuthWitHash = (account: ObsidionAccount, intents: Fr[]) =>
  computeIntentsOnlyAuthWitHash(
    account.getAddress(),
    { chainId: account.getChainId(), version: account.getVersion() },
    intents,
  )

/** The short link's announce a create carries, as `createSponsoredPaylink` sends it. Every locator
 * log fills the log, so the payload does not move the gas. */
const linkAnnounce = async (
  wallet: Parameters<typeof linkAnnounceInteraction>[0],
  contractService: Parameters<typeof linkAnnounceInteraction>[1],
) =>
  linkAnnounceInteraction(
    wallet,
    contractService,
    LinkKind.Paylink,
    randomLinkKey(),
    new TextEncoder().encode("a synthetic paylink locator"),
  )

describe("ClaimFPC × OxideToken TEE (sponsored paylink on the real token)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let emailArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n
  const L1_RECIPIENT = EthAddress.fromString(`0x${"ab".repeat(20)}`)

  const plainWithdrawal = (): PlainWithdrawalContext => ({
    executor: EthAddress.fromString(sandbox.oxideStack.l1Deployment.plainWithdrawalExecutor),
    fee: HARNESS_WITHDRAWAL_FEE,
  })

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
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
    emailArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)

    // Production-shaped open policy. Allowance: subscribe + direct create/claim + email
    // create/claim + short-window create/refund + direct grace create/cancel + direct
    // short-window create/reclaim + transfer + withdraw + swap-claim create/claim_to_l1
    // = 15 sponsored batches.
    const config = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 })])
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  }, TIMEOUT)

  it(
    "sponsored create + sponsored claim of a REAL-token paylink, TEE-attested, single sim each",
    async () => {
      const { wallet, node, tokenContract, teeSigner } = sandbox
      const userAddr = user.getAddress()

      // Subscribe (account call alone, empty intents).
      const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
      const authorizeCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
      ).calls[0]!
      const subscribePayload = await buildClaimSubscribePayload({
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
      })
      // Not recorded: a NameClaim subscribe carrying the account call alone is fixture plumbing
      // (the shipped NameClaim rail admits the SIPA publish alone); the table prices the
      // registration shape.
      await wallet.sendTx(subscribePayload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [userAddr],
        fee: claimFpcSponsoredFee(rail.policy, []),
      })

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

  it(
    "sponsored cancel (inside the refund window) and reclaim (after expiry) of a DIRECT paylink, TEE-attested",
    async () => {
      const { wallet, node, tokenContract, teeSigner, contractService } = sandbox
      const userAddr = user.getAddress()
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
      const sponsor: ClaimSponsorContext = {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }
      const creatorBalance = async () =>
        BigInt(
          (await tokenContract.methods.balance_of!(userAddr).simulate({ from: userAddr })).result,
        )

      // ── Refund window: the web Cancel path. The link opens far in the future, so only the
      // sender-authorized refund can spend the escrow, on the sponsored rail.
      const balBefore = await creatorBalance()
      const now = BigInt(await getChainTimestamp(node))
      const graceParams = await paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenContract.address,
          window: {
            fromClaimable: now + 3600n,
            untilClaimable: now + 7200n,
            refundableUntil: now + 7200n,
          },
          masterSecret: Fr.random(),
        },
        sponsor,
      )
      await waitForPaylinkDepositMined(node, graceParams)
      expect(await creatorBalance()).toBe(balBefore - PAYLINK_AMOUNT)
      const cancelTx = await paylinkService.refundSponsoredPaylink(graceParams, sponsor)
      expect(cancelTx).toBeTruthy()
      expect(await creatorBalance()).toBe(balBefore)

      // ── Post-expiry: the web Reclaim path for a direct link. Same 30s window + mine-past
      // drive as the email case above.
      const shortUntil = BigInt((await getChainTimestamp(node)) + 30)
      const shortParams = await paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenContract.address,
          window: { fromClaimable: 0n, untilClaimable: shortUntil, refundableUntil: shortUntil },
          masterSecret: Fr.random(),
        },
        sponsor,
      )
      await waitForPaylinkDepositMined(node, shortParams)
      expect(await creatorBalance()).toBe(balBefore - PAYLINK_AMOUNT)
      for (let i = 0; i < 12 && BigInt(await getChainTimestamp(node)) <= shortUntil; i++) {
        await sendEmptyTxs(wallet, sandbox.accounts[0]!, 1, sandbox.sponsoredFeePaymentMethod)
      }
      expect(BigInt(await getChainTimestamp(node))).toBeGreaterThan(shortUntil)
      const reclaimTx = await paylinkService.refundSponsoredPaylink(shortParams, sponsor)
      expect(reclaimTx).toBeTruthy()
      expect(await creatorBalance()).toBe(balBefore)
    },
    TIMEOUT * 2,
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

  it(
    "sponsors real withdrawals with one or two L1 operations beside the finalization request",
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
