/**
 * One-off probe against the REAL deployment: does a BATCHED onboarding — account creation folded
 * into the UserOp via ERC-4337 `initCode` — land in a SINGLE `handleOps` tx?
 *
 * The local anvil harness cannot answer this: it relocates the EntryPoint runtime to the canonical
 * address with `anvil_setCode`, which orphans the v0.8 SenderCreator binding (AA97). Only a chain
 * with a properly deployed canonical EntryPoint can.
 *
 * Blast radius is deliberately minimal:
 *   - the op is a self-call `setData`, so NOTHING touches the Registry and no name is claimed;
 *   - it uses a throwaway bootstrap key, so the account it creates is inert;
 *   - it submits exactly ONE transaction from the bundler EOA.
 *
 * It bypasses the service's op allowlist (which bans `initCode` by design) by signing the paymaster
 * grant directly — that is the whole point, to isolate the on-chain question from our policy layer.
 *
 *   pnpm tsx scripts/probe-initcode-batching.ts
 */

import { type Address, type Hex, concat, encodeFunctionData, keccak256, toBytes } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import {
  type PackedUserOperation,
  OxideAccountFactoryAbi,
  buildUserOp,
  encodeExecuteBatch,
  encodeOxidePaymasterData,
  encodeSetData,
  getAccountData,
  getPaymasterHash,
  getUserOpHash,
  handleOps,
  packPaymasterAndData,
  predictAccountAddress,
  signK1UserOpHash,
} from "@oxide/l1-contracts"

import { loadTierSecrets } from "../app.js"
import { loadConfig } from "../src/config.js"
import { ENTRYPOINT, computeL1Fees, createBundlerWalletClient, createL1PublicClient } from "../src/clients.js"

const PROBE_KEY = keccak256(toBytes("initcode-batching-probe"))
const PROBE_VALUE = keccak256(toBytes("ok"))

async function main(): Promise<void> {
  await loadTierSecrets()
  const config = loadConfig()

  if (!config.factory || !config.paymaster || !config.bundlerPrivateKey || !config.paymasterSignerPrivateKey) {
    throw new Error("probe needs the a1 stack configured (factory, paymaster, bundler + sponsor keys)")
  }

  const publicClient = createL1PublicClient(config.l1RpcUrl, config.chainId)
  const bundlerAccount = privateKeyToAccount(config.bundlerPrivateKey as Hex)
  const sponsorAccount = privateKeyToAccount(config.paymasterSignerPrivateKey as Hex)
  const bundlerWallet = createBundlerWalletClient(
    bundlerAccount,
    config.l1RpcUrl,
    config.chainId,
    config.feeFloors,
    config.gasCaps,
  )

  // A throwaway bootstrap => an account that has provably never been deployed.
  const bootstrap = privateKeyToAccount(generatePrivateKey())
  const account = (await predictAccountAddress(publicClient, config.factory, bootstrap.address)) as Address

  const codeBefore = await publicClient.getCode({ address: account })
  console.log("account (predicted):", account)
  console.log("code before        :", codeBefore ?? "0x")
  if (codeBefore && codeBefore !== "0x") throw new Error("probe account already deployed — rerun")

  // Self-call only: proves the op executed without involving the Registry.
  const callData = encodeExecuteBatch([
    { target: account, value: 0n, data: encodeSetData(PROBE_KEY, PROBE_VALUE) },
  ])

  // The batch: factory ++ deploy(bootstrap). buildUserOp raises verificationGasLimit to 300k here.
  const initCode = concat([
    config.factory,
    encodeFunctionData({
      abi: OxideAccountFactoryAbi,
      functionName: "deploy",
      args: [bootstrap.address],
    }),
  ])

  const block = await publicClient.getBlock({ blockTag: "latest" })
  const fees = computeL1Fees(block.baseFeePerGas ?? 0n, config.feeFloors, config.gasCaps)
  const validUntil = block.timestamp + 3600n

  const stub = buildUserOp({
    sender: account,
    nonce: 0n,
    callData,
    initCode,
    gas: { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas },
    paymasterAndData: packPaymasterAndData(
      config.paymaster,
      config.paymasterVerificationGasLimit,
      config.paymasterPostOpGasLimit,
      encodeOxidePaymasterData(validUntil, 0n),
    ),
  })

  const pmHash = await getPaymasterHash(publicClient, config.paymaster, stub, validUntil, 0n)
  const sponsorSig = await sponsorAccount.signMessage({ message: { raw: pmHash } })
  const sponsored: PackedUserOperation = {
    ...stub,
    paymasterAndData: packPaymasterAndData(
      config.paymaster,
      config.paymasterVerificationGasLimit,
      config.paymasterPostOpGasLimit,
      encodeOxidePaymasterData(validUntil, 0n, sponsorSig),
    ),
  }

  const userOpHash = await getUserOpHash(publicClient, ENTRYPOINT, sponsored)
  const signedOp: PackedUserOperation = {
    ...sponsored,
    signature: await signK1UserOpHash(bootstrap, userOpHash),
  }

  console.log("submitting ONE handleOps with initCode...")
  const { txHash, receipt } = await handleOps(
    bundlerWallet,
    publicClient,
    ENTRYPOINT,
    [signedOp],
    bundlerAccount.address,
    { waitForReceipt: true },
  )
  console.log("txHash             :", txHash)
  console.log("receipt status     :", receipt?.status)

  const codeAfter = await publicClient.getCode({ address: account })
  const stored = await getAccountData(publicClient, account, PROBE_KEY)
  console.log("code after         :", codeAfter && codeAfter !== "0x" ? `${codeAfter.slice(0, 12)}… (deployed)` : "0x")
  console.log("setData readback   :", stored)

  const created = !!codeAfter && codeAfter !== "0x"
  const executed = stored.toLowerCase() === PROBE_VALUE.toLowerCase()
  console.log("\nRESULT:", created && executed ? "PASS — created AND executed in one tx" : "FAIL")
  if (!(created && executed)) process.exitCode = 1
}

main().catch((err) => {
  console.error("probe failed:", err)
  process.exitCode = 1
})
