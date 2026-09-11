/**
 * Master-secret recovery for both paylink flavors.
 *
 * Deposits one direct and one email escrow from a SINGLE master secret, then rebuilds both from
 * that secret alone — no share link, no local row — and refunds each from the scan result. The scan
 * reads only public chain data (init nullifiers + block bodies).
 *
 * Claiming is out of scope (direct/happy-path.test.ts, email/happy-path-zk.test.ts cover it), which
 * keeps the email leg free of proof generation. It binds separately deployed OIDC and proof-tier
 * registries, with the checked-in fixture identity key admitted for the email tier.
 *
 * Prerequisites: aztec start --local-network
 */

import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { AztecNode } from "@aztec/aztec.js/node"
import { Contract } from "@aztec/aztec.js/contracts"
import { deployEmailProofRegistry, loadZkJwtFixture } from "../utils/zkJwtFixtureHelpers"
import { Fr } from "@aztec/aztec.js/fields"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { beforeAll, describe, expect, it } from "vitest"
import { ContractService, DEFAULT_CONTRACTS, TokenService, type ContractName } from "../../src"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { PaylinkService, type RecoveredPaylink } from "../../src/services/PaylinkService"
import { epochDay } from "../../src/utils/helper.js"
import { SENDER_ACCOUNT_INDEX, getChainTimestamp, waitForPaylinkDepositMined } from "../utils"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"

const AMOUNT = 1000000n

/** Freshly compiled artifacts, so the test tracks the contracts in this tree. */
const ARTIFACTS: Record<string, string> = {
  [DEFAULT_CONTRACTS.paylinkDirect]:
    "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
  [DEFAULT_CONTRACTS.paylinkEmail]:
    "../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
}

describe("Paylink recovery: master secret → escrows → refund", () => {
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let proofRegistryAddress: AztecAddress
  let oidcRegistryAddress: AztecAddress
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    node = sandbox.node
    token = sandbox.tokenContract.address
    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!

    for (const [contract, path] of Object.entries(ARTIFACTS)) {
      const json = JSON.parse(
        readFileSync(resolve(__dirname, path), "utf-8"),
      ) as NoirCompiledContract
      contractService.overrideArtifact(contract as ContractName, loadContractArtifact(json))
    }

    await wallet.setAccounts([senderAccount])
    const proofRegistry = await deployEmailProofRegistry({
      contractService, wallet, deployerAccount: senderAccount, fixture: loadZkJwtFixture(),
    })
    proofRegistryAddress = proofRegistry.address
    const { contract: oidcRegistry } = await Contract.deploy(
      wallet,
      await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oidcKeyRegistry),
      [senderAccount.getAddress(), senderAccount.getAddress()],
      "constructor",
    ).send(await wallet.getDefaultSendOptions(senderAccount.getAddress()))
    oidcRegistryAddress = oidcRegistry.address

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  it("recovers a direct and an email escrow from one master secret, then refunds both", async () => {
    const masterSecret = Fr.random()
    const now = await getChainTimestamp(node)
    // Claim window opens in the future, so both escrows sit in the grace period and
    // refund_pre_claim is the valid exit.
    const window = { from_claimable: BigInt(now + 86400), until_claimable: BigInt(now + 86500) }

    const direct = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token,
        ...window,
        masterSecret,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, direct)

    const email = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
          email: "johnny@obsidion.xyz",
        }),
        token,
        registry_address: oidcRegistryAddress,
        proof_registry_address: proofRegistryAddress,
        ...window,
        masterSecret,
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, email)

    const today = epochDay(Math.floor(Date.now() / 1000))
    const scan = { fromDay: today - 1, toDay: today + 1 }
    // No `paylinkTypes` — the default covers both flavors in one pass.
    const recovered = await paylinkService.recoverPaylinks(masterSecret, scan)

    const find = (type: ContractName, created: { txHash: string }): RecoveredPaylink => {
      const hit = recovered.find(
        (r) => r.paylinkType === type && r.txHash.toString() === created.txHash,
      )
      expect(hit, `no recovered ${type} escrow for tx ${created.txHash}`).toBeDefined()
      return hit!
    }

    const hits = [
      { hit: find(DEFAULT_CONTRACTS.paylinkDirect, direct), created: direct },
      { hit: find(DEFAULT_CONTRACTS.paylinkEmail, email), created: email },
    ]

    for (const { hit, created } of hits) {
      expect(hit.secret.toString()).toBe(created.secret.toString())
      expect(hit.taggingSecret.toString()).toBe(created.taggingSecret?.toString())
      expect(hit.initHash.toString()).toBe(created.initHash.toString())
      expect(hit.claimed).toBe(false)
    }

    // Each flavor is its own contract class, so the two escrows are distinct addresses even though
    // the scan derived both from the same master secret.
    expect(hits[0]!.hit.address.equals(hits[1]!.hit.address)).toBe(false)

    const txHashesFor = async (claimed: boolean) =>
      (await paylinkService.recoverPaylinks(masterSecret, { ...scan, claimed })).map((r) =>
        r.txHash.toString(),
      )
    expect(await txHashesFor(false)).toEqual(
      expect.arrayContaining(hits.map(({ created }) => created.txHash)),
    )
    expect(await txHashesFor(true)).toHaveLength(0)

    // The scan result is the only refund input — the created params are never consulted again.
    for (const { hit } of hits) {
      const balanceBefore = await tokenService.getBalance(senderAccount)
      const refund = await paylinkService.refundPaylink(
        hit.paylinkType,
        hit.secret,
        hit.initHash,
        hit.taggingSecret,
        hit.txHash,
        true,
        undefined,
      )
      await refund.txHash
      await refund.txPromise
      expect(await tokenService.getBalance(senderAccount)).toBeGreaterThan(balanceBefore)
    }
  }, 900_000)
})
