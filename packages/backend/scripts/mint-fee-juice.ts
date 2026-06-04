#!/usr/bin/env tsx
/**
 * Mint L1 fee-juice (the Aztec gas ERC20 on Sepolia) for an EOA via the
 * testnet fee-asset handler's public faucet-style mint.
 *
 * Why this exists: deploy.ts only auto-mints on sandbox (mint = isSandbox,
 * src/deploy.ts). On testnet the L1 deploy EOA must ALREADY hold fee juice
 * before the admin self-bootstrap bridges ADMIN_BOOTSTRAP_FEE_JUICE
 * (1000e18) through the portal — a freshly rotated L1_PRIVATE_KEY starts at
 * 0 and the deploy reverts with ERC20InsufficientBalance. Run this once per
 * fresh key (it loops the fixed-amount faucet mint until the target is
 * covered).
 *
 * Usage:
 *   AZTEC_NODE_URL=... L1_RPC_URL=... L1_PRIVATE_KEY=0x... \
 *     pnpm exec tsx scripts/mint-fee-juice.ts [--target 1000] [--chain-id 11155111]
 *
 * Env (all required):
 *   AZTEC_NODE_URL   Aztec node (the handler/token addresses come from its node info)
 *   L1_RPC_URL       Sepolia RPC
 *   L1_PRIVATE_KEY   EOA to mint for (pays the mint txs' gas)
 */

import { parseArgs } from "node:util"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createLogger } from "@aztec/foundation/log"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { privateKeyToAccount } from "viem/accounts"

const { values } = parseArgs({
  options: {
    // Whole fee-juice units (18 decimals applied below). Default matches
    // deploy.ts's ADMIN_BOOTSTRAP_FEE_JUICE.
    target: { type: "string", default: "1000" },
    "chain-id": { type: "string", default: "11155111" }, // Sepolia
  },
})

const need = (k: string): string => {
  const v = process.env[k]
  if (!v) {
    console.error(`missing env: ${k}`)
    process.exit(1)
  }
  return v
}

const nodeUrl = need("AZTEC_NODE_URL")
const l1RpcUrl = need("L1_RPC_URL")
const l1PrivateKey = need("L1_PRIVATE_KEY") as `0x${string}`
const target = BigInt(values.target!) * 10n ** 18n
const chainId = parseInt(values["chain-id"]!, 10)

const logger = createLogger("mint-fee-juice")

async function main() {
  const node = createAztecNodeClient(nodeUrl)
  const account = privateKeyToAccount(l1PrivateKey)
  const l1Client = createExtendedL1Client(
    [l1RpcUrl],
    account,
    createEthereumChain([l1RpcUrl], chainId).chainInfo,
  )

  console.log(`account:        ${account.address}`)

  const pm = await L1FeeJuicePortalManager.new(node, l1Client, logger)
  const tm = pm.getTokenManager()

  const before = await tm.getL1TokenBalance(account.address)
  const perMint = await tm.getMintAmount()
  console.log(`fee-juice token: ${tm.tokenAddress.toString()}`)
  console.log(`balance:        ${before} (target ${target})`)
  console.log(`faucet mints:   ${perMint} per call`)

  if (before >= target) {
    console.log("already at target — nothing to do")
    return
  }
  if (perMint === 0n) {
    console.error("handler reports 0 mint amount — faucet disabled on this network?")
    process.exit(1)
  }

  // Fixed-amount faucet: loop until covered. Cap iterations so a faucet
  // rate-limit or balance-read lag can't spin forever.
  const calls = Number((target - before + perMint - 1n) / perMint)
  const cap = Math.min(calls, 20)
  console.log(`minting ${cap} time(s)...`)
  for (let i = 1; i <= cap; i++) {
    await tm.mint(account.address, `mint ${i}/${cap}`)
    const bal = await tm.getL1TokenBalance(account.address)
    console.log(`  after mint ${i}: ${bal}`)
    if (bal >= target) break
  }

  const after = await tm.getL1TokenBalance(account.address)
  if (after < target) {
    console.error(`still below target after ${cap} mints: ${after} < ${target}`)
    process.exit(1)
  }
  console.log(`✓ done — balance ${after} covers target ${target}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
