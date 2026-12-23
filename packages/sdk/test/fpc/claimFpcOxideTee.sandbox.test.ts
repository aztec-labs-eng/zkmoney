/**
 * ClaimFPC sponsorship of TEE-attested batches on the oxide token, each built with
 * `buildSponsoredTeeOperation`: a direct and an email paylink's create and claim, a transfer and a
 * withdrawal. The email link's expired refund goes through `PaylinkService`.
 *
 * Batch shapes:
 *   create:   [authorize_intents(pull), deposit, announce, publish_da]
 *   claim:    [authorize_intents(claim), claim, publish_da]
 *   transfer: [authorize_intents(transfer), transfer, publish_da]
 *   withdraw: [authorize_intents(burn), withdraw, the FPC's relay of the release, publish_da]
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { TxHash, Capsule } from "@aztec-labs/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { escrowTerms } from "../utils/paylink/escrowTerms.js"
import { readL1Claim } from "../utils/paylink/paylinkL1Claim.js"
import {
  buildClaimSubscribePayload,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../src/feePaymentMethod/index.js"
import { claimFpcSpendable, claimSponsorOf } from "../../src/services/claimFpc/claimSponsor.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "../../src/services/tee/sponsoredTeeOperation.js"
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
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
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
import {
  AZTEC,
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  fixtureRail,
  nameClaimGate,
  TEST_RAIL_REGISTERED,
  setupClaimFPC,
  txFeeLimit,
} from "../utils/claimFpc/claimFpcFixture.js"
import {
  fundRelayBalance,
  releasedWithdrawal,
  setupRelease,
} from "../utils/claimFpc/releaseFixture.js"
import { relayBalanceOf, type RelayFixture } from "../utils/relay/relayFixture.js"
import { exitRailEntries } from "../utils/relay/sponsoredExit.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import { buildTokenOperationCall } from "../../src/services/tee/tokenOperationCall.js"
import { planWithdrawal } from "../../src/services/withdrawal/planWithdrawal.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))

/** The message `authorize_intents` verifies for `account`. */
const intentsAuthWitHash = (account: ObsidionAccount, intents: Fr[]) =>
  computeIntentsOnlyAuthWitHash(
    account.getAddress(),
    { chainId: account.getChainId(), version: account.getVersion() },
    intents,
  )

/** The short link's announce a create carries, as `createSponsoredPaylink` sends it. */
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

/** An escrow the suite funds and claims by hand. */
type Escrow = {
  keys: Awaited<ReturnType<typeof derivePaylinkKeys>>
  instance: ContractInstanceWithAddress
  contract: Contract
  classWitness: ClassWitnessInput
}

/** What differs between the suite's batches. A batch with no resolver spends the user's own notes. */
type Batch = Pick<
  SponsoredTeeOperationArgs,
  "operations" | "buildOperationCall" | "operationClassWitnesses"
> &
  Partial<
    Pick<
      SponsoredTeeOperationArgs,
      "resolveSpendMetadata" | "teeUnsignedInteractions" | "withdrawalExecutor"
    >
  >

