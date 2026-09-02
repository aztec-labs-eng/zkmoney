/**
 * cold claim with the creator absent from the claimer's PXE.
 *
 * `happy-path.test.ts` cannot prove this — its receiver PXE (via
 * `setupAdditionalPXE`) registers ALL deterministic accounts, so the creator
 * is in the claimer's keystore and the note is discovered via creator-as-sender
 * regardless of the deposit tag. Here the claimer PXE registers ONLY the
 * recipient, so the only path to the note is the self-tag (paylink → paylink)
 * via the reconstructed paylink keystore account.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL.
 */

import { beforeAll, it, describe, expect } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecNode } from "@aztec/aztec.js/node"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { readFileSync } from "fs"
import { resolve } from "path"

import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupOxideTokenSandbox } from "../../utils/oxideTokenSandbox"
import { ensurePublicChecksPublished } from "../../utils/standardContracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  getSponsoredFPCInstance,
} from "../../../src"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"

describe("PaylinkDirect: cold claim (creator absent from claimer PXE)", () => {
  let node: AztecNode
  let token: AztecAddress
  let contractService: ContractService
  let creatorAddress: AztecAddress
  let paylinkService: PaylinkService
  let resolveSpendMetadata: Awaited<
    ReturnType<typeof setupOxideTokenSandbox>
  >["resolveSpendMetadata"]
  let resolveDepositSpendMetadata: Awaited<
    ReturnType<typeof setupOxideTokenSandbox>
  >["resolveDepositSpendMetadata"]

  let claimerWallet: ObsidionWalletTest
  let claimerAccount: BaseAccount
  let claimerTokenService: TokenService
  let claimerPaylinkService: PaylinkService

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    node = sandbox.node
    contractService = sandbox.contractService
    token = sandbox.tokenContract.address
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata

    const senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    creatorAddress = senderAccount.getAddress()

    const tokenInstance = await node.getContract(token)
    const tokenArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
    )

    // Fresh paylink_direct artifact (bypasses vitest's cached static import).
    const freshArtifact = loadContractArtifact(
      JSON.parse(
        readFileSync(
          resolve(
            __dirname,
            "../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
          ),
          "utf-8",
        ),
      ) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkDirect, freshArtifact)

    await sandbox.wallet.setAccounts([senderAccount])
    paylinkService = new PaylinkService(
      sandbox.wallet,
      senderAccount,
      sandbox.tokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )

    // Isolated claimer PXE — registers ONLY the recipient account. The creator
    // is deliberately never added, so it is absent from `keyStore.getAccounts()`
    // and the discovery sender set.
    claimerWallet = await ObsidionWalletTest.create(node, { dataDirectory: "pxe-coldclaim" })
    const accountsData = await getInitialTestAccountsData()
    const recipientData = accountsData[RECEIVER_ACCOUNT_INDEX]!
    const manager = await claimerWallet.createSchnorrAccount(
      recipientData.secret,
      recipientData.salt,
      recipientData.signingKey,
      recipientData.type,
    )
    claimerAccount = manager
      .getAccountContract()
      .getAccount(await manager.getCompleteAddress()) as BaseAccount
    await claimerWallet.setAccounts([claimerAccount])

    await ensurePublicChecksPublished(
      claimerWallet,
      sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!.getAddress(),
    )

    await claimerWallet.pxe.registerContractClass(tokenArtifact)
    await claimerWallet.pxe.registerContract(tokenInstance!)
    await claimerWallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await claimerWallet.pxe.registerContract(await getSponsoredFPCInstance())

    claimerTokenService = await TokenService.create(
      claimerWallet,
      claimerAccount,
      token,
      sandbox.teeSigner,
    )
    claimerPaylinkService = new PaylinkService(
      claimerWallet,
      claimerAccount,
      claimerTokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  it("claims a self-tagged paylink with no registerSender(creator)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, paylinkParams)

    // Isolation control: the creator is neither a registered sender nor a
    // keystore account in the claimer PXE. The only route to the note is the
    // paylink installed during claim reconstruction.
    const senders = await claimerWallet.pxe.getTaggingSecretSources({ kind: "address-derived" })
    expect(senders.some((s) => s.sender.equals(creatorAddress))).toBe(false)

    const balanceBefore = await claimerTokenService.getBalance(claimerAccount)
    const claim = await claimerPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams,
      {} as any,
      {},
    )
    await claim.txPromise
    const balanceAfter = await claimerTokenService.getBalance(claimerAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    expect(
      await claimerPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkDirect,
        paylinkParams.initHash,
        paylinkParams.secret,
        paylinkParams.taggingPublicKey,
      ),
    ).toBe(true)
  }, 600_000)
})
