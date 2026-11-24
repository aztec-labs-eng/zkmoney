/**
 * `onTxHash` on the SponsorFPC paths: `TokenService.sendToken` and
 * `PaylinkService.createPaylinkContract` hand the tx's hash to the caller before the node has the
 * tx, and the tx the node then mines carries that hash.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { readFileSync } from "fs"
import { resolve } from "path"
import { type ContractService, DEFAULT_CONTRACTS, TokenService } from "../../src/index.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import { PaylinkService } from "../../src/services/paylink/PaylinkService.js"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

describe("onTxHash on the SponsorFPC sends", () => {
  let node: AztecNode
  let token: AztecAddress
  let tokenService: TokenService
  let paylinkService: PaylinkService
  let recipient: BaseAccount
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  /** Records each hash it is handed, and whether the node already had that tx. */
  const watcher = () => {
    const seen: { hash: string; nodeHadIt: boolean }[] = []
    const onTxHash = async (hash: string) => {
      const tx = await node.getTxByHash(TxHash.fromString(hash))
      seen.push({ hash, nodeHadIt: tx !== undefined })
    }
    return { seen, onTxHash }
  }

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    node = sandbox.node
    tokenService = sandbox.tokenService
    token = sandbox.tokenContract.address
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    recipient = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!
    const sender = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    const contractService: ContractService = sandbox.contractService

    const artifactJsonPath = resolve(
      __dirname,
      "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
    )
    contractService.overrideArtifact(
      DEFAULT_CONTRACTS.paylinkDirect,
      loadContractArtifact(
        JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
      ),
    )
    await sandbox.wallet.setAccounts([sender])
    paylinkService = new PaylinkService(
      sandbox.wallet,
      sender,
      tokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  const send = (onTxHash?: (hash: string) => Promise<void>) =>
    tokenService.sendToken(recipient.getAddress(), "1", {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      onTxHash,
    })

  const createPaylink = async (onTxHash?: (hash: string) => Promise<void>) => {
    const params = await paylinkService.createPaylinkContract(
      {
        amount: 1_000_000n,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86_400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata, onTxHash },
    )
    await waitForPaylinkDepositMined(node, params)
    return params
  }

  it("sendToken hands the hash to onTxHash before the node has the tx", async () => {
    const { seen, onTxHash } = watcher()

    const { txHash } = await (await send(onTxHash)).txPromise

    expect(seen).toEqual([{ hash: txHash, nodeHadIt: false }])
  })

  it("sendToken sends and mines the same way without onTxHash", async () => {
    const { txHash, receipt } = await (await send()).txPromise

    expect(receipt.txHash.toString()).toBe(txHash)
    expect(receipt.blockNumber).toBeDefined()
  })

  it("createPaylinkContract hands the hash to onTxHash before the node has the tx", async () => {
    const { seen, onTxHash } = watcher()

    const params = await createPaylink(onTxHash)

    expect(seen).toEqual([{ hash: params.txHash, nodeHadIt: false }])
  })

  it("createPaylinkContract sends and mines the same way without onTxHash", async () => {
    const params = await createPaylink()

    const receipt = await node.getTxReceipt(TxHash.fromString(params.txHash))
    expect(receipt.blockNumber).toBeDefined()
  })
})
