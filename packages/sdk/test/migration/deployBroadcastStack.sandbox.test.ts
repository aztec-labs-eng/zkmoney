/**
 * Deploy the L1-operation broadcast stack against the running dual-rollup harness, and write a
 * relayer manifest. This is the piece the Node migration harness never had: it deploys a bare
 * portal+pool, whereas the broadcast exit also needs an OperationExecutor + a WithdrawalSubsidyManager
 * bound to the v4 portal (both L1) + a fresh SIPABroadcaster on v5 (the vendored one lacks the
 * broadcast_l1_operation_* methods).
 *
 * Gated on MIGRATION_DEPLOY_BROADCAST_STACK=1. Deploy-only (no proving), so it runs in ~1 minute.
 */
import { describe, it, expect } from "vitest"
import { writeFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { createPublicClient, createWalletClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { privateKeyToAccount } from "viem/accounts"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { deploySandboxOxidePortalStack } from "../utils/tee/oxidePortalHarness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  deployOperationExecutor,
  deployWithdrawalSubsidyManager,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  WithdrawalSubsidyManagerAbi,
} from "@oxide/l1-contracts"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { getSponsoredFeePaymentMethod } from "../../src/index.js"

import freshSipaJson from "../../../contracts/src/artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json"
import { setupHarnessWallet, MIGRATION_RELAYER_KEY } from "./oxideStackHarness"

/** Fetch the v4 rollup's L1 wiring via its own `node_*` RPC — the 4.3.0 node has no `aztec_*`. */
async function v4Wiring(url: string) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
  })
  const { result } = (await res.json()) as { result: { rollupVersion: number; l1ContractAddresses: Record<string, string> } }
  const l1 = result.l1ContractAddresses
  return {
    registry: TeeEthAddress.fromString(l1.registryAddress),
    rollup: TeeEthAddress.fromString(l1.rollupAddress),
    inbox: TeeEthAddress.fromString(l1.inboxAddress),
    outbox: TeeEthAddress.fromString(l1.outboxAddress),
    rollupVersion: BigInt(result.rollupVersion),
  }
}

const RUN = process.env.MIGRATION_DEPLOY_BROADCAST_STACK === "1"
const V4_NODE = process.env.MIGRATION_V4_NODE_URL ?? "http://localhost:8080"
const V5_NODE = process.env.AZTEC_NODE_URL ?? "http://localhost:8081"
const OUT = process.env.MIGRATION_BROADCAST_MANIFEST ?? `${process.cwd()}/test/migration/state/broadcast-stack.json`

const L1 = L1_RPC_URL.LOCAL

