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
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService, type PaylinkSponsorContext } from "../../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import { ContractService } from "../../../src/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT, getChainTimestamp } from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import type { PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import {
  derivePotSigningPubkey,
  newPotProposal,
  signPotProposal,
} from "../../../src/services/paylink/pot/potSigning.js"
import {
  type ClaimFPCFixture,
  TEST_RAIL_REGISTERED,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  predictOxideAccount,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"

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
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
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
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const base = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }
    if (creator.subscribed) return base
    const { witness } = await makeNameClaimWitness(
      creator.account.getAddress(),
      creator.nameHash,
      creator.bootstrapPk,
    )
    creator.subscribed = true
    return { ...base, subscribe: { gate: nameClaimGate(witness) } }
  }

  const nullifierMined = async (nullifier: Fr): Promise<boolean> => {
    const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [nullifier])
    return leaf?.data !== undefined
  }

  /** silo(fpc, H([oxide_account, rail_id], DOM_SEP__CLAIM_SUBSCRIPTION)) — one subscription per L1 identity and rail. */
  const claimSubscriptionNullifier = async (bootstrapPk: Hex): Promise<Fr> => {
    const oxide = predictOxideAccount(privateKeyToAccount(bootstrapPk).address)
    const { railId } = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const inner = await poseidon2HashWithSeparator(
      [new Fr(BigInt(oxide)), new Fr(railId)],
      DOM_SEP__CLAIM_SUBSCRIPTION,
    )
    return siloNullifier(fpc.fpcAddress, inner)
  }

  const escrowOf = async (creator: Creator, params: PaylinkParams) =>
    creator.service.getContractAddress(params)

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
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
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 24 })]),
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

    // A mint is no transaction: each creator's first sponsored batch is their seed fund below,
    // which carries the subscribe.
    const alicePot = await alice.service.mintSplitLink({
      ...config,
      members,
      signerPubkeys,
      masterSecret: alice.linkMaster,
    })
    const bobPot = await bob.service.mintSplitLink({
      ...config,
      members: [...members].reverse(),
      signerPubkeys: [...signerPubkeys].reverse(),
      masterSecret: bob.linkMaster,
    })

    // Each creator seeds their own pot with the SAME amount.
    await alice.service.fundSponsoredSplitLink(alicePot, FUND_AMOUNT, await sponsorFor(alice))
    await bob.service.fundSponsoredSplitLink(bobPot, FUND_AMOUNT, await sponsorFor(bob))
    expect(await nullifierMined(await claimSubscriptionNullifier(alice.bootstrapPk))).toBe(true)
    expect(await nullifierMined(await claimSubscriptionNullifier(bob.bootstrapPk))).toBe(true)

    // What could have collided. (The account's `intents_hashes` slot is siloed by the acting
    // account and keyed by an authwit hash over the escrow address — sponsored.test.ts pins its
    // exact preimage.)
    // 1. The escrow address, which silos every nullifier the pot emits. A pot has no initializer,
    //    so its keys (from the creator's paylink master secret) and its config are all it has.
    const aliceEscrow = await escrowOf(alice, alicePot)
    const bobEscrow = await escrowOf(bob, bobPot)
    expect(aliceEscrow.toString()).not.toBe(bobEscrow.toString())

    // 2. The ClaimFPC subscription nullifier — the one emission in the batch whose preimage does
    //    NOT name the L2 account. It is keyed by the creator's own L1 OxideAccount, so two
    //    accounts sharing a master secret WOULD share it; two real users never do.
    expect((await claimSubscriptionNullifier(alice.bootstrapPk)).toString()).not.toBe(
      (await claimSubscriptionNullifier(bob.bootstrapPk)).toString(),
    )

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
    const potA = await alice.service.mintSplitLink({
      ...config,
      members: [aliceAddr, bobAddr],
      signerPubkeys: [alicePk, bobPk],
      masterSecret: alice.linkMaster,
    })
    const potB = await bob.service.mintSplitLink({
      ...config,
      members: [bobAddr, aliceAddr],
      signerPubkeys: [bobPk, alicePk],
      masterSecret: bob.linkMaster,
    })

    // Cross-member funding: each member puts the SAME amount into BOTH pots.
    await alice.service.fundSponsoredSplitLink(potA, FUND_AMOUNT, await sponsorFor(alice))
    await bob.service.fundSponsoredSplitLink(potA, FUND_AMOUNT, await sponsorFor(bob))
    await bob.service.fundSponsoredSplitLink(potB, FUND_AMOUNT, await sponsorFor(bob))
    await alice.service.fundSponsoredSplitLink(potB, FUND_AMOUNT, await sponsorFor(alice))
    expect((await alice.service.getSplitLinkStatus(potA)).potTotal).toBe(FUND_AMOUNT * 2n)
    expect((await bob.service.getSplitLinkStatus(potB)).potTotal).toBe(FUND_AMOUNT * 2n)

    const close = newPotProposal("close", 2, {
      shares: [FUND_AMOUNT, FUND_AMOUNT],
      slotsTotal: FUND_AMOUNT * 2n,
      validUntil: BigInt((await getChainTimestamp(node)) + 7 * 86400),
    })
    const info = await node.getNodeInfo()
    const signFor = async (creator: Creator, memberIndex: number, potAddress: AztecAddress) => {
      const { signature } = await signPotProposal({
        masterSecret: creator.potMaster,
        potAddress,
        chainId: new Fr(info.l1ChainId),
        version: new Fr(info.rollupVersion),
        proposal: close,
      })
      return { memberIndex, signature }
    }

    const aliceBefore = await alice.tokenService.getBalance(alice.account)
    const bobBefore = await bob.tokenService.getBalance(bob.account)
    const aliceRun = await alice.service.executeSponsoredPotProposal(
      potA,
      close,
      [await signFor(alice, 0, await escrowOf(alice, potA))],
      await sponsorFor(alice),
    )
    await aliceRun.followUps
    const bobRun = await bob.service.executeSponsoredPotProposal(
      potB,
      close,
      [await signFor(bob, 0, await escrowOf(bob, potB))],
      await sponsorFor(bob),
    )
    await bobRun.followUps
    expect((await alice.service.getSplitLinkStatus(potA)).ended).toBe("closed")
    expect((await bob.service.getSplitLinkStatus(potB)).ended).toBe("closed")

    // Both shares are pushed in each close: each member is paid by both escrows.
    expect((await alice.tokenService.getBalance(alice.account)) - aliceBefore).toBe(
      FUND_AMOUNT * 2n,
    )
    expect((await bob.tokenService.getBalance(bob.account)) - bobBefore).toBe(FUND_AMOUNT * 2n)
    expect((await alice.service.getSplitLinkStatus(potA)).pendingPayouts).toHaveLength(0)
    expect((await bob.service.getSplitLinkStatus(potB)).pendingPayouts).toHaveLength(0)
  }, 3_600_000)
})
