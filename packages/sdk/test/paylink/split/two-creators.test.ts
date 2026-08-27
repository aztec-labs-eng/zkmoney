/**
 * Two DIFFERENT creators, one day, one ClaimFPC — the cross-account half of the split rail.
 * sponsored.test.ts pins what ONE creator's repeated batches must not collide on; this file pins
 * what two accounts must not collide on: nothing a sponsored split batch emits may be keyed by
 * anything two distinct accounts share.
 *
 * Both pots carry the same member set, config and expiry; only the creator's own key material
 * differs, which is exactly what has to keep every emission apart.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { computeSiloedPrivateInitializationNullifier, siloNullifier } from "@aztec/stdlib/hash"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService, type PaylinkSponsorContext } from "../../../src/services/PaylinkService.js"
import { TokenService } from "../../../src/services/TokenService.js"
import { ContractService } from "../../../src"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { TIMEOUT, getChainTimestamp } from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { derivePotSigningPubkey, signPotProposal } from "../../../src/services/paylink/potSigning"
import {
  type ClaimFPCFixture,
  byAnyEntry,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  predictOxideAccount,
  setupClaimFPC,
} from "../../utils/claimFpcFixture"

const ALICE_BOOTSTRAP_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const BOB_BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex

/** Mirrors ClaimFPC's `DOM_SEP__CLAIM_SUBSCRIPTION` one-subscription-per-oxide-account nullifier. */
const DOM_SEP__CLAIM_SUBSCRIPTION = 1236
const FUND_AMOUNT = 250000n

interface Creator {
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  authProvider: EcdsaK256AlphaAuthProvider
  service: PaylinkService
  tokenService: TokenService
  /** Pot-signing master (the roster pubkey), distinct from the account secret. */
  potMaster: Fr
  /** Paylink key-derivation master — the wallet secret in production. */
  linkMaster: Fr
  bootstrapPk: Hex
  nameHash: Uint8Array
  /** Set once this account's first sponsored batch (subscribe + account setup) has landed. */
  subscribed: boolean
}

