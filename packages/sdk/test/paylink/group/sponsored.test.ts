/**
 * PaylinkGroup on the ClaimFPC-sponsored rail — the shape the web wallet runs. One flow, the
 * regressions the split stack paid for baked in:
 *   - back-to-back sponsored group creates by ONE creator (an empty intent set would duplicate the
 *     account's once-per-set initialization nullifier, so every leg carries the escrow-call intent)
 *   - two sponsored contributions of the SAME amount by the same member (a fixed pull nonce would
 *     duplicate the consumed-authwit nullifier)
 *   - a member who contributed nothing is paid on a separate PXE, and the executor spends token
 *     notes another member contributed — both only work via the per-member escrow tag secrets
 *   - a payout executed by one member on ANOTHER member's off-chain signature (the gossip shape)
 *   - an UNDER-draining close: contributions then revert, but the residual still pays out
 *   - a zero-leg close on an unfunded group — the only way to wind down an empty one
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService, type PaylinkSponsorContext } from "../../../src/services/PaylinkService.js"
import { TokenService } from "../../../src/services/TokenService.js"
import { ContractService } from "../../../src"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { RECEIVER_ACCOUNT_INDEX, TIMEOUT, setupAdditionalPXE } from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { derivePotSigningPubkey, signGroupProposal } from "../../../src/services/paylink/potSigning"
import type { GroupPayout, GroupSignature } from "@obsidion/core/types"
import {
  byAnyEntry,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
  type ClaimFPCFixture,
} from "../../utils/claimFpcFixture"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("group-sponsored")))

/** A salt in the range front-core mints: 0x-prefixed, 64 nibbles, below 2^253. */
const randomSalt = () =>
  `0x${(Fr.random().toBigInt() % (1n << 253n)).toString(16).padStart(64, "0")}`

