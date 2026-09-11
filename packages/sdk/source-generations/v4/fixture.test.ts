// Run only in the isolated v4 wallet checkout, copied to test/migration/v4-source.test.ts.
import { afterAll, expect, it } from "vitest"
import { readFile, writeFile, rename } from "node:fs/promises"
import { join } from "node:path"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { RollupCheatCodes } from "@aztec/ethereum/test"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { DateProvider } from "@aztec/foundation/timer"
import {
  deploySubsidyManager,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import { erc20Abi, toHex } from "viem"
import { foundry } from "viem/chains"
import {
  setupAssertedTokenSandbox,
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
} from "../utils/assertedTokenOxideSandbox.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { createFrozenRuntime } from "../../.migration/frozenRuntime.mjs"

let sandbox: Awaited<ReturnType<typeof setupAssertedTokenSandbox>> | undefined
let runtime: Awaited<ReturnType<typeof createFrozenRuntime>> | undefined
afterAll(async () => {
  await runtime?.close()
  await sandbox?.wallet.pxe.stop()
})

it("enumerates an alpha account from a separate source PXE and proves its frozen refund", async () => {
  sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "100" })
  const { wallet, node, tokenService, tokenContract, oxideStack, teeSigner, resolveSpendMetadata } =
    sandbox
  const info = await node.getNodeInfo()
  expect(info.nodeVersion).toBe("4.3.0")
  const secret = Fr.random()
  const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
  const account = await wallet.createObsidionAccount(secret, auth)
  for (const amount of ["30", "20"]) {
    const sent = await tokenService.sendToken(account.getAddress(), amount, {
      userAccount: sandbox.accounts[0],
      resolveSpendMetadata,
    })
    await sent.txPromise
  }
  const expected = 50n * 10n ** BigInt(sandbox.tokenDecimals)
  expect(await tokenService.getBalance(account)).toBe(expected)
  const l1Client = createExtendedL1Client(
    ["http://localhost:8545"],
    OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
    foundry,
  )
  const feed = (
    await deployL1Contract(l1Client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
      8,
      3000n * 10n ** 8n,
    ])
  ).address
  const manager = await deploySubsidyManager(
    l1Client,
    EthAddress.fromString(oxideStack.relayerWallet.account!.address),
    EthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    feed,
  )
  // Local-network proof settlement only; the source refund itself uses the real pinned circuit
  // and verifier. No source transaction may run after the portal freezes.
  await RollupCheatCodes.create(
    ["http://localhost:8545"],
    info.l1ContractAddresses,
    new DateProvider(),
  ).markAsProven()
  await oxideStack.l1Deployment.portal.freeze({ waitForReceipt: true })
  const [x, y] = await auth.getPubkeys()
  runtime = await createFrozenRuntime(
    {
      nodeUrl: process.env.AZTEC_NODE_URL,
      rollup: info.l1ContractAddresses.rollupAddress.toString(),
      rollupVersion: String(info.rollupVersion),
      l1Url: "http://localhost:8545",
      chainId: "31337",
      portal: oxideStack.l1Deployment.tokenPortal,
      pool: oxideStack.l1Deployment.pool,
      token: tokenContract.address.toString(),
      destinationAsset: oxideStack.l1Deployment.testToken,
      account: account.getAddress().toString(),
      accountContract: "alpha-test",
      senders: [sandbox.accounts[0]!.getAddress().toString()],
      secretKey: secret.toString(),
      publicKeyX: toHex(x),
      publicKeyY: toHex(y),
      subsidyManager: manager.toString(),
    },
    {
      connectSigner: async () => teeSigner,
      createWallet: (node, config) => ObsidionWalletTest.create(node, config),
    },
  )
  const candidates = await runtime.candidates()
  expect(candidates.notes.reduce((sum, note) => sum + BigInt(note.amount), 0n)).toBe(expected)
  expect(candidates.notes.length).toBeGreaterThanOrEqual(2)
  if (process.env.MIGRATION_SOURCE_DIR) {
    const dir = process.env.MIGRATION_SOURCE_DIR
    await writeFile(
      join(dir, "ready.json"),
      JSON.stringify({
        identity: runtime.identity,
        asset: oxideStack.l1Deployment.testToken,
        rollup: info.l1ContractAddresses.rollupAddress.toString(),
        rollupVersion: String(info.rollupVersion),
        total: String(expected),
      }),
    )
    let previous = 0
    for (;;) {
      const request = JSON.parse(
        await readFile(join(dir, "request.json"), "utf8").catch(() => "null"),
      )
      if (!request || request.id <= previous) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        continue
      }
      previous = request.id
      if (request.method === "stop") break
      let response
      try {
        if (!["validate", "candidates", "build", "refunded"].includes(request.method))
          throw new Error("Unknown source fixture request")
        if (request.method === "build") request.args[2] = BigInt(request.args[2])
        response = { id: request.id, result: await runtime[request.method](...request.args) }
      } catch (error) {
        response = { id: request.id, error: error instanceof Error ? error.message : String(error) }
      }
      await writeFile(
        join(dir, "response.tmp"),
        JSON.stringify(response, (_key, value) =>
          typeof value === "bigint" ? String(value) : value,
        ),
      )
      await rename(join(dir, "response.tmp"), join(dir, "response.json"))
    }
    return
  }
  const first = candidates.notes[0]!
  const built = await runtime.build([first.id], "0x0000000000000000000000000000000000000001", 1n)
  expect(built.amount).toBe(BigInt(first.amount))
  expect(built.operation.target.toLowerCase()).toBe(oxideStack.l1Deployment.pool.toLowerCase())
  expect(built.operation.calldata.length).toBeGreaterThan(100)
  const hash = await oxideStack.relayerWallet.sendTransaction({
    account: oxideStack.relayerWallet.account!,
    chain: foundry,
    to: built.operation.target,
    data: built.operation.calldata,
    gas: 8_000_000n,
  })
  expect((await oxideStack.publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
  expect(await runtime.refunded([first.id])).toBe(true)
  expect(
    await oxideStack.publicClient.readContract({
      address: oxideStack.l1Deployment.testToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: ["0x0000000000000000000000000000000000000001"],
    }),
  ).toBe(built.amount - 1n)
}, 900_000)
