/**
 * Transfer-flow benchmark (live sandbox): per-circuit gate counts, metered DA/L2 gas, and the
 * mined transactionFee for the web wallet's simple L2 send — the ClaimFPC-sponsored,
 * TEE-attested asserted-token transfer (`TokenService.sendTokenSponsored`'s batch shapes) — in
 * both the steady-state `sponsor` shape and the folded first-send `subscribe_with_name_claim`
 * shape, plus a plain TestToken transfer as the no-TEE comparator that isolates the
 * asserted-note + `publish_da` cost.
 *
 * The TEE shapes are staged (single sim + finalize): profiling the payload
 * `buildSponsoredTeeOperation` returns would miss `publish_da` and every TEE capsule. The bench
 * drives the two phases itself — `simulateTx` → `finalize` → `profileTx` on the finalized
 * payload — so the profiled circuits are exactly what a production send proves.
 *
 * Results: benchmark/transfer-flow/{transfer-flow.json,transfer-flow.md,run-meta.json}
 * (named to dodge the `*benchmark*.json` gitignore so results are committable).
 */
import { execSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import { TxHash, type Capsule } from "@aztec/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { TestTokenContract } from "@obsidion/contracts"
import { claimFpcOverheadGas } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  type ClaimFpcMeasuredTx,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationResult,
} from "../../src/services/sponsoredTeeOperation.js"
import type { Operation, SpendMetadataResolver } from "../../src/oxide/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"
import { inspectTransaction } from "../utils/txInspector.js"
import { type BenchmarkEntry, writeBenchmarkReport } from "../utils/benchmarkReporter.js"
import { emptyTransferMeta } from "@obsidion/core/constants"

const REPORT_NAME = "transfer-flow"
const MAX_FEE = 10n ** 21n
const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-transfer-bench")))
const AMOUNT = 10n ** 18n