describe.runIf(RUN)("deploy broadcast stack (harness)", () => {
  it(
    "deploys OperationExecutor + WithdrawalSubsidyManager (v4 portal) + fresh SIPABroadcaster (v5)",
    async () => {
      const publicClient = createPublicClient({ chain: foundry, transport: http(L1) })
      const extendedClient = createExtendedL1Client([L1], MIGRATION_RELAYER_KEY, foundry)
      const owner = TeeEthAddress.fromString(privateKeyToAccount(MIGRATION_RELAYER_KEY).address)
      const registry = (await v4Wiring(V4_NODE)).registry.toString()

      const relayerWallet = createWalletClient({
        account: privateKeyToAccount(MIGRATION_RELAYER_KEY),
        chain: foundry,
        transport: http(L1),
      })

      // Integrated run: bind to the portal the seed/exit phases already deployed (the one that gets
      // funded → frozen → drained). Standalone run (no env): deploy a fresh portal just to prove the
      // broadcast-stack deploy works.
      let portal: TeeEthAddress
      let token: string
      if (process.env.MIGRATION_EXISTING_PORTAL) {
        portal = TeeEthAddress.fromString(process.env.MIGRATION_EXISTING_PORTAL)
        token = process.env.MIGRATION_EXISTING_TOKEN ?? ""
        console.log(`[broadcast-stack] using existing v4 portal ${portal.toString()}`)
      } else {
        const wiring = await v4Wiring(V4_NODE)
        const teeSigner = await LocalTeeSigner.random({
          l1Portal: TeeEthAddress.ZERO,
          l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
          l2Portal: AztecAddress.zero(),
          rollupVersion: wiring.rollupVersion,
        })
        const l1Deployment = await deploySandboxOxidePortalStack(
          relayerWallet,
          publicClient,
          wiring,
          {
            pubKeyX: teeSigner.publicKey.x,
            pubKeyY: teeSigner.publicKey.y,
            ethAddress: teeSigner.ethAddress,
            encryptionPublicKey: teeSigner.encryptionPublicKey,
          },
          { relayerPrivateKey: MIGRATION_RELAYER_KEY, l1Chain: foundry, l1RpcUrl: L1 },
        )
        portal = TeeEthAddress.fromString(l1Deployment.tokenPortal)
        token = l1Deployment.testToken
      }
      console.log(`[broadcast-stack] v4 portal ${portal.toString()} token ${token}`)

      // --- L1: OperationExecutor (stateless) + price feed + exit-flow WithdrawalSubsidyManager ---
      const operationExecutor = await deployOperationExecutor(extendedClient)
      const bytecode = (
        typeof MockV3AggregatorBytecode === "string"
          ? MockV3AggregatorBytecode
          : (MockV3AggregatorBytecode as { object: string }).object
      ) as `0x${string}`
      const priceFeedHash = await relayerWallet.deployContract({
        abi: MockV3AggregatorAbi,
        bytecode,
        args: [8, 3000_00000000n],
      })
      const priceFeedReceipt = await publicClient.waitForTransactionReceipt({ hash: priceFeedHash })
      const priceFeed = TeeEthAddress.fromString(priceFeedReceipt.contractAddress!)
      const exitSubsidyManager = await deployWithdrawalSubsidyManager(extendedClient, owner, portal, priceFeed)
      console.log(
        `[broadcast-stack] operationExecutor=${operationExecutor.toString()} exitSubsidyManager=${exitSubsidyManager.toString()}`,
      )

      // Binding must be exact — Pool.processWithdrawals reverts WrongPortal otherwise.
      const boundPortal = await publicClient.readContract({
        address: exitSubsidyManager.toString() as Address,
        abi: WithdrawalSubsidyManagerAbi,
        functionName: "PORTAL",
      })
      expect((boundPortal as string).toLowerCase()).toBe(portal.toString().toLowerCase())
      expect(await publicClient.getCode({ address: operationExecutor.toString() as Address })).toBeTruthy()

      // --- v5: SIPABroadcaster from the FRESH artifact (has broadcast_l1_operation_*) ---
      const artifact: ContractArtifact = loadContractArtifact(freshSipaJson as unknown as NoirCompiledContract)
      expect(artifact.functions.some((f) => f.name === "broadcast_l1_operation_16k")).toBe(true)
      const { wallet } = await setupHarnessWallet({ proverEnabled: true })
      // The harness wallet has no accounts (setupTest omits them); add the genesis test accounts
      // funded by the `--test-accounts` deploy, then pay the deploy via the sponsored FPC.
      const accountsData = await getInitialTestAccountsData()
      const accounts = await Promise.all(
        accountsData.map(async (a) => {
          const m = await wallet.createSchnorrAccount(a.secret, a.salt, a.signingKey, a.type)
          return m.getAccountContract().getAccount(await m.getCompleteAddress())
        }),
      )
      await wallet.setAccounts(accounts)
      const from = accounts[0]
      const paymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
      const { contract: deployed } = await Contract.deploy(wallet, artifact, [], undefined).send({
        from: from.getAddress(),
        fee: { paymentMethod },
      })
      const l2SipaBroadcaster = deployed.address.toString()
      console.log(`[broadcast-stack] v5 SIPABroadcaster ${l2SipaBroadcaster}`)

      const pool = await publicClient.readContract({
        address: portal.toString() as Address,
        abi: [{ type: "function", name: "POOL", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }],
        functionName: "POOL",
      })

      mkdirSync(dirname(OUT), { recursive: true })
      writeFileSync(
        OUT,
        JSON.stringify(
          {
            v4Portal: portal.toString(),
            v4Pool: pool,
            token,
            registry,
            operationExecutor: operationExecutor.toString(),
            exitSubsidyManager: exitSubsidyManager.toString(),
            priceFeed: priceFeed.toString(),
            l2SipaBroadcaster,
            v5RollupVersion: (await createAztecNodeClient(V5_NODE).getNodeInfo()).rollupVersion.toString(),
          },
          null,
          2,
        ),
      )
      console.log(`[broadcast-stack] wrote ${OUT}`)
    },
    600_000,
  )
})
