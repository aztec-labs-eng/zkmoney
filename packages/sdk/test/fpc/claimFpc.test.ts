/**
 * ClaimFPC e2e: NameClaim-gated, top-of-stack sponsorship against a live sandbox.
 *
 *  1. `subscribe_with_name_claim` — one tx takes a fresh, never-funded account from nothing to
 *     initialized + first transfer: the batch carries the account class's no-payload setup
 *     constructor (ByClass-whitelisted) plus the transfer, gated by the (synthetic) domain-owner
 *     NameClaim and the bootstrap-key L2 binding signature.
 *  2. `sponsor` — follow-up batches; the SubscriptionNote decrements and refills after the
 *     configured window once exhausted.
 *  3. Negative paths: claim replay (same oxide account), non-whitelisted call, bad claim
 *     signature, exhausted allowance before the refill window.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import type { TxHash } from "@aztec/stdlib/tx"
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { keccak256, toBytes, type Hex } from "viem"
import {
  TestTokenContract,
  ClaimFPCContract,
  DEFAULT_CONTRACTS,
  claimFpcOverheadGas,
  getHardcodedArtifact,
  type ContractService,
} from "@obsidion/contracts"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import { GOOGLE_CLIENT_ID, restoreFetch } from "../utils/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../utils/generateZkJwtFixture.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH,
  type ClaimFpcMeasuredTx,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { buildRecoverAccountCall } from "../../src/obsidion/alpha/account/recovery.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, deployTestToken, getChainTimestamp, mintTokensToPrivate } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture, withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"
import { emptyTransferMeta } from "@obsidion/core/constants"

const MAX_FEE = 10n ** 21n
const TRANSFER_AMOUNT = 10n ** 18n
const BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego")))

describe("ClaimFPC: NameClaim-gated sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let recipient: AztecAddress
  let user: ObsidionAccount
  let userSecret: Fr
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let paylinkArtifact: ContractArtifact
  let paylinkClassId: Fr
  let emailArtifact: ContractArtifact
  let emailClassId: Fr
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let whitelistEntries: Parameters<typeof makeTestClaimFpcConfig>[0]
  let contractService: ContractService

  function transferInteraction(from: AztecAddress, nonce: number, amount = TRANSFER_AMOUNT) {
    return token.methods.transfer(from, recipient, amount, emptyTransferMeta(), nonce)
  }

  async function buildSponsoredTransfer(
    account: ObsidionAccount,
    provider: EcdsaK256AlphaAuthProvider,
    nonce: number,
    amount = TRANSFER_AMOUNT,
    fpcAddress?: AztecAddress,
  ) {
    const interaction = transferInteraction(account.getAddress(), nonce, amount)
    const call = (await interaction.request()).calls[0]!
    const intentHash = await computeAuthWitMessageHash(
      { caller: fpcAddress ?? fpc.fpcAddress, action: interaction },
      { chainId: account.getChainId(), version: account.getVersion() },
    )
    const combinedWitness = await provider.createAuthWit(
      await computeIntentsOnlySignatureHash([intentHash]),
    )
    return { call, intentHash, combinedWitness }
  }

  async function buildAuthorizeIntentsCall(intentHash: Fr) {
    return (
      await accountContract.methods.authorize_intents(padIntentHashes([intentHash])).request()
    ).calls[0]!
  }

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    admin = setup.accounts[0]!
    sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
    contractService = setup.contractService
    recipient = setup.accounts[1]!.getAddress()

    // Fresh user: registered + funded with tokens, NEVER initialized (no self-tx).
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    userSecret = Fr.random()
    user = await wallet.createObsidionAccount(userSecret, userAuthProvider)

    const deployed = await deployTestToken(
      wallet,
      admin.getAddress(),
      admin.getAddress(),
      user.getAddress(),
      TRANSFER_AMOUNT * 100n,
    )
    token = deployed.contract as TestTokenContract

    accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())
    const accountSelector = (name: string) => accountContract.methods[name]!.selector()

    paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
    paylinkClassId = (await getContractClassFromArtifact(paylinkArtifact)).id
    const paylinkSelector = async (name: string) => {
      const abi = paylinkArtifact.functions.find((f) => f.name === name)!
      return FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
    }
    const depositSelector = await paylinkSelector("deposit")

    emailArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)
    emailClassId = (await getContractClassFromArtifact(emailArtifact)).id
    const emailSelector = async (name: string) => {
      const abi = emailArtifact.functions.find((f) => f.name === name)!
      return FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
    }

    const sampleCall = (await transferInteraction(user.getAddress(), 0).request()).calls[0]!
    const noopSelector = await token.methods.noop.selector()
    // Allowance budget: subscribe burns 1, then the sponsor test, the sponsored paylink
    // creation + claim (direct), the email creation + claim, and the recovery + its
    // proof transfer each burn one more.
    whitelistEntries = [
      {
        kind: KIND_BY_CLASS,
        target: emailClassId,
        selector: (await emailSelector("deposit")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: emailClassId,
        selector: (await emailSelector("claim")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_ADDRESS,
        target: token.address.toField(),
        selector: sampleCall.selector.toField(),
        max_fee: MAX_FEE,
      },
      {
        // Side-effect-free call: a batch of just this one meters as the entrypoint overhead alone.
        kind: KIND_BY_ADDRESS,
        target: token.address.toField(),
        selector: noopSelector.toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: paylinkClassId,
        selector: depositSelector.toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: paylinkClassId,
        selector: (await paylinkSelector("claim")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: accountWitness.classId,
        selector: (await accountSelector("entrypoint_setup_intents_only")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: accountWitness.classId,
        selector: (await accountSelector("authorize_intents")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: accountWitness.classId,
        selector: (await accountSelector("recover_account")).toField(),
        max_fee: MAX_FEE,
      },
      {
        kind: KIND_BY_CLASS,
        target: accountWitness.classId,
        selector: (await accountSelector("recover_account_setup")).toField(),
        max_fee: MAX_FEE,
      },
    ]
    const config = await makeTestClaimFpcConfig(whitelistEntries, { maxDailyTx: 10 })
    fpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, config)
    fpcContract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
  }, TIMEOUT)

  it(
    "claim + account setup + first transfer in one sponsored tx",
    async () => {
      expect(await user.getIsInitialized()).toBe(false)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        1,
      )
      // Onboarding is just another whitelisted call: the account class's no-payload setup
      // entrypoint, built client-side and proven ByClass.
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
      const setupCall = (
        await accountContract.methods
          .entrypoint_setup_intents_only(
            padIntentHashes([intentHash]),
            Array.from(pubKeyX),
            Array.from(pubKeyY),
          )
          .request()
      ).calls[0]!

      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [setupCall, call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        claim: witness,
      })

      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("subscribe[account_setup,test_token.transfer]", payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor("subscribe[account_setup,test_token.transfer]"),
        }),
      )

      expect(await user.getIsInitialized()).toBe(true)
      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress())
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(fpc.config.max_daily_tx - 1)
    },
    TIMEOUT,
  )

  it(
    "sponsor: follow-up transfer under daily limits decrements the subscription",
    async () => {
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        2,
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })

      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("sponsor[authorize_intents,test_token.transfer]", payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor("sponsor[authorize_intents,test_token.transfer]"),
        }),
      )

      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress())
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(fpc.config.max_daily_tx - 2)
    },
    TIMEOUT,
  )

  it(
    "sponsor: an exhausted allowance refuses, then refills after the refill period",
    async () => {
      // Tiny second FPC: allowance 2 (subscribe consumes 1), short refill window.
      // The SAME user re-subscribes here -- the subscription nullifier is siloed
      // per FPC instance -- with the same whitelist so the transfer stays sponsorable.
      const REFILL_SECONDS = 300
      const fpc2 = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig(whitelistEntries, {
          maxDailyTx: 2,
          refillPeriodSeconds: BigInt(REFILL_SECONDS),
        }),
      )
      const fpc2Contract = ClaimFPCContract.at(fpc2.fpcAddress, fpc2.fpcArtifact, wallet)
      const sendOpts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        // Every send below — the subscribe included — carries [authorize_intents, transfer].
        fee: claimFpcSponsoredFee([{ name: "authorize_intents" }, { name: "transfer" }]),
      }

      const sponsorOnce = async (nonce: number) => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          nonce,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        return buildClaimSponsorPayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          policy: fpc2.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
        })
      }

      // Subscribe (first use: allowance 2 -> 1).
      {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          30,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          policy: fpc2.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          claim: witness,
        })
        await wallet.sendTx(payload, sendOpts)
      }

      // Second use exhausts the allowance (uses 1 -> 0)...
      await wallet.sendTx(await sponsorOnce(31), sendOpts)
      // ...so the next sponsor refuses.
      await expect(wallet.sendTx(await sponsorOnce(32), sendOpts)).rejects.toThrow(
        /daily allowance exhausted/i,
      )

      // Advance chain time past the window (the sandbox clock warps per block;
      // each mint mines one). Bounded so a stuck clock fails loudly.
      const start = await getChainTimestamp(wallet.node)
      for (let i = 0; i < 12; i++) {
        if ((await getChainTimestamp(wallet.node)) >= start + REFILL_SECONDS) break
        await mintTokensToPrivate(token, wallet, recipient, 1n, {
          from: admin.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
      }
      expect(await getChainTimestamp(wallet.node)).toBeGreaterThanOrEqual(start + REFILL_SECONDS)

      // The refill grants a fresh allowance (2 -> this use leaves 1).
      await wallet.sendTx(await sponsorOnce(33), sendOpts)
      const uses = await fpc2Contract.methods
        .get_subscription_uses(user.getAddress())
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(fpc2.config.max_daily_tx - 1)
    },
    TIMEOUT * 3,
  )

  it(
    "sponsors a bare authorize_intents batch (the account call's standalone measurement)",
    async () => {
      // A minimal one-call batch: authorizes an intent nothing consumes. Real shape for
      // pre-authorizing a later tx, and the gas recorder's standalone datum for
      // authorize_intents (whole tx minus the computed base = the call's marginal).
      const intentHash = Fr.random()
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash)],
        classWitnesses: [accountWitness],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      const usesBefore = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress())
            .simulate({ from: user.getAddress() })
        ).result,
      )
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("sponsor[authorize_intents]", payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor("sponsor[authorize_intents]"),
        }),
      )
      const usesAfter = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress())
            .simulate({ from: user.getAddress() })
        ).result,
      )
      expect(usesBefore - usesAfter).toBe(1)
    },
    TIMEOUT,
  )

  it(
    "charges exactly CLAIM_FPC_OVERHEAD_GAS for a batch that adds no side effects",
    async () => {
      // A private tx is metered on its side effects, and `noop` emits none — so this tx IS the
      // entrypoint's own overhead: the number the circuit charges once per batch and the deploy
      // config subtracts from measured txs to get per-call marginals. Two things are asserted
      // against the live sandbox: the gas the wallet would cap this tx at, and the side effects
      // that number is computed from.
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
      })
      let simulated: ClaimFpcMeasuredTx | undefined
      const sent = await wallet.sendTx(
        payload,
        withClaimFpcGasCapture(
          payload,
          {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            // `noop` is a test-only whitelist entry with no inventory marginal, so the batch
            // declares the bare entrypoint overhead — which is all this tx spends.
            fee: claimFpcSponsoredFee([]),
          },
          (gas) => {
            simulated = gas
          },
        ),
      )
      expect(simulated).toEqual(claimFpcOverheadGas())

      const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
      const effect = await wallet.node.getTxEffect(txHash)
      expect(effect, "sponsored tx effect not indexed").toBeDefined()
      const { nullifiers, noteHashes, privateLogs, publicDataWrites, l2ToL1Msgs } = effect!.data
      expect({
        // The tx-request nullifier plus the spent SubscriptionNote.
        nullifiers: nullifiers.length,
        // The refreshed SubscriptionNote and its delivery log.
        noteHashes: noteHashes.length,
        privateLogs: privateLogs.length,
        // The fee payer's balance, written by the private tx base rollup.
        publicDataWrites: publicDataWrites.length,
        l2ToL1Msgs: l2ToL1Msgs.length,
      }).toEqual({
        nullifiers: 2,
        noteHashes: 1,
        privateLogs: 1,
        publicDataWrites: 1,
        l2ToL1Msgs: 0,
      })
      expect(privateLogs[0]!.emittedLength).toBe(SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH)
    },
    TIMEOUT,
  )

  it(
    "rejects a non-whitelisted call",
    async () => {
      const interaction = token.methods.mint_to_private(user.getAddress(), 1n)
      const call = (await interaction.request()).calls[0]!
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          policy: fpc.policy,
          user: user.getAddress(),
          innerCalls: [call],
        }),
      ).rejects.toThrow(/policy has no entry/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a forged policy witness on-chain",
    async () => {
      const interaction = token.methods.mint_to_private(user.getAddress(), 1n)
      const call = (await interaction.request()).calls[0]!
      const forgedEntry = {
        kind: KIND_BY_ADDRESS,
        target: token.address.toField(),
        selector: call.selector.toField(),
        max_fee: MAX_FEE,
      }
      const forgedPolicy = {
        ...fpc.policy,
        entries: [...fpc.policy.witnesses.map(({ entry }) => entry), forgedEntry],
        witnesses: [...fpc.policy.witnesses, { ...fpc.policy.witnesses[0]!, entry: forgedEntry }],
      }
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: forgedPolicy,
        user: user.getAddress(),
        innerCalls: [call],
      })

      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
        }),
      ).rejects.toThrow(/invalid policy merkle proof/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a tampered NameClaim signature",
    async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const provider2 = new EcdsaK256AlphaAuthProvider(signingKey)
      const user2 = await wallet.createObsidionAccount(Fr.random(), provider2)
      await mintTokensToPrivate(token, wallet, user2.getAddress(), TRANSFER_AMOUNT, {
        from: admin.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })

      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(user2.getAddress(), NAME_HASH, freshBootstrap)
      witness.claimSig[10]! ^= 0xff

      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user2,
        provider2,
        1,
        0n,
      )
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user2.getAddress(),
        innerCalls: [call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        claim: witness,
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user2.getAddress(),
          additionalScopes: [user2.getAddress()],
        }),
      ).rejects.toThrow(/invalid NameClaim signature/i)
    },
    TIMEOUT,
  )

  it(
    "sponsors a DIRECT paylink creation via the class-id whitelist, then the link is claimable",
    async () => {
      const PAYLINK_AMOUNT = TRANSFER_AMOUNT
      const untilClaimable = BigInt((await getChainTimestamp(wallet.node)) + 86400)

      // Counterfactual escrow: per-link instances are unknowable at deploy time -- exactly what
      // BY_CLASS whitelisting exists for. Deployed with keys from a known secret so the escrow's
      // self-owned note (and its token notes) are discoverable in this shared test PXE.
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        taggingSecret: Fr.random(),
      })
      const depositArgs = [PAYLINK_AMOUNT, 0n, untilClaimable, token.address, user.getAddress()]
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

      // The deposit tags the escrow's balance note and the funder's change note as sender = the
      // escrow, so the minting PXE only sees them once the escrow is a tracked sender.
      await wallet.registerSender(instance.address)

      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const depositCall = (await escrow.methods.deposit(...depositArgs).request()).calls[0]!

      // The escrow pulls the funding from the user (deposit's explicit `sender`): the token sees
      // from=user, msg_sender=escrow, and consumes the user's collapsed authwit. Nonce 0 -- the
      // paylink lib hardcodes it.
      const pullInteraction = token.methods.transfer(
        user.getAddress(),
        instance.address,
        PAYLINK_AMOUNT,
        emptyTransferMeta(),
        0,
      )
      const intentHash = await computeAuthWitMessageHash(
        { caller: instance.address, action: pullInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )

      const paylinkWitness = await classWitnessFor(instance)
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), depositCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })

      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("sponsor[authorize_intents,paylink_direct.deposit]", payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), instance.address],
          fee: sponsoredFeeFor("sponsor[authorize_intents,paylink_direct.deposit]"),
        }),
      )

      // The sponsored creation produced a REAL paylink. Claim it SPONSORED too: the batch
      // dispatches claim(recipient) ByClass, and the explicit recipient routes the payout to
      // the claimant instead of msg_sender (the FPC) — what makes claiming whitelistable.
      // The claim is authorized BY the recipient (msg_sender = FPC ≠ recipient consumes the
      // recipient's authwit), so the batch carries authorize_intents over the claim intent —
      // a unique non-empty set (an EMPTY set would collide with any prior empty-intents
      // authorization: the intents-hash slot init nullifies a constant).
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      const claimInteraction = escrow.methods.claim(user.getAddress(), Fr.random())
      const claimCall = (await claimInteraction.request()).calls[0]!
      const claimIntentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([claimIntentHash]),
      )
      const claimAuthCall = (
        await accountContract.methods
          .authorize_intents(padIntentHashes([claimIntentHash]))
          .request()
      ).calls[0]!
      const claimPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [claimAuthCall, claimCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [claimIntentHash],
        combinedAuthWitness: claimWitness,
      })
      await wallet.sendTx(
        claimPayload,
        withClaimFpcGasRecord("sponsor[authorize_intents,paylink_direct.claim]", claimPayload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), instance.address],
          fee: sponsoredFeeFor("sponsor[authorize_intents,paylink_direct.claim]"),
        }),
      )

      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )

  it(
    "sponsors an EMAIL paylink creation and its zkJWT claim via the class-id whitelist",
    async () => {
      const PAYLINK_AMOUNT = TRANSFER_AMOUNT
      const untilClaimable = BigInt((await getChainTimestamp(wallet.node)) + 86400)

      // The claim's freshness gate rides an enqueued OidcKeyRegistry view — deploy one and
      // allowlist the fixture's (iss, aud, jwk). The proof is bound to THIS run's user, so it is
      // regenerated per run (nargo + bb.js, ~1 min) and never persisted over the shared fixture.
      const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())]).toString()
      const registryServer = new OidcKeyRegistryServer(
        wallet as never,
        admin,
        networkID,
        contractService,
      )
      const registryContract =
        await registryServer.deployOidcKeyRegistryAndInitialize(GOOGLE_CLIENT_ID)
      const fixture = await generateZkJwtFixtureForCaller(user.getAddress().toString(), {
        persist: false,
      })
      await registerFixtureRegistryEntries({
        registryServer,
        contractService,
        wallet,
        oidcKeyRegistryAddress: registryContract.address,
        registryArtifact: await contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.oidcKeyRegistry,
        ),
        deployerAccount: admin,
        fixture,
      })

      // ── Sponsored email deposit (same shape as direct + the registry/vkey binding) ──
      const preEmailHash = Fr.fromHexString(fixture.public_inputs[2]!)
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        taggingSecret: Fr.random(),
      })
      const depositArgs = [
        PAYLINK_AMOUNT,
        registryContract.address,
        fixtureVkeyHash(fixture),
        preEmailHash,
        0n,
        untilClaimable,
        token.address,
        user.getAddress(),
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

      const pullInteraction = token.methods.transfer(
        user.getAddress(),
        instance.address,
        PAYLINK_AMOUNT,
        emptyTransferMeta(),
        0,
      )
      const pullIntent = await computeAuthWitMessageHash(
        { caller: instance.address, action: pullInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const depositPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [
          await buildAuthorizeIntentsCall(pullIntent),
          (await escrow.methods.deposit(...depositArgs).request()).calls[0]!,
        ],
        classWitnesses: [accountWitness, emailWitness],
        intentHashes: [pullIntent],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([pullIntent]),
        ),
      })
      await wallet.sendTx(
        depositPayload,
        withClaimFpcGasRecord("sponsor[authorize_intents,paylink_email.deposit]", depositPayload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), instance.address],
          fee: sponsoredFeeFor("sponsor[authorize_intents,paylink_email.deposit]"),
        }),
      )

      // ── Sponsored zkJWT claim: proof bound to the recipient, recipient-authorized ──
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      const { zkProof } = toZkProofClaimInput(fixture)
      const [, emailHash, , audHash, iat, jwkId, hIss] = zkProof.public_inputs.map((hex) =>
        Fr.fromHexString(hex),
      )
      const claimInteraction = escrow.methods.claim(
        zkProof.vkey,
        zkProof.proof,
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
        hIss,
        user.getAddress(),
        Fr.random(),
      )
      const claimIntentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [
          await buildAuthorizeIntentsCall(claimIntentHash),
          (await claimInteraction.request()).calls[0]!,
        ],
        classWitnesses: [accountWitness, emailWitness],
        intentHashes: [claimIntentHash],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([claimIntentHash]),
        ),
      })
      await wallet.sendTx(
        claimPayload,
        withClaimFpcGasRecord("sponsor[authorize_intents,paylink_email.claim]", claimPayload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), instance.address],
          fee: sponsoredFeeFor("sponsor[authorize_intents,paylink_email.claim]"),
        }),
      )

      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )

  it(
    "sponsor: recovery enables a new key through the subscription rail",
    async () => {
      const newProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newProvider.getPubkeys()
      const recoverCall = await buildRecoverAccountCall(
        user.getAddress(),
        userSecret,
        newPubKeyX,
        newPubKeyY,
        false,
      )

      const usesBefore = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress())
            .simulate({ from: user.getAddress() })
        ).result,
      )

      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [recoverCall],
        classWitnesses: [accountWitness],
      })
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("sponsor[alpha_account.recover_account]", payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor("sponsor[alpha_account.recover_account]"),
        }),
      )

      const usesAfter = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress())
            .simulate({ from: user.getAddress() })
        ).result,
      )
      expect(usesAfter).toBe(usesBefore - 1)

      // The new key works: a follow-up sponsored transfer signed by the RECOVERED provider.
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        newProvider,
        90,
      )
      const transferPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      await wallet.sendTx(transferPayload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: sponsoredFeeFor("sponsor[authorize_intents,test_token.transfer]"),
      })
    },
    TIMEOUT,
  )

  it(
    "subscribe: recovery-setup claims and initializes a never-initialized account",
    async () => {
      const user2Secret = Fr.random()
      const user2Provider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const user2 = await wallet.createObsidionAccount(user2Secret, user2Provider)
      expect(await user2.getIsInitialized()).toBe(false)

      const recoveredProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [pubKeyX, pubKeyY] = await recoveredProvider.getPubkeys()
      const recoverSetupCall = await buildRecoverAccountCall(
        user2.getAddress(),
        user2Secret,
        pubKeyX,
        pubKeyY,
        true,
      )
      // Distinct bootstrap identity: the claim's eligibility nullifier is siloed per L1
      // identity, and BOOTSTRAP_PK already subscribed `user` to this instance.
      const { witness } = await makeNameClaimWitness(
        user2.getAddress(),
        toBytes(keccak256(toBytes("grego-recovered"))),
        "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffbb" as Hex,
      )

      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user2.getAddress(),
        innerCalls: [recoverSetupCall],
        classWitnesses: [await classWitnessFor(await user2.getContractInstance())],
        claim: witness,
      })
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord("subscribe[alpha_account.recover_account_setup]", payload, {
          from: NO_FROM,
          sendMessagesAs: user2.getAddress(),
          additionalScopes: [user2.getAddress()],
          fee: sponsoredFeeFor("subscribe[alpha_account.recover_account_setup]"),
        }),
      )

      expect(await user2.getIsInitialized()).toBe(true)
    },
    TIMEOUT,
  )

  afterAll(() => {
    // generateZkJwtFixtureForCaller installs the Google/Apple JWKS fetch interceptor.
    restoreFetch()
  })
})