describe("Transfer flow benchmark (ClaimFPC × TEE)", () => {
  const entries: BenchmarkEntry[] = []
  let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>
  let fpc: ClaimFPCFixture
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let userSpendResolver: SpendMetadataResolver
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let testToken: TestTokenContract
  let recipient: AztecAddress

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
    userSpendResolver = await user.makeSpendMetadataResolver()
    recipient = sandbox.accounts[1]!.getAddress()

    // Received-transfer funding (foreign-tagged notes): the state a typical account is in
    // before its first send.
    const funding = await sandbox.tokenService.sendToken(
      user.getAddress(),
      (AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funding.txPromise

    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    const admin = sandbox.accounts[0]!
    testToken = (
      await deployTestToken(
        wallet,
        admin.getAddress(),
        admin.getAddress(),
        user.getAddress(),
        AMOUNT * 10n,
      )
    ).contract as TestTokenContract

    const artifactSelector = async (artifact: ContractArtifact, name: string) => {
      const abi = artifact.functions.find((f) => f.name === name)
      if (!abi) throw new Error(`artifact has no ${name}`)
      return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
    }

    const config = await makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_ADDRESS,
          target: sandbox.tokenContract.address.toField(),
          selector: await artifactSelector(sandbox.tokenContract.artifact, "transfer"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_ADDRESS,
          target: sandbox.tokenContract.address.toField(),
          selector: await artifactSelector(sandbox.tokenContract.artifact, "publish_da"),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_ADDRESS,
          target: testToken.address.toField(),
          selector: await artifactSelector(testToken.artifact, "transfer"),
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
      { maxDailyTx: 10 },
    )
    fpc = await setupClaimFPC(wallet, admin, sandbox.sponsoredFeePaymentMethod, config)
  }, TIMEOUT)

  afterAll(async () => {
    if (entries.length === 0) return
    writeBenchmarkReport(entries, REPORT_NAME)
    const [nodeInfo, minFees] = await Promise.all([
      sandbox.wallet.node.getNodeInfo(),
      sandbox.wallet.node.getCurrentMinFees(),
    ])
    const meta = {
      generatedAt: new Date().toISOString(),
      commit: execSync("git rev-parse HEAD").toString().trim(),
      nodeVersion: nodeInfo.nodeVersion,
      rollupVersion: nodeInfo.rollupVersion,
      minFeePerDaGas: String(minFees.feePerDaGas),
      minFeePerL2Gas: String(minFees.feePerL2Gas),
      pinnedOverheadGas: claimFpcOverheadGas(),
    }
    const metaPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../benchmark",
      REPORT_NAME,
      "run-meta.json",
    )
    writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n")
    console.log(`Run metadata written to: ${metaPath}`)
  })

  const buildTokenOpCall = (op: Operation, capsules: Capsule[]) => {
    if (op.kind !== "transfer") throw new Error(`unexpected operation kind "${op.kind}"`)
    return sandbox.tokenContract.methods.transfer!(
      op.from,
      op.to,
      op.amount,
      emptyTransferMeta(),
      op.authwitNonce ?? 0,
    ).with({ capsules })
  }

  /** The exact op `TokenService.sendTokenSponsored` builds; `firstSend` folds setup + subscribe. */
  async function buildSponsoredTransfer(firstSend: boolean): Promise<SponsoredTeeOperationResult> {
    const transferOp: Operation = {
      kind: "transfer",
      from: user.getAddress(),
      to: recipient,
      amount: AMOUNT,
      authwitNonce: Fr.random(),
    }
    const intentHash = await computeAuthWitMessageHash(
      { caller: fpc.fpcAddress, action: buildTokenOpCall(transferOp, []) },
      { chainId: user.getChainId(), version: user.getVersion() },
    )
    const combinedAuthWitness = await userAuthProvider.createAuthWit(
      await computeIntentsOnlySignatureHash([intentHash]),
    )
    let accountInteraction
    let claim
    if (firstSend) {
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
      accountInteraction = accountContract.methods.entrypoint_setup_intents_only(
        padIntentHashes([intentHash]),
        Array.from(pubKeyX),
        Array.from(pubKeyY),
      )
      claim = (await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)).witness
    } else {
      accountInteraction = accountContract.methods.authorize_intents(padIntentHashes([intentHash]))
    }
    const accountCall = (await accountInteraction.request()).calls[0]!

    return buildSponsoredTeeOperation(
      { wallet: sandbox.wallet, node: sandbox.node },
      {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        tokenContract: sandbox.tokenContract as unknown as Contract,
        signer: sandbox.teeSigner,
        operations: [transferOp],
        buildOperationCall: buildTokenOpCall,
        resolveSpendMetadata: userSpendResolver,
        resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: [undefined],
        accountCall: { call: accountCall, classWitness: accountWitness },
        intentHashes: [intentHash],
        combinedAuthWitness,
        claim,
      },
    )
  }

  async function benchTeeCase(functionName: string, teeOp: SponsoredTeeOperationResult) {
    const opts = {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [fpc.fpcAddress, user.getAddress(), ...teeOp.sendOpts.additionalScopes],
    }
    // Staged execution: profile the FINALIZED payload (publish_da + TEE capsules), not the
    // preparatory sim shape.
    const simResult = await sandbox.wallet.simulateTx(teeOp.payload, {
      ...opts,
      skipTxValidation: true,
      skipFeeEnforcement: true,
      fee: teeOp.sendOpts.fee,
    })
    const finalized = await teeOp.sendOpts.finalize(simResult)
    const profile = await sandbox.wallet.profileTx(finalized.payload, {
      ...opts,
      profileMode: "gates",
      skipProofGeneration: true,
    })
    const profileSteps = profile.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    expect(profileSteps.length).toBeGreaterThan(0)

    let measured: ClaimFpcMeasuredTx | undefined
    const sent = await sandbox.wallet.sendTx(
      teeOp.payload,
      withClaimFpcGasCapture(
        teeOp.payload,
        { ...opts, finalize: teeOp.sendOpts.finalize, fee: teeOp.sendOpts.fee },
        (gas) => (measured = gas),
      ),
    )
    expect(measured).toBeDefined()

    const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
    entries.push({
      flowName: "transfer",
      functionName,
      profileSteps,
      totalGates: profileSteps.reduce((sum, step) => sum + step.gateCount, 0),
      txInspection: await inspectTransaction(txHash, sandbox.wallet.node, measured),
    })
  }

  it(
    "first send: subscribe_with_name_claim[account_setup,transfer,publish_da]",
    async () => {
      await benchTeeCase(
        "subscribe_with_name_claim[account_setup,oxide_token.transfer,oxide_token.publish_da]",
        await buildSponsoredTransfer(true),
      )
    },
    TIMEOUT,
  )

  it(
    "steady state: sponsor[authorize_intents,transfer,publish_da]",
    async () => {
      await benchTeeCase(
        "sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]",
        await buildSponsoredTransfer(false),
      )
    },
    TIMEOUT,
  )

  it(
    "no-TEE comparator: sponsor[authorize_intents,test_token.transfer]",
    async () => {
      const interaction = testToken.methods.transfer!(
        user.getAddress(),
        recipient,
        AMOUNT,
        emptyTransferMeta(),
        1,
      )
      const call = (await interaction.request()).calls[0]!
      const intentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: interaction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const combinedAuthWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )
      const authCall = (
        await accountContract.methods.authorize_intents(padIntentHashes([intentHash])).request()
      ).calls[0]!
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        policy: fpc.policy,
        user: user.getAddress(),
        innerCalls: [authCall, call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness,
      })
      const opts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress()],
      }
      const profile = await sandbox.wallet.profileTx(payload, {
        ...opts,
        profileMode: "gates",
        skipProofGeneration: true,
      })
      const profileSteps = profile.executionSteps.map((step) => ({
        method: step.functionName,
        gateCount: step.gateCount ?? 0,
      }))
      expect(profileSteps.length).toBeGreaterThan(0)

      let measured: ClaimFpcMeasuredTx | undefined
      const sent = await sandbox.wallet.sendTx(
        payload,
        withClaimFpcGasCapture(
          payload,
          { ...opts, fee: sponsoredFeeFor("sponsor[authorize_intents,test_token.transfer]") },
          (gas) => (measured = gas),
        ),
      )
      expect(measured).toBeDefined()

      const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
      entries.push({
        flowName: "transfer",
        functionName: "sponsor[authorize_intents,test_token.transfer]",
        profileSteps,
        totalGates: profileSteps.reduce((sum, step) => sum + step.gateCount, 0),
        txInspection: await inspectTransaction(txHash, sandbox.wallet.node, measured),
      })
    },
    TIMEOUT,
  )
})