describe("PaylinkSplit: two creators, one day", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let node: AztecNode
  let token: AztecAddress
  let contractService: ContractService
  let alice: Creator
  let bob: Creator

  const makeCreator = async (bootstrapPk: Hex, name: string): Promise<Creator> => {
    const wallet = sandbox.wallet
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const account = await wallet.createObsidionAccount(Fr.random(), authProvider)

    const funding = await sandbox.tokenService.sendToken(
      account.getAddress(),
      (FUND_AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funding.txPromise

    const tokenService = await TokenService.create(wallet, account, token, sandbox.teeSigner)
    return {
      wallet,
      account,
      authProvider,
      service: new PaylinkService(
        wallet,
        account,
        tokenService,
        contractService,
        undefined,
        sandbox.teeSigner,
      ),
      tokenService,
      potMaster: Fr.random(),
      linkMaster: Fr.random(),
      bootstrapPk,
      nameHash: toBytes(keccak256(toBytes(name))),
      subscribed: false,
    }
  }

  /**
   * The sponsor context for one batch. The first batch an account sends carries the subscribe +
   * account-setup legs, exactly as the web wallet's `claimSponsorContext` decides it.
   */
  const sponsorFor = async (creator: Creator): Promise<PaylinkSponsorContext> => {
    const base = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      policy: fpc.policy,
    }
    if (creator.subscribed) return base
    const { witness } = await makeNameClaimWitness(
      creator.account.getAddress(),
      creator.nameHash,
      creator.bootstrapPk,
    )
    const [pubKeyX, pubKeyY] = await creator.authProvider.getPubkeys()
    creator.subscribed = true
    return {
      ...base,
      subscribe: {
        claim: witness,
        setupPubkey: { x: Array.from(pubKeyX), y: Array.from(pubKeyY) },
      },
    }
  }

  const nullifierMined = async (nullifier: Fr): Promise<boolean> => {
    const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [nullifier])
    return leaf?.data !== undefined
  }

  /** silo(fpc, H([oxide_account], DOM_SEP__CLAIM_SUBSCRIPTION)) — one subscription per L1 identity. */
  const claimSubscriptionNullifier = async (bootstrapPk: Hex): Promise<Fr> => {
    const oxide = predictOxideAccount(privateKeyToAccount(bootstrapPk).address)
    const inner = await poseidon2HashWithSeparator(
      [new Fr(BigInt(oxide))],
      DOM_SEP__CLAIM_SUBSCRIPTION,
    )
    return siloNullifier(fpc.fpcAddress, inner)
  }

  const escrowOf = async (
    creator: Creator,
    params: { initHash: Fr; secret: Fr; taggingPublicKey?: Point },
  ) =>
    creator.service.getContractAddress(
      DEFAULT_CONTRACTS.paylinkSplit,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    node = sandbox.node
    token = sandbox.tokenContract.address
    contractService = sandbox.contractService

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_split/paylink_split-PaylinkSplit.json",
    )
    contractService.overrideArtifact(
      DEFAULT_CONTRACTS.paylinkSplit,
      loadContractArtifact(
        JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
      ),
    )

    fpc = await setupClaimFPC(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([byAnyEntry()], { maxDailyTx: 24 }),
    )

    alice = await makeCreator(ALICE_BOOTSTRAP_PK, "split-two-creators-alice")
    bob = await makeCreator(BOB_BOOTSTRAP_PK, "split-two-creators-bob")
  }, TIMEOUT)

  it("two creators open matching pots back to back", async () => {
    const members = [alice.account.getAddress(), bob.account.getAddress()]
    const signerPubkeys = [
      await derivePotSigningPubkey(alice.potMaster),
      await derivePotSigningPubkey(bob.potMaster),
    ]
    const expiresAt = BigInt((await getChainTimestamp(node)) + 86400)
    // The same member set and the same config on both pots; only the creator's own key material
    // and the slot-0 rotation (the SDK seats the creator first) differ.
    const config = { threshold: 1, expiresAt, token }

    const alicePot = await alice.service.createSponsoredSplitLink(
      { ...config, members, signerPubkeys, masterSecret: alice.linkMaster },
      await sponsorFor(alice),
    )
    expect(await nullifierMined(await claimSubscriptionNullifier(alice.bootstrapPk))).toBe(true)

    const bobPot = await bob.service.createSponsoredSplitLink(
      {
        ...config,
        members: [...members].reverse(),
        signerPubkeys: [...signerPubkeys].reverse(),
        masterSecret: bob.linkMaster,
      },
      await sponsorFor(bob),
    )
    expect(await nullifierMined(await claimSubscriptionNullifier(bob.bootstrapPk))).toBe(true)

    // The two batch-level emissions that could have collided, pinned by value. (The third, the
    // account's `intents_hashes` slot, is siloed by the acting account and keyed by an authwit
    // hash over the escrow address — sponsored.test.ts pins its exact preimage.)
    // 1. The escrow's own initialization nullifier: silo(escrow, initHash), escrow being a pure
    //    function of the creator's paylink master secret.
    const aliceEscrow = await escrowOf(alice, alicePot)
    const bobEscrow = await escrowOf(bob, bobPot)
    expect(aliceEscrow.toString()).not.toBe(bobEscrow.toString())
    const aliceInit = await computeSiloedPrivateInitializationNullifier(
      aliceEscrow,
      alicePot.initHash,
    )
    const bobInit = await computeSiloedPrivateInitializationNullifier(bobEscrow, bobPot.initHash)
    expect(aliceInit.toString()).not.toBe(bobInit.toString())
    expect(await nullifierMined(aliceInit)).toBe(true)
    expect(await nullifierMined(bobInit)).toBe(true)

    // 2. The ClaimFPC subscription nullifier — the one emission in the batch whose preimage does
    //    NOT name the L2 account. It is keyed by the creator's own L1 OxideAccount, so two
    //    accounts sharing a master secret WOULD share it; two real users never do.
    expect((await claimSubscriptionNullifier(alice.bootstrapPk)).toString()).not.toBe(
      (await claimSubscriptionNullifier(bob.bootstrapPk)).toString(),
    )

    // Each creator seeds their own pot with the SAME amount.
    await alice.service.fundSponsoredSplitLink(alicePot, FUND_AMOUNT, await sponsorFor(alice))
    await bob.service.fundSponsoredSplitLink(bobPot, FUND_AMOUNT, await sponsorFor(bob))
    expect((await alice.service.getSplitLinkStatus(alicePot)).potTotal).toBe(FUND_AMOUNT)
    expect((await bob.service.getSplitLinkStatus(bobPot)).potTotal).toBe(FUND_AMOUNT)
  }, 2_400_000)

  it("each creator opens a SECOND pot, both members fund both, and both settle and pay out", async () => {
    const aliceAddr = alice.account.getAddress()
    const bobAddr = bob.account.getAddress()
    const alicePk = await derivePotSigningPubkey(alice.potMaster)
    const bobPk = await derivePotSigningPubkey(bob.potMaster)
    const expiresAt = BigInt((await getChainTimestamp(node)) + 86400)
    const config = { threshold: 1, expiresAt, token }

    // A second pot each, same day, same member set.
    const potA = await alice.service.createSponsoredSplitLink(
      {
        ...config,
        members: [aliceAddr, bobAddr],
        signerPubkeys: [alicePk, bobPk],
        masterSecret: alice.linkMaster,
      },
      await sponsorFor(alice),
    )
    const potB = await bob.service.createSponsoredSplitLink(
      {
        ...config,
        members: [bobAddr, aliceAddr],
        signerPubkeys: [bobPk, alicePk],
        masterSecret: bob.linkMaster,
      },
      await sponsorFor(bob),
    )

    // Cross-member funding: each member puts the SAME amount into BOTH pots.
    await alice.service.fundSponsoredSplitLink(potA, FUND_AMOUNT, await sponsorFor(alice))
    await bob.service.fundSponsoredSplitLink(potA, FUND_AMOUNT, await sponsorFor(bob))
    await bob.service.fundSponsoredSplitLink(potB, FUND_AMOUNT, await sponsorFor(bob))
    await alice.service.fundSponsoredSplitLink(potB, FUND_AMOUNT, await sponsorFor(alice))
    expect((await alice.service.getSplitLinkStatus(potA)).potTotal).toBe(FUND_AMOUNT * 2n)
    expect((await bob.service.getSplitLinkStatus(potB)).potTotal).toBe(FUND_AMOUNT * 2n)

    const amounts = [FUND_AMOUNT, FUND_AMOUNT]
    const info = await node.getNodeInfo()
    const signFor = async (creator: Creator, memberIndex: number, potAddress: AztecAddress) => {
      const { signature } = await signPotProposal({
        masterSecret: creator.potMaster,
        potAddress,
        chainId: new Fr(info.l1ChainId),
        version: new Fr(info.rollupVersion),
        amounts,
      })
      return { memberIndex, signature }
    }

    await alice.service.distributeSponsoredSplit(
      potA,
      amounts,
      [await signFor(alice, 0, await escrowOf(alice, potA))],
      await sponsorFor(alice),
    )
    await bob.service.distributeSponsoredSplit(
      potB,
      amounts,
      [await signFor(bob, 0, await escrowOf(bob, potB))],
      await sponsorFor(bob),
    )
    expect((await alice.service.getSplitLinkStatus(potA)).settled).toBe(true)
    expect((await bob.service.getSplitLinkStatus(potB)).settled).toBe(true)

    // Four claims across two accounts and two escrows.
    await alice.service.claimSponsoredSplitPayout(potA, await sponsorFor(alice))
    await bob.service.claimSponsoredSplitPayout(potA, await sponsorFor(bob))
    await bob.service.claimSponsoredSplitPayout(potB, await sponsorFor(bob))
    await alice.service.claimSponsoredSplitPayout(potB, await sponsorFor(alice))
    expect((await alice.service.getSplitLinkStatus(potA)).pendingPayouts).toHaveLength(0)
    expect((await bob.service.getSplitLinkStatus(potB)).pendingPayouts).toHaveLength(0)
  }, 3_600_000)
})
