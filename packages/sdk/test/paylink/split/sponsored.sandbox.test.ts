/**
 * PaylinkSplit on the ClaimFPC-sponsored rail — the shape the web wallet runs. One flow, four
 * regressions baked in:
 *   - back-to-back sponsored pot creates by ONE creator (the second used to duplicate the
 *     account's empty-intent-set initialization nullifier)
 *   - two sponsored contributions of the SAME amount by the same member (a fixed pull nonce
 *     used to duplicate the consumed-authwit nullifier)
 *   - a member who contributed nothing is paid on a separate PXE (their PXE only discovers
 *     other members' sponsored contributions via the per-member escrow tag secrets)
 *   - PAY, then CLOSE with its shares pushed inside the close tx
 *   - a refund executed by one member on ANOTHER member's off-chain signature (the gossip shape)
 *   - the same sponsored push twice by one account (each push carries its own nonce)
 *   - a 10-member close: the executor's sponsored follow-up batches push what the close left, in
 *     the batch count the DA model plans
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */
import { beforeAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { DomainSeparator } from "@aztec-labs/constants"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { deriveStorageSlotInMap, siloNullifier } from "@aztec-labs/stdlib/hash"
import {
  computeAppNullifierHidingKey,
  deriveMasterNullifierHidingSecretKey,
} from "@aztec-labs/stdlib/keys"
import {
  buildClaimSponsorPayload,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import { claimFpcSponsoredFee } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import { classWitnessFor } from "../../utils/claimFpc/claimFpcFixture.js"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService, type PaylinkSponsorContext } from "../../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import { ContractService } from "../../../src/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import {
  RECEIVER_ACCOUNT_INDEX,
  TIMEOUT,
  getChainTimestamp,
  setupAdditionalPXE,
} from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import {
  estimatePotBatch,
  estimatePotPush,
  maxInlinePotPushes,
  maxPotPushes,
} from "../../../src/services/paylink/pot/potBatch.js"
import { withClaimFpcGasCapture } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import { CLAIM_FPC_MAX_BATCH_DA_GAS } from "@obsidion/core/constants"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import {
  derivePotSigningPubkey,
  newPotProposal,
  signPotProposal,
  type PotAction,
  type PotProposal,
} from "../../../src/services/paylink/pot/potSigning.js"
import {
  type ClaimFPCFixture,
  TEST_RAIL_REGISTERED,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("split-sponsored")))

