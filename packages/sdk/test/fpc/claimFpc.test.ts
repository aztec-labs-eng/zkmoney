/**
 * ClaimFPC e2e: NameClaim-gated, top-of-stack sponsorship against a live sandbox.
 *
 *  1. `subscribe_with_name_claim` — one tx takes a fresh, never-funded account from nothing to
 *     initialized + first transfer: the batch carries the account class's no-payload setup
 *     constructor (ByClass-whitelisted) plus the transfer, gated by the (synthetic) domain-owner
 *     NameClaim and the bootstrap-key L2 binding signature.
 *  2. `sponsor` — follow-up under the per-day/per-user limits; SubscriptionNote decrements.
 *  3. Negative paths: claim replay (same oxide account), non-whitelisted call, bad claim
 *     signature, daily tx_index replay, tx_index over the cap.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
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
import { readFileSync } from "fs"
import { resolve } from "path"
import { keccak256, toBytes, type Hex } from "viem"
import { TokenContract, ClaimFPCContract } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, deployTestToken, getChainTimestamp, mintTokensToPrivate } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { getChainDateInt } from "../utils/obsidionFpcFixture.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import {
  type ClaimFPCFixture,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"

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
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let paylinkArtifact: Awaited<ReturnType<typeof loadContractArtifact>>
  let paylinkClassId: Fr
  let accountArtifact: Awaited<ReturnType<typeof loadContractArtifact>>
  let accountContract: Contract
  let accountWitness: {
    classId: Fr
    saltedInitializationHash: Fr
    publicKeys: never
  }

  function transferInteraction(from: AztecAddress, nonce: number, amount = TRANSFER_AMOUNT) {
    return token.methods.transfer_private_to_private(from, recipient, amount, nonce)
  }

  async function buildSponsoredTransfer(
    account: ObsidionAccount,
    provider: EcdsaK256AlphaAuthProvider,
    nonce: number,
    amount = TRANSFER_AMOUNT,
  ) {
    const interaction = transferInteraction(account.getAddress(), nonce, amount)
    const call = (await interaction.request()).calls[0]!
    const intentHash = await computeAuthWitMessageHash(
      { caller: fpc.fpcAddress, action: interaction },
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
    recipient = setup.accounts[1]!.getAddress()

    // Fresh user: registered + funded with tokens, NEVER initialized (no self-tx).
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const deployed = await deployTestToken(
      wallet,
      admin.getAddress(),
      admin.getAddress(),
      user.getAddress(),
      TRANSFER_AMOUNT * 100n,
    )
    token = deployed.contract as TokenContract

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
    const accountSelector = async (name: string) => {
      const abi = accountArtifact.functions.find((f) => f.name === name)!
      return FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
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
    const paylinkSelector = async (name: string) => {
      const abi = paylinkArtifact.functions.find((f) => f.name === name)!
      return FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
    }
    const depositSelector = await paylinkSelector("deposit")

    const sampleCall = (await transferInteraction(user.getAddress(), 0).request()).calls[0]!
    // Uses budget: subscribe burns 1, then the sponsor test, the sponsored paylink
    // creation, and the sponsored claim each burn one more.
    const config = makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_ADDRESS,
          target: token.address.toField(),
          selector: sampleCall.selector.toField(),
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
      ],
      { defaultUses: 5 },
    )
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
        user: user.getAddress(),
        innerCalls: [setupCall, call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        claim: witness,
      })

      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress()],
      })

      expect(await user.getIsInitialized()).toBe(true)
      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress())
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(fpc.config.default_uses - 1)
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
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        date: await getChainDateInt(wallet.node),
        txIndex: 0,
      })

      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress()],
      })

      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress())
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(fpc.config.default_uses - 2)
    },
    TIMEOUT,
  )

  it(
    "rejects a sponsor with tx_index over the daily cap",
    async () => {
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        3,
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        user: user.getAddress(),
        innerCalls: [call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        date: await getChainDateInt(wallet.node),
        txIndex: fpc.config.max_daily_tx,
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [fpc.fpcAddress, user.getAddress()],
        }),
      ).rejects.toThrow(/tx_index exceeds daily limit/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a non-whitelisted call",
    async () => {
      const interaction = token.methods.mint_to_private(user.getAddress(), 1n)
      const call = (await interaction.request()).calls[0]!
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        user: user.getAddress(),
        innerCalls: [call],
        date: await getChainDateInt(wallet.node),
        txIndex: 1,
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [fpc.fpcAddress, user.getAddress()],
        }),
      ).rejects.toThrow(/call not whitelisted/i)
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
          additionalScopes: [fpc.fpcAddress, user2.getAddress()],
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
      const paylinkKeys = await derivePaylinkKeys()
      const depositArgs = [PAYLINK_AMOUNT, 0n, untilClaimable, token.address, user.getAddress()]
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

      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const depositCall = (await escrow.methods.deposit(...depositArgs).request()).calls[0]!

      // The escrow pulls the funding from the user (deposit's explicit `sender`): the token sees
      // from=user, msg_sender=escrow, and consumes the user's collapsed authwit. Nonce 0 -- the
      // paylink lib hardcodes it.
      const pullInteraction = token.methods.transfer_private_to_private(
        user.getAddress(),
        instance.address,
        PAYLINK_AMOUNT,
        0,
      )
      const intentHash = await computeAuthWitMessageHash(
        { caller: instance.address, action: pullInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )

      const paylinkWitness = {
        classId: paylinkClassId,
        saltedInitializationHash: await computeSaltedInitializationHash(instance),
        publicKeys: instance.publicKeys.toNoirStruct() as never,
      }
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), depositCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        date: await getChainDateInt(wallet.node),
        txIndex: 3,
      })

      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress(), instance.address],
      })

      // The sponsored creation produced a REAL paylink. Claim it SPONSORED too: the batch
      // dispatches claim(recipient) ByClass, and the explicit recipient routes the payout to
      // the claimant instead of msg_sender (the FPC) — what makes claiming whitelistable.
      // The claim is authorized BY the recipient (msg_sender = FPC ≠ recipient consumes the
      // recipient's authwit), so the batch carries authorize_intents over the claim intent —
      // a unique non-empty set (an EMPTY set would collide with any prior empty-intents
      // authorization: the intents-hash slot init nullifies a constant).
      const balanceBefore = (
        await token.methods.balance_of_private(user.getAddress()).simulate({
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
        user: user.getAddress(),
        innerCalls: [claimAuthCall, claimCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [claimIntentHash],
        combinedAuthWitness: claimWitness,
        date: await getChainDateInt(wallet.node),
        txIndex: 4,
      })
      await wallet.sendTx(claimPayload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress(), instance.address],
      })

      const balanceAfter = (
        await token.methods.balance_of_private(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )
})
