/** SCRATCH DIAGNOSTIC — delete before commit. Probes the empty-intent nullifier after each leg. */
import { beforeAll, describe, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { DomainSeparator } from "@aztec/constants"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { deriveStorageSlotInMap, siloNullifier } from "@aztec/stdlib/hash"
import {
  computeAppNullifierHidingKey,
  deriveMasterNullifierHidingSecretKey,
} from "@aztec/stdlib/keys"
import { padIntentHashes } from "../../../src/feePaymentMethod/index.js"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PaylinkService, type PaylinkSponsorContext } from "../../../src/services/PaylinkService.js"
import { TokenService } from "../../../src/services/TokenService.js"
import { ContractService } from "../../../src"
import { TIMEOUT, getChainTimestamp } from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { derivePotSigningPubkey, signPotProposal } from "../../../src/services/paylink/potSigning"
import {
  type ClaimFPCFixture,
  byAnyEntry,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../../utils/claimFpcFixture"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("split-diag")))
const FUND_AMOUNT = 250000n

describe("DIAG: which leg emits the empty-intent nullifier", () => {
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let node: AztecNode
  let token: AztecAddress
  let contractService: ContractService
  let user: ObsidionAccount
  let userSecret: Fr
  let authProvider: EcdsaK256AlphaAuthProvider
  let svc: PaylinkService
  let emptyIntentNullifier: Fr
  const potMaster = Fr.random()
  const bMaster = Fr.random()

  const probe = async (label: string) => {
    const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      emptyIntentNullifier,
    ])
    const fpcContract = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, sandbox.wallet)
    let uses = "?"
    try {
      const sim = await fpcContract.methods.get_subscription_uses!(user.getAddress()).simulate({
        from: user.getAddress(),
      })
      uses = String(sim.result)
    } catch (e) {
      uses = `err(${e instanceof Error ? e.message.slice(0, 40) : e})`
    }
    console.log(
      `DIAG after ${label}: emptyIntentNullifierMined=${leaf?.data !== undefined} subUses=${uses}`,
    )
  }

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
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    userSecret = Fr.random()
    user = await sandbox.wallet.createObsidionAccount(userSecret, authProvider)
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
    const ts = await TokenService.create(sandbox.wallet, user, token, sandbox.teeSigner)
    svc = new PaylinkService(sandbox.wallet, user, ts, contractService, undefined, sandbox.teeSigner)
    fpc = await setupClaimFPC(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([byAnyEntry()], { maxDailyTx: 24 }),
    )

    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const intentsHash = await poseidon2HashWithSeparator(padIntentHashes([]), 1235)
    const layout = (accountArtifact as unknown as { storageLayout: Record<string, { slot: Fr }> })
      .storageLayout
    const slot = await deriveStorageSlotInMap(layout["intents_hashes"]!.slot, intentsHash)
    const secret = await computeAppNullifierHidingKey(
      deriveMasterNullifierHidingSecretKey(userSecret),
      user.getAddress(),
    )
    const inner = await poseidon2HashWithSeparator(
      [slot, secret],
      DomainSeparator.INITIALIZATION_NULLIFIER,
    )
    emptyIntentNullifier = await siloNullifier(user.getAddress(), inner)
  }, TIMEOUT)

  it("walks the sponsored split legs, probing after each", async () => {
    const userAddr = user.getAddress()
    const members = [userAddr, sandbox.accounts[1]!.getAddress()]
    const signerPubkeys = [
      await derivePotSigningPubkey(potMaster),
      await derivePotSigningPubkey(bMaster),
    ]
    const masterSecret = Fr.random()
    const expiresAt = BigInt((await getChainTimestamp(node)) + 86400)
    const base: PaylinkSponsorContext = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      policy: fpc.policy,
    }
    await probe("beforeAll")

    const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
    const [pubKeyX, pubKeyY] = await authProvider.getPubkeys()
    const p1 = await svc.createSponsoredSplitLink(
      { members, signerPubkeys, threshold: 1, expiresAt, token, masterSecret },
      {
        ...base,
        subscribe: {
          claim: witness,
          setupPubkey: { x: Array.from(pubKeyX), y: Array.from(pubKeyY) },
        },
      },
    )
    await probe("create p1 (subscribe+setup)")

    const p2 = await svc.createSponsoredSplitLink(
      { members, signerPubkeys, threshold: 1, expiresAt, token, masterSecret },
      base,
    )
    await probe("create p2")

    await svc.fundSponsoredSplitLink(p1, FUND_AMOUNT, base)
    await probe("fund p1 #1")
    await svc.fundSponsoredSplitLink(p1, FUND_AMOUNT, base)
    await probe("fund p1 #2")

    const info = await node.getNodeInfo()
    const signFor = async (master: Fr, memberIndex: number, params: typeof p1, amounts: bigint[]) => {
      const potAddress = await svc.getContractAddress(
        DEFAULT_CONTRACTS.paylinkSplit,
        params.initHash,
        params.secret,
        params.taggingPublicKey,
      )
      const { signature } = await signPotProposal({
        masterSecret: master,
        potAddress,
        chainId: new Fr(info.l1ChainId),
        version: new Fr(info.rollupVersion),
        amounts,
      })
      return { memberIndex, signature }
    }

    const amounts = [100000n, 400000n]
    await svc.distributeSponsoredSplit(p1, amounts, [await signFor(potMaster, 0, p1, amounts)], base)
    await probe("distribute p1")

    await svc.claimSponsoredSplitPayout(p1, base)
    await probe("claimSponsored p1")

    await svc.fundSponsoredSplitLink(p2, FUND_AMOUNT, base)
    await probe("fund p2")

    const p2Amounts = [FUND_AMOUNT, 0n]
    await svc.distributeSponsoredSplit(
      p2,
      p2Amounts,
      [await signFor(bMaster, 1, p2, p2Amounts)],
      base,
    )
    await probe("distribute p2")
  }, 2_400_000)
})