describe("PaylinkSplit: ClaimFPC-sponsored rail", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let node: AztecNode
  let token: AztecAddress
  let contractService: ContractService
  let user: ObsidionAccount
  let userSecret: Fr
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let userService: PaylinkService
  let userTokenService: TokenService
  let bAccount: BaseAccount
  let bWallet: ObsidionWalletTest
  let bTokenService: TokenService
  let bService: PaylinkService

  const FUND_AMOUNT = 250000n
  const userMaster = Fr.random()
  const bMaster = Fr.random()

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox
    node = sandbox.node
    token = sandbox.tokenContract.address
    contractService = sandbox.contractService

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_split/paylink_split-PaylinkSplit.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkSplit, freshArtifact)

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    userSecret = Fr.random()
    user = await wallet.createObsidionAccount(userSecret, userAuthProvider)

    // Fund the creator's private balance from the holder account.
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

    const config = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 })])
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )

    // Member B on its own PXE — a link holder who never contributed.
    const bSetup = await setupAdditionalPXE(node)
    bAccount = bSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    bWallet = bSetup.wallet
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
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
  }, TIMEOUT)

  it("three pots, repeated same-amount funds, direct and claimed payouts across PXEs", async () => {
    const userAddr = user.getAddress()
    const members = [userAddr, bAccount.getAddress()]
    const signerPubkeys = [
      await derivePotSigningPubkey(userMaster),
      await derivePotSigningPubkey(bMaster),
    ]
    const masterSecret = Fr.random()
    const expiresAt = BigInt((await getChainTimestamp(node)) + 86400)
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const sponsor: PaylinkSponsorContext = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }
    const info = await node.getNodeInfo()
    const chain = { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
    const signFor = async (
      master: Fr,
      memberIndex: number,
      params: typeof p1,
      proposal: PotProposal,
    ) => {
      const potAddress = await userService.getContractAddress(params)
      const { signature } = await signPotProposal({
        masterSecret: master,
        potAddress,
        ...chain,
        proposal,
      })
      return { memberIndex, signature }
    }
    // The chain clock runs ahead of the wall clock here, so deadlines follow the chain.
    const proposalFor = async (
      action: PotAction,
      params: typeof p1,
      partial: Partial<Omit<PotProposal, "action">>,
    ) => {
      // Close, refund and sweep run only against the slot sum and action count their signers saw.
      const binds = action === "close" || action === "refund" || action === "sweep"
      const status = binds ? await userService.getSplitLinkStatus(params) : undefined
      return newPotProposal(action, params.members!.length, {
        validUntil: BigInt((await getChainTimestamp(node)) + 7 * 86400),
        slotsTotal: status?.potTotal ?? 0n,
        approvedActions: status?.approvedActions ?? 0,
        ...partial,
      })
    }

    // Pot #1. The mint is no transaction; the creator's first sponsored batch is the first fund
    // below, where the subscribe folds in.
    const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
    const p1 = await userService.mintSplitLink({
      members,
      signerPubkeys,
      threshold: 1,
      expiresAt,
      token,
      masterSecret,
    })
    expect(p1.members).toHaveLength(2)
    expect(p1.signerPubkeys).toHaveLength(2)

    // Pot #2, same creator, same master secret, straight after — must land on a fresh slot
    // and mine without touching pot #1's nullifiers.
    const p2 = await userService.mintSplitLink({
      members,
      signerPubkeys,
      threshold: 1,
      expiresAt,
      token,
      masterSecret,
    })
    expect(p2.secret.toBigInt()).not.toBe(p1.secret.toBigInt())

    // Two sponsored contributions of the SAME amount by the same member; the first subscribes.
    await userService.fundSponsoredSplitLink(p1, FUND_AMOUNT, {
      ...sponsor,
      subscribe: { gate: nameClaimGate(witness) },
    })
    await userService.fundSponsoredSplitLink(p1, FUND_AMOUNT, sponsor)
    const funded = await userService.getSplitLinkStatus(p1)
    expect(funded.potTotal).toBe(FUND_AMOUNT * 2n)
    expect(funded.contributions).toHaveLength(2)

    // B, who put in nothing, is paid from the pot. The creator signs off-chain and executes.
    // B's PXE never saw the funding txs first-hand; opening the pot is how it finds the payment.
    await bService.getSplitLinkStatus(p1)
    const bBefore = await bTokenService.getBalance(bAccount)
    const pay = await proposalFor("pay", p1, {
      legs: [{ to: bAccount.getAddress(), amount: 150000n }],
      debits: [150000n, 0n],
    })
    await userService.executeSponsoredPotProposal(
      p1,
      pay,
      [await signFor(userMaster, 0, p1, pay)],
      sponsor,
    )
    expect((await bTokenService.getBalance(bAccount)) - bBefore).toBe(150000n)

    // Close: B takes the rest. Two shares fit the close tx, so nothing is left to push.
    const userBefore = await userTokenService.getBalance(user)
    const close = await proposalFor("close", p1, { shares: [100000n, FUND_AMOUNT * 2n - 250000n] })
    const closed = await userService.executeSponsoredPotProposal(
      p1,
      close,
      [await signFor(userMaster, 0, p1, close)],
      sponsor,
    )
    expect(await closed.followUps).toEqual({ txHashes: [] })
    const settled = await userService.getSplitLinkStatus(p1)
    expect(settled.ended).toBe("closed")
    expect(settled.pendingPayouts).toHaveLength(0)
    expect((await userTokenService.getBalance(user)) - userBefore).toBe(100000n)

    // A sponsored push carries no account call, so it needs no signature and the same account can
    // send it twice.
    const signs = vi.spyOn(EcdsaK256AlphaAuthProvider.prototype, "createAuthWit")
    await userService.pushSponsoredSplitSlots(p1, [0], sponsor)
    await userService.pushSponsoredSplitSlots(p1, [0], sponsor)
    expect(signs).not.toHaveBeenCalled()

    // Pot #2: B signs off-chain (as if gossiped over XMTP) and the CREATOR executes on B's
    // signature alone — the executor need not be a signer.
    await userService.fundSponsoredSplitLink(p2, FUND_AMOUNT, sponsor)
    const refund = await proposalFor("refund", p2, {})
    await userService.executeSponsoredPotProposal(
      p2,
      refund,
      [await signFor(bMaster, 1, p2, refund)],
      sponsor,
    )
    expect((await userService.getSplitLinkStatus(p2)).ended).toBe("refunded")

    // Pot #3: ten shares do not fit one sponsored close, so the executor's follow-up batches push
    // the rest, sponsored too.
    const others = Array.from({ length: 8 }, () => AztecAddress.random())
    const wideMembers = [...members, ...(await Promise.all(others))]
    const p3 = await userService.mintSplitLink({
      members: wideMembers,
      signerPubkeys: [
        ...signerPubkeys,
        ...(await Promise.all(others.map(() => derivePotSigningPubkey(Fr.random())))),
      ],
      threshold: 1,
      expiresAt,
      token,
      masterSecret,
    })
    await userService.fundSponsoredSplitLink(p3, 550000n, sponsor)
    const wide = await proposalFor("close", p3, {
      shares: wideMembers.map((_, i) => BigInt(10000 * (i + 1))),
    })
    const userBeforeWide = await userTokenService.getBalance(user)
    // Each send's measured DA gas, to pin the batch model: the close, then the pushes.
    const measured: number[] = []
    const target = sandbox.wallet as unknown as {
      sendTx: (payload: ExecutionPayload, opts: object) => Promise<unknown>
    }
    const send = target.sendTx
    target.sendTx = (payload, opts) =>
      send.call(
        sandbox.wallet,
        payload,
        withClaimFpcGasCapture(payload, opts, (gas) => measured.push(gas.daGas)),
      )
    // One tap signs once: the close. Its follow-up pushes go out with no signature.
    const wideSig = await signFor(userMaster, 0, p3, wide)
    signs.mockClear()
    const wideRun = await userService.executeSponsoredPotProposal(p3, wide, [wideSig], sponsor)
    const followUps = await wideRun.followUps.finally(() => (target.sendTx = send))
    expect(signs).toHaveBeenCalledTimes(1)
    signs.mockRestore()
    expect(followUps.error).toBeUndefined()
    const inline = maxInlinePotPushes(wide, { memberCount: 10, sponsored: true, newRecipients: 0 })
    const batch = maxPotPushes({ memberCount: 10, sponsored: true })
    expect(followUps.txHashes).toHaveLength(Math.ceil((10 - inline) / batch))
    const modeled = [
      estimatePotBatch(wide, { memberCount: 10, sponsored: true, pushes: inline }).daGas,
      ...followUps.txHashes.map(
        (_, i) =>
          estimatePotPush(
            Array.from({ length: Math.min(batch, 10 - inline - i * batch) }, (_, j) => j),
            { memberCount: 10, sponsored: true },
          ).daGas,
      ),
    ]
    console.log(`[pot-da] measured ${measured.join(", ")}; modeled ${modeled.join(", ")}`)
    expect(measured).toHaveLength(modeled.length)
    // The model must cover what the chain charged, and every batch fit the sponsored cap.
    measured.forEach((da, i) => {
      expect(da).toBeLessThanOrEqual(modeled[i]!)
      expect(da).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
    })
    expect((await userService.getSplitLinkStatus(p3)).pendingPayouts).toHaveLength(0)
    expect((await userTokenService.getBalance(user)) - userBeforeWide).toBe(wide.shares[0]!)
    expect(await bService.pushSplitCredits(p3)).toEqual([])
  })

  it("an empty-intent sponsored batch is once-per-account (the invariant every split leg must respect)", async () => {
    // `authorize_intents` initializes an immutable note in `intents_hashes[H(intent set)]`.
    // The empty set hashes the same every time, so its slot's initialization nullifier can be
    // emitted exactly once per account — the old empty-intent `setup` leg tripped this on the
    // second pot. Pin the invariant and the exact nullifier.
    const { wallet } = sandbox
    const userAddr = user.getAddress()
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(userAddr, accountArtifact, wallet)
    const accountWitness = await classWitnessFor(await user.getContractInstance())

    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const sendBareBatch = async () => {
      const authCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
      ).calls[0]!
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: userAddr,
        innerCalls: [authCall],
        classWitnesses: [accountWitness],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlyAuthWitHash(userAddr, await wallet.getChainInfo(), []),
        ),
      })
      return wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: userAddr,
        additionalScopes: [userAddr],
        fee: claimFpcSponsoredFee(rail.policy, [authCall]),
      })
    }

    const first = (await sendBareBatch()) as { receipt?: { txHash?: TxHash } }
    const firstTxHash = first.receipt?.txHash
    expect(firstTxHash).toBeDefined()

    // The exact nullifier: silo(account, H_init([map_slot(intents_hashes, H_intents([0;4])),
    // nhk_app(account)])).
    const intentsHash = await poseidon2HashWithSeparator(padIntentHashes([]), 1235)
    const layout = (
      accountArtifact as unknown as {
        storageLayout: Record<string, { slot: Fr }>
      }
    ).storageLayout
    const slot = await deriveStorageSlotInMap(layout["intents_hashes"]!.slot, intentsHash)
    const secret = await computeAppNullifierHidingKey(
      deriveMasterNullifierHidingSecretKey(userSecret),
      userAddr,
    )
    const inner = await poseidon2HashWithSeparator(
      [slot, secret],
      DomainSeparator.PRIVATE_INITIALIZATION_NULLIFIER,
    )
    const expected = await siloNullifier(userAddr, inner)
    const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [expected])
    expect(leaf?.data).toBeDefined()

    let failure: unknown
    try {
      await sendBareBatch()
    } catch (e) {
      failure = e
    }
    expect(failure, "second empty-intent batch must be rejected").toBeTruthy()
    console.log("second empty-intent batch rejected with:", String(failure))
  }, 600_000)
})
