/**
 * Cross-pin claim matrix — does a beta.25-compiled PaylinkEmail accept a beta.22 zkJWT proof?
 *
 * One stack throughout (paylink_email at beta.25, sandbox 5.2.0). Each cell varies only the
 * vkey hash bound at deposit and the fixture the claimant supplies:
 *
 *   A   bind vk25, supply vk25/proof25            must pass  — harness sanity
 *   A-  bind vk25, supply vk25/corrupted proof25  must fail  — pin-local negative control
 *   B   bind vk22, supply vk25/proof25            must fail  — Mode 1, the vkey-hash gate
 *   C   bind vk22, supply vk22/proof22            UNKNOWN    — Mode 2, the experiment
 *   D   bind vk22, supply vk22/corrupted proof22  must fail  — Mode 2 negative control
 *   F   bind vk22, supply vk22/proof25-over-ACIR22           — the bundling path (needs S1 equal)
 *
 * Attribution comes from controlled inputs, not error text: A and B share one fixture and differ
 * only in the bound hash, C and D differ by one proof field. Every proof was verified — and every
 * corrupted proof confirmed rejected — by its own pin's bb before reaching the sandbox.
 *
 * Fixtures are loaded straight from the toolchain records and their provenance asserted.
 * `ensureZkJwtFixtureForCaller` is deliberately NOT used: it regenerates at the repo pin on
 * caller mismatch or a stale iat, which would silently turn cell C into cell A.
 *
 * Fixture lives at test/fixtures/zkjwt/fixture.json. `ensureZkJwtFixtureForCaller`
 * checks that `public_inputs[0]` matches the recipient's account address and
 * regenerates it (build JWT → nargo compile/execute → bb.js UltraHonkBackend prove)
 * if not. First run or after a sandbox reset pays the ~30-60s prove cost once;
 * subsequent runs are cache hits.
 *
 * Prerequisites: aztec start (sandbox)
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { readFileSync } from "fs"
import { resolve } from "path"

import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import { mkdirSync, writeFileSync } from "fs"
import {
  loadPinFixture,
  loadCorruptionControls,
  loadS1,
  loadCellFFixture,
  TOOLCHAIN_RECORDS,
  type PinFixture,
} from "../../utils/toolchainRecords"

interface CellResult {
  cell: string
  bound_pin: string
  outcome: string
  boundary?: string
  error?: string
  deposit_tx?: string
  balance_moved?: boolean
}
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { OidcKeyRegistryService } from "../../../src/services/OidcKeyRegistryService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { OidcKeyRegistryServer } from "../../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

describe("PaylinkEmailZk: deposit → claim_zk", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let oidcKeyRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let registryInstance: ContractInstanceWithAddress
  let registryArtifact: ContractArtifact
  let fixture: ZkJwtFixture
  let pin22: PinFixture
  let pin25: PinFixture
  const results: CellResult[] = []
  let oidcKeyRegistryService: OidcKeyRegistryService
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let teeSigner: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>["teeSigner"]

  beforeAll(async () => {
    // Depositor is `accounts[RECEIVER_ACCOUNT_INDEX]` (= 2) per this test's
    // naming. Fund that account by aligning the sandbox's relayer/holder
    // indices.
    const sandbox = await setupAssertedTokenSandbox({
      relayerAccountIndex: RECEIVER_ACCOUNT_INDEX,
      holderAccountIndex: RECEIVER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    teeSigner = sandbox.teeSigner
    node = sandbox.node
    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!

    // Both pins share one logical input, so their public_inputs (and therefore the registry
    // entries below) are identical; either fixture can drive setup.
    pin22 = loadPinFixture("5.1.0")
    pin25 = loadPinFixture("5.2.0")
    expect(pin22.fixture.public_inputs).toEqual(pin25.fixture.public_inputs)
    expect(pin22.provenance.pin).toBe("5.1.0")
    expect(pin25.provenance.pin).toBe("5.2.0")
    expect(pin22.provenance.vk_sha256).not.toBe(pin25.provenance.vk_sha256)
    fixture = pin25.fixture

    // The whole matrix is void if the fixtures were built for a different recipient.
    expect(fixture.public_inputs[0]).toBe(recipientAccount.getAddress().toString())
    console.log(
      `[zkJWT test] fixture caller=${fixture.public_inputs[0]} proof=${fixture.proof.length} public_inputs=${fixture.public_inputs.length}`,
    )

    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const registryServer = new OidcKeyRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const registryContract = await registryServer.deployOidcKeyRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
    oidcKeyRegistryAddress = registryContract.address
    registryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    registryInstance = (await node.getContract(
      oidcKeyRegistryAddress,
    )!) as ContractInstanceWithAddress
    await registryServer.addAudToContract(APPLE_AUD)

    await registerFixtureRegistryEntries({
      registryServer,
      contractService,
      wallet,
      oidcKeyRegistryAddress,
      registryArtifact,
      deployerAccount,
      fixture,
    })

    oidcKeyRegistryService = new OidcKeyRegistryService(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      oidcKeyRegistryAddress,
    )
    const jwkValid = await oidcKeyRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      deployerAccount,
      fixture.public_inputs[6]!,
    )
    const audValid = await oidcKeyRegistryService.isAudAllowed(
      fixture.public_inputs[3]!,
      deployerAccount,
    )
    console.log(
      `[zkJWT test] registry check — jwk_id valid: ${jwkValid}, aud_hash valid: ${audValid}`,
    )
    expect(jwkValid).toBe(true)
    expect(audValid).toBe(true)

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      oidcKeyRegistryAddress,
      teeSigner,
    )

    // Real client proving is the whole point: `verify_proof_with_type` is a constraint, and with
    // the default proverEnabled=false no proof is generated, so nothing enforces it and every
    // cell — including a corrupted proof — claims successfully.
    const receiverSetup = await setupAdditionalPXE(node, undefined, { proverEnabled: true })
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      token,
      teeSigner,
    )
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.pxe.registerContractClass(registryArtifact)
    await receiverWallet.pxe.registerContract(registryInstance)
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      oidcKeyRegistryAddress,
      teeSigner,
    )
  }, 600_000)

  afterAll(() => {
    restoreFetch()
  })

  /**
   * One deposit + one claim per cell. The outcome is classified by the boundary reached:
   * only a failure at the claim itself is a verdict, because everything before it (registry,
   * deposit, note sync) is shared plumbing whose failure says nothing about pin compatibility.
   */
  async function runCell(
    name: string,
    bindHashFrom: PinFixture,
    supply: ZkJwtFixture,
  ): Promise<CellResult> {
    const result: CellResult = { cell: name, bound_pin: bindHashFrom.pin, outcome: "unset" }
    try {
      const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
        email: "johnny@obsidion.xyz",
      })
      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token,
          registry_address: oidcKeyRegistryAddress,
          vkey_hash: fixtureVkeyHash(bindHashFrom.fixture),
          from_claimable: 0n,
          until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
          masterSecret: Fr.random(),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        { resolveSpendMetadata, resolveDepositSpendMetadata },
      )
      await waitForPaylinkDepositMined(node, paylinkParams)
      result.deposit_tx = String(paylinkParams.txHash)

      const before = await receiverTokenService.getBalance(recipientAccount)
      try {
        const claim = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          toZkProofClaimInput(supply),
        )
        await claim.txHash
        await claim.txPromise
        const after = await receiverTokenService.getBalance(recipientAccount)
        result.outcome = after > before ? "claim_succeeded" : "claim_mined_without_payout"
        result.balance_moved = after > before
      } catch (e) {
        result.outcome = "claim_failed"
        result.boundary = "claim"
        result.error = String((e as Error)?.message ?? e)
      }
    } catch (e) {
      // Pre-claim failures are plumbing, not compatibility signal.
      result.outcome = "inconclusive"
      result.boundary = "pre_claim"
      result.error = String((e as Error)?.message ?? e)
    }
    console.log(`[cell ${name}] ${result.outcome}${result.error ? " — " + result.error.slice(0, 200) : ""}`)
    results.push(result)
    return result
  }

  it("A — bind vk25, supply vk25 (harness sanity)", async () => {
    const r = await runCell("A", pin25, pin25.fixture)
    expect(r.outcome).toBe("claim_succeeded")
  }, 300_000)

  it("A- — bind vk25, supply corrupted proof25 (pin-local negative control)", async () => {
    const controls = loadCorruptionControls()
    expect(controls["5.2.0"].usable_as_control).toBe(true)
    const r = await runCell("A-", pin25, pin25.corrupted)
    // If this passes, the harness never checks the proof and every other cell is vacuous.
    expect(r.outcome).toBe("claim_failed")
  }, 300_000)

  it("B — bind vk22, supply vk25 (Mode 1: vkey-hash gate)", async () => {
    const r = await runCell("B", pin22, pin25.fixture)
    expect(r.outcome).toBe("claim_failed")
  }, 300_000)

  it("C — bind vk22, supply vk22 (Mode 2: THE EXPERIMENT)", async () => {
    const r = await runCell("C", pin22, pin22.fixture)
    // Recorded either way — neither outcome is a test failure.
    expect(["claim_succeeded", "claim_failed", "claim_mined_without_payout"]).toContain(r.outcome)
    console.log(`[cell C] VERDICT: ${r.outcome}`)
  }, 300_000)

  it("D — bind vk22, supply corrupted proof22 (Mode 2 negative control)", async () => {
    const controls = loadCorruptionControls()
    expect(controls["5.1.0"].usable_as_control).toBe(true)
    const r = await runCell("D", pin22, pin22.corrupted)
    expect(r.outcome).toBe("claim_failed")
  }, 300_000)

  it("F — bind vk22, supply the OLD circuit reproven by the CURRENT client (bundling path)", async () => {
    // Mandatory when S1 is equal: bb25 re-derives vk_22 from old ACIR, so the hash gate can
    // clear and the bundling path is actually reachable.
    expect(loadS1().status).toBe("equal")
    const f = loadCellFFixture()
    expect(f.provenance.vk_matches_vk22).toBe(true)
    expect(f.fixture.public_inputs).toEqual(pin22.fixture.public_inputs)

    const r = await runCell("F", pin22, f.fixture)
    console.log(`[cell F] VERDICT: ${r.outcome}`)
    expect(["claim_succeeded", "claim_failed", "claim_mined_without_payout"]).toContain(r.outcome)
  }, 300_000)

  afterAll(() => {
    mkdirSync(TOOLCHAIN_RECORDS, { recursive: true })
    writeFileSync(
      resolve(TOOLCHAIN_RECORDS, "cells.json"),
      JSON.stringify(
        {
          stack: { paylink_email_pin: "5.2.0", sandbox: "5.2.0" },
          s1: loadS1().status,
          corruption_controls: loadCorruptionControls(),
          cells: results,
        },
        null,
        2,
      ),
    )
    console.log(`[cells] recorded ${results.length} outcomes`)
  })
})