describe("PaylinkGroup: ClaimFPC-sponsored rail", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let node: AztecNode
  let token: AztecAddress
  let contractService: ContractService
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let userService: PaylinkService
  let userTokenService: TokenService
  let bAccount: BaseAccount
  let bWallet: ObsidionWalletTest
  let bTokenService: TokenService
  let bService: PaylinkService
  let chain: { chainId: Fr; version: Fr }

  const FUND_AMOUNT = 250000n
  const userMaster = Fr.random()
  const bMaster = Fr.random()

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox
    node = sandbox.node
    token = sandbox.tokenContract.address
    contractService = sandbox.contractService

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_group/paylink_group-PaylinkGroup.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkGroup, freshArtifact)

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const funding = await sandbox.tokenService.sendToken(
      user.getAddress(),
      (FUND_AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funding.txPromise

    userTokenService = await TokenService.create(wallet, user, token, sandbox.teeSigner)
    userService = new PaylinkService(
      wallet,
      user,
      userTokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )

    const config = await makeTestClaimFpcConfig([byAnyEntry()], { maxDailyTx: 16 })
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )

    // Member B on its own PXE — a link holder who never contributes.
    const bSetup = await setupAdditionalPXE(node)
    bAccount = bSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    bWallet = bSetup.wallet
    const tokenArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    const tokenInstance = (await node.getContract(token))!
    await bWallet.pxe.registerContractClass(tokenArtifact)
    await bWallet.pxe.registerContract(tokenInstance)
    await bWallet.setAccounts([bAccount])
    bTokenService = await TokenService.create(bWallet, bAccount, token, sandbox.teeSigner)
    bService = new PaylinkService(
      bWallet,
      bAccount,
      bTokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )

    const info = await node.getNodeInfo()
    chain = { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
  }, TIMEOUT)

  it("two groups, repeated same-amount contributions, cross-PXE payout, close", async () => {
    const userAddr = user.getAddress()
    const members = [userAddr, bAccount.getAddress()]
    const signerPubkeys = [
      await derivePotSigningPubkey(userMaster),
      await derivePotSigningPubkey(bMaster),
    ]
    const masterSecret = Fr.random()
    const sponsor: PaylinkSponsorContext = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      policy: fpc.policy,
    }

    const signFor = async (
      master: Fr,
      memberIndex: number,
      params: { initHash: Fr; secret: Fr; taggingPublicKey: (typeof signerPubkeys)[number] },
      payout: GroupPayout,
    ): Promise<GroupSignature> => {
      const groupAddress = await userService.getContractAddress(
        DEFAULT_CONTRACTS.paylinkGroup,
        params.initHash,
        params.secret,
        params.taggingPublicKey,
      )
      const { signature } = await signGroupProposal({
        masterSecret: master,
        groupAddress,
        ...chain,
        payout,
      })
      return { memberIndex, signature }
    }

    // Group #1: the creator's first-ever sponsored batch — subscribe + account setup fold in.
    const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
    const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
    const g1 = await userService.createSponsoredGroup(
      { members, signerPubkeys, threshold: 1, token, masterSecret },
      {
        ...sponsor,
        subscribe: {
          claim: witness,
          setupPubkey: { x: Array.from(pubKeyX), y: Array.from(pubKeyY) },
        },
      },
    )
    expect(g1.members).toHaveLength(2)

    // Group #2, same creator, same master secret, straight after — must land on a fresh slot and
    // mine without touching group #1's nullifiers.
    const g2 = await userService.createSponsoredGroup(
      { members, signerPubkeys, threshold: 1, token, masterSecret },
      sponsor,
    )
    expect(g2.secret.toBigInt()).not.toBe(g1.secret.toBigInt())

    // Two sponsored contributions of the SAME amount by the same member.
    await userService.contributeSponsoredGroup(g1, FUND_AMOUNT, sponsor)
    await userService.contributeSponsoredGroup(g1, FUND_AMOUNT, sponsor)
    const funded = await userService.getGroupStatus(g1)
    expect(funded.balance).toBe(FUND_AMOUNT * 2n)
    expect(funded.contributions).toHaveLength(2)
    expect(funded.closed).toBe(false)

    // B opens the link on its own PXE: that is what registers the roster's escrow tag secrets, and
    // it already sees contributions it never made.
    const openedByB = await bService.getGroupStatus(g1)
    expect(openedByB.balance).toBe(FUND_AMOUNT * 2n)
    expect(openedByB.contributions).toHaveLength(2)

    // Most of the balance goes to B, who put in nothing. The creator signs off-chain and executes.
    const payout: GroupPayout = { recipients: [1], amounts: [400000n], salt: randomSalt() }
    const bBefore = await bTokenService.getBalance(bAccount)
    await userService.executeSponsoredGroupPayout(
      g1,
      payout,
      [await signFor(userMaster, 0, g1, payout)],
      sponsor,
    )

    // B reads the same ledger and finds the money, having submitted none of these txs.
    const seenByB = await bService.getGroupStatus(g1)
    expect(seenByB.balance).toBe(100000n)
    expect(seenByB.payouts).toEqual([
      { memberIndex: 1, amount: 400000n, proposalHash: seenByB.payouts[0]!.proposalHash },
    ])
    expect((await bTokenService.getBalance(bAccount)) - bBefore).toBe(400000n)

    // Close on B's off-chain signature alone, executed by the CREATOR — the executor need not be a
    // signer, and B's PXE spends nothing here. It deliberately UNDER-drains, leaving 40000 behind.
    const closing: GroupPayout = {
      recipients: [0],
      amounts: [60000n],
      salt: randomSalt(),
      close: true,
    }
    await userService.closeSponsoredGroup(
      g1,
      closing,
      [await signFor(bMaster, 1, g1, closing)],
      sponsor,
    )
    const closed = await userService.getGroupStatus(g1)
    expect(closed.closed).toBe(true)
    expect(closed.balance).toBe(40000n)
    expect(closed.payouts).toHaveLength(2)

    // A closed group takes no further money, sponsored or not.
    await expect(userService.contributeSponsoredGroup(g1, FUND_AMOUNT, sponsor)).rejects.toThrow()

    // But it still pays out: the residual a close left behind is never stranded.
    const residual: GroupPayout = { recipients: [1], amounts: [40000n], salt: randomSalt() }
    const bBeforeResidual = await bTokenService.getBalance(bAccount)
    await userService.executeSponsoredGroupPayout(
      g1,
      residual,
      [await signFor(userMaster, 0, g1, residual)],
      sponsor,
    )
    expect((await bTokenService.getBalance(bAccount)) - bBeforeResidual).toBe(40000n)
    const drained = await userService.getGroupStatus(g1)
    expect(drained.closed).toBe(true)
    expect(drained.balance).toBe(0n)
    expect(drained.payouts).toHaveLength(3)

    // Group #2 was never funded, so it can only be wound down by a zero-leg close.
    const emptyClose: GroupPayout = {
      recipients: [],
      amounts: [],
      salt: randomSalt(),
      close: true,
    }
    expect((await userService.getGroupStatus(g2)).closed).toBe(false)
    await userService.closeSponsoredGroup(
      g2,
      emptyClose,
      [await signFor(userMaster, 0, g2, emptyClose)],
      sponsor,
    )
    const g2Closed = await userService.getGroupStatus(g2)
    expect(g2Closed.closed).toBe(true)
    expect(g2Closed.payouts).toHaveLength(0)
    await expect(userService.contributeSponsoredGroup(g2, FUND_AMOUNT, sponsor)).rejects.toThrow()
  }, 3_000_000)
})