describe("ClaimFPC × OxideToken TEE (sponsored paylink on the real token)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let relay: RelayFixture
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountContract: Contract
  let paylinkArtifact: ContractArtifact
  let emailArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let userSpendResolver: SpendMetadataResolver

  const PAYLINK_AMOUNT = 10n ** 18n
  const L1_RECIPIENT = EthAddress.fromString(`0x${"ab".repeat(20)}`)
  /** What the FPC's relay balance starts with: a few releases' worth. */
  const RELAY_BALANCE = 2_000n * AZTEC

  const chain = () => ({ chainId: user.getChainId(), version: user.getVersion() })

  const userBalance = async () =>
    BigInt(
      (
        await sandbox.tokenContract.methods.balance_of!(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result,
    )

  /** Sends a batch on the user's rail, which the user's account call authorizes by `intents`. */
  const sendSponsored = async (intents: Fr[], batch: Batch): Promise<TxHash> => {
    const { wallet, node, tokenContract, teeSigner } = sandbox
    const userAddr = user.getAddress()
    const authCall = (
      await accountContract.methods.authorize_intents!(padIntentHashes(intents)).request()
    ).calls[0]!
    const op = await buildSponsoredTeeOperation(
      { wallet, node },
      {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: userAddr,
        tokenContract: tokenContract as unknown as Contract,
        signer: teeSigner,
        ...(batch.resolveSpendMetadata
          ? {}
          : {
              resolveSpendMetadata: userSpendResolver,
              resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
            }),
        accountCall: { call: authCall, classWitness: accountWitness },
        intentHashes: intents,
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await intentsAuthWitHash(user, intents),
        ),
        ...batch,
      },
    )
    const sent = await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: userAddr,
      additionalScopes: [userAddr, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
    })
    return (sent as { receipt: { txHash: TxHash } }).receipt.txHash
  }

  /** A fresh escrow of `artifact`, registered with its keys in the suite's wallet. */
  const newEscrow = async (artifact: ContractArtifact): Promise<Escrow> => {
    const { wallet } = sandbox
    const keys = await derivePaylinkKeys({ secretKey: Fr.random(), fallbackSecret: Fr.random() })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial: keys })
    // The deposit tags every note it mints, the funder's change note included, with the escrow as
    // sender, and the wallet finds the oxide token's notes by sender tag only.
    await wallet.registerSender(instance.address)
    return {
      keys,
      instance,
      contract: Contract.at(instance.address, artifact, wallet),
      classWitness: await classWitnessFor(instance),
    }
  }

  /** Funds `escrow` with `deposit`, which pulls the amount from the user under the user's intent. */
  const sponsoredCreate = async (
    escrow: Escrow,
    deposit: ContractFunctionInteraction,
  ): Promise<TxHash> => {
    const { wallet, tokenContract, contractService } = sandbox
    const pull = tokenContract.methods.transfer!(
      user.getAddress(),
      escrow.instance.address,
      PAYLINK_AMOUNT,
      emptyTransferMeta(),
      0,
    )
    const pullIntent = await computeAuthWitMessageHash(
      { caller: escrow.instance.address, action: pull },
      chain(),
    )
    return sendSponsored([pullIntent], {
      operations: [
        { kind: "outerCall", interaction: deposit, additionalScopes: [escrow.instance.address] },
      ],
      buildOperationCall,
      operationClassWitnesses: [escrow.classWitness],
      teeUnsignedInteractions: [await linkAnnounce(wallet, contractService)],
    })
  }

  /** Runs `claim` on `escrow`, which the user authorizes as the claim's recipient. */
  const sponsoredClaim = async (
    escrow: Escrow,
    claim: ContractFunctionInteraction,
    depositTxHash: TxHash,
  ): Promise<TxHash> => {
    const claimIntent = await computeAuthWitMessageHash(
      { caller: fpc.fpcAddress, action: claim },
      chain(),
    )
    return sendSponsored([claimIntent], {
      operations: [
        { kind: "outerCall", interaction: claim, additionalScopes: [escrow.instance.address] },
      ],
      buildOperationCall,
      resolveSpendMetadata: makePaylinkSpendMetadataResolver(
        escrow.instance,
        depositTxHash,
        escrow.keys,
      ),
      operationClassWitnesses: [escrow.classWitness],
    })
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
    userSpendResolver = await user.makeSpendMetadataResolver()

    // Fund the user's private balance through the bridge rail.
    await sandbox.fundPrivateBalance({
      amount: PAYLINK_AMOUNT * 10n,
      recipient: user.getAddress(),
    })

    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
    emailArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)

    // The rail of a registered user: any call, and the release a burn's batch requests.
    relay = await setupRelease(sandbox)
    const config = await makeTestClaimFpcConfig(
      [
        {
          name: TEST_RAIL_REGISTERED,
          gate: "nameClaim",
          entries: await exitRailEntries([relay.oxideWithdrawer]),
        },
      ],
      { relayLedger: relay.ledger.address },
    )
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    await fundRelayBalance(sandbox, relay, fpc.fpcAddress, RELAY_BALANCE)
  }, TIMEOUT)

  it(
    "sponsored create + sponsored claim of a REAL-token paylink, TEE-attested, single sim each",
    async () => {
      const { wallet, node, tokenContract } = sandbox
      const userAddr = user.getAddress()

      // Subscribe: the account call alone, with no intents.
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
      await wallet.sendTx(subscribePayload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [userAddr],
      })

      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const escrow = await newEscrow(paylinkArtifact)
      const depositTxHash = await sponsoredCreate(
        escrow,
        escrow.contract.methods.deposit!(
          PAYLINK_AMOUNT,
          0n,
          untilClaimable,
          untilClaimable,
          tokenContract.address,
          userAddr,
          emptyTransferMeta(),
        ),
      )

      const balanceBefore = await userBalance()
      await sponsoredClaim(
        escrow,
        escrow.contract.methods.claim!(
          userAddr,
          Fr.random(),
          emptyTransferMeta(),
          await escrowTerms(escrow.contract, userAddr),
        ),
        depositTxHash,
      )
      expect((await userBalance()) - balanceBefore).toBe(PAYLINK_AMOUNT)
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

      const untilClaimable = BigInt((await getChainTimestamp(node)) + 86400)
      const preEmailHash = Fr.fromHexString(fixture.public_inputs[2]!)
      const escrow = await newEscrow(emailArtifact)
      const depositTxHash = await sponsoredCreate(
        escrow,
        escrow.contract.methods.deposit!(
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
        ),
      )

      const balanceBefore = await userBalance()
      const { zkProof } = toZkProofClaimInput(fixture)
      const [, emailHash, , audHash, iat, jwkId, hIss] = zkProof.public_inputs.map((hex) =>
        Fr.fromHexString(hex),
      )
      await sponsoredClaim(
        escrow,
        escrow.contract.methods.claim!(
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
          await escrowTerms(escrow.contract, userAddr),
        ),
        depositTxHash,
      )
      expect((await userBalance()) - balanceBefore).toBe(PAYLINK_AMOUNT)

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
        teeSigner,
      )
      const sponsor = claimSponsorOf(rail, fpc.fpcAddress, fpc.fpcArtifact)
      const balBeforeShort = await userBalance()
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
        sponsor,
      )
      await waitForPaylinkDepositMined(node, shortParams)
      expect(await userBalance()).toBe(balBeforeShort - PAYLINK_AMOUNT)

      // Advance chain time past the window by mining blocks (the sandbox clock warps per
      // block, and CI runs --no-ticker so nothing else mines). Bounded so a stuck clock
      // fails loudly instead of spinning.
      for (let i = 0; i < 12 && BigInt(await getChainTimestamp(node)) <= shortUntil; i++) {
        await sendEmptyTxs(wallet, sandbox.accounts[0]!, 1, sandbox.sponsoredFeePaymentMethod)
      }
      expect(BigInt(await getChainTimestamp(node))).toBeGreaterThan(shortUntil)
      await paylinkService.refundSponsoredPaylink(shortParams, sponsor)
      expect(await userBalance()).toBe(balBeforeShort)
    },
    // The first zkJWT fixture of a job pays a cold nargo compile (~5 min on a CI runner).
    TIMEOUT * 3,
  )

  afterAll(() => {
    // generateZkJwtFixtureForCaller installs the Google/Apple JWKS fetch interceptor.
    restoreFetch()
  })

  it(
    "sponsored direct transfer and sponsored withdraw on the real token, TEE-attested",
    async () => {
      const { wallet, tokenContract } = sandbox
      const userAddr = user.getAddress()

      const buildTokenOpCall = (op: Operation, capsules: Capsule[]) =>
        buildTokenOperationCall(tokenContract, op, capsules)

      // The FPC dispatches the op, so it is a delegated spend that the account's intent authorizes.
      // The fresh nonce salts the intent's hash.
      const sponsoredTokenOp = async (op: Operation) => {
        const intentHash = await computeAuthWitMessageHash(
          { caller: fpc.fpcAddress, action: buildTokenOpCall(op, []) },
          chain(),
        )
        return sendSponsored([intentHash], {
          operations: [op],
          buildOperationCall: buildTokenOpCall,
          operationClassWitnesses: [undefined],
          withdrawalExecutor: EthAddress.fromString(
            sandbox.oxideStack.l1Deployment.multiStepExecutor,
          ),
        })
      }

      const before = await userBalance()
      await sponsoredTokenOp({
        kind: "transfer",
        from: userAddr,
        to: sandbox.accounts[1]!.getAddress(),
        amount: PAYLINK_AMOUNT,
        authwitNonce: Fr.random(),
      })
      const afterTransfer = await userBalance()
      expect(before - afterTransfer).toBe(PAYLINK_AMOUNT)

      // What TokenService sends: the burn, whose batch requests its release from aztec-relay.
      const spendable = () =>
        claimFpcSpendable(wallet, fpc.fpcAddress, fpc.fpcArtifact, userAddr, rail.railId)
      const allowanceBefore = await spendable()
      const withdrawal = await planWithdrawal(
        wallet,
        sandbox.contractService,
        tokenContract.address,
        {
          from: userAddr,
          recipient: L1_RECIPIENT,
          amount: PAYLINK_AMOUNT,
          authwitNonce: Fr.random(),
        },
        await releasedWithdrawal(sandbox, relay),
        claimSponsorOf(rail, fpc.fpcAddress, fpc.fpcArtifact),
      )
      const burnTx = await sponsoredTokenOp(withdrawal)
      expect(afterTransfer - (await userBalance())).toBe(PAYLINK_AMOUNT)

      // The burn made one withdrawal, which the enclave signed.
      const withdrawals = await readL1Claim(sandbox, burnTx, userAddr)
      expect(withdrawals).toHaveLength(1)
      expect(withdrawals[0]!.amount).toBe(PAYLINK_AMOUNT)
      expect(withdrawals[0]!.recipient).toEqual(L1_RECIPIENT)
      expect(withdrawals[0]!.signedByEnclave).toBe(true)
      // The release's max cost came off the allowance beside the batch's fee limit, and the ledger
      // holds it out of the FPC's relay balance.
      const { charge } = withdrawal.release
      expect(charge).toBeGreaterThan(0n)
      expect(await spendable()).toBe(
        allowanceBefore - (await txFeeLimit(sandbox.node, burnTx)) - charge,
      )
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(RELAY_BALANCE - charge)
    },
    TIMEOUT,
  )
})
