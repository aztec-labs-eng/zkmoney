/**
 * U9 live send-smoke — L1 funding leg. Runs OFF-DEVICE on the dev machine.
 *
 * Locks `shared.token` into the live `OxidePortal` via a direct `OxidePortal.deposit`,
 * waits for the L1->L2 message to land, then prints the params the phone's
 * `store_unclaimed_deposit` hook needs. This is the smoke-only substitute for the
 * SIPA resolver/broadcaster: the depositor already holds every param (it chose the
 * secret + recipient and reads `leafIndex` from the deposit event), so it hands them
 * to the recipient out-of-band instead of publishing an on-chain note.
 *
 * The recipient MUST feed the printed params into the phone-side U9 panel
 * (`EXPO_PUBLIC_U9_SMOKE=true`) so `store_unclaimed_deposit` executes in the PHONE's
 * PXE — running it in any other PXE lands the UnclaimedDeposit capsule out of scope.
 *
 * Mirrors the sandbox reference `l1DepositAndClaimPrivateBalance`
 * (`packages/sdk/test/utils/assertedTokenOxideSandbox.ts`), split so only the store
 * leg runs on the phone.
 *
 * Prerequisites:
 *   - `L1_FUNDER_PRIVATE_KEY` is a THROWAWAY Sepolia key funded with a little ETH
 *     (mint + approve + deposit = 3 L1 txs). `shared.token` mint is an open call.
 *   - `PHONE_L2_ADDRESS` is the phone account's L2 AztecAddress (Profile → address).
 *
 * Run:
 *   L1_FUNDER_PRIVATE_KEY=0x… SEPOLIA_RPC_URL=… L2_NODE_URL=… \
 *   PHONE_L2_ADDRESS=0x… AMOUNT=5 pnpm --filter @obsidion/sdk u9:fund
 */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { extractOxideEnvTuple } from "@obsidion/contracts"
import { OXIDE_DEV_ENV_PROFILE, Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { createPublicClient, createWalletClient, getContract, http, parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { computeStealthRecipientHash } from "../src/oxide/contentHash.js"

const APPROVE_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const

const MINT_ABI = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_to", type: "address" },
      { name: "_amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const

const PROPAGATION_TIMEOUT_MS = 20 * 60 * 1000
const PROPAGATION_POLL_MS = 15_000

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`[u9] missing required env ${name}`)
  return v
}

async function main(): Promise<void> {
  const funderKey = requireEnv("L1_FUNDER_PRIVATE_KEY") as Hex
  const rpcUrl = requireEnv("SEPOLIA_RPC_URL")
  const l2NodeUrl = requireEnv("L2_NODE_URL")
  const phoneAddr = requireEnv("PHONE_L2_ADDRESS")
  const amountStr = requireEnv("AMOUNT")
  // Targets the live dev/testnet oxide; default decimals from the per-network
  // source (testnet), env override still wins.
  const decimals = process.env.TOKEN_DECIMALS
    ? Number(process.env.TOKEN_DECIMALS)
    : tokenDecimalsForNetwork(Network.TESTNET)
  const manifestUrl = process.env.OXIDE_MANIFEST_URL ?? OXIDE_DEV_ENV_PROFILE.manifestUrl
  const version = process.env.OXIDE_VERSION ?? OXIDE_DEV_ENV_PROFILE.version

  // 1. Resolve the live tuple (same extractor the wallet boots against).
  const res = await fetch(manifestUrl)
  if (!res.ok) throw new Error(`[u9] manifest fetch failed: HTTP ${res.status} (${manifestUrl})`)
  const { tuple } = extractOxideEnvTuple(await res.json(), version)
  const portal = tuple.portal as Address
  const token = tuple.token as Address
  console.log(`[u9] tuple: portal=${portal} token=${token} gitSha=${tuple.gitSha || "(absent)"}`)
  const expected = OXIDE_DEV_ENV_PROFILE.expectedGitSha
  if (expected && tuple.gitSha && tuple.gitSha !== expected) {
    console.warn(
      `[u9] WARN gitSha drift: applied ${tuple.gitSha} != pinned ${expected} — the deployment ` +
        "rolled away from the vendored pin; re-pin before trusting this smoke (D6).",
    )
  }

  const recipient = AztecAddress.fromStringUnsafe(phoneAddr)
  const amount = parseUnits(amountStr, decimals)
  const secret = Fr.random()
  const recipientHash = Fr.fromHexString(computeStealthRecipientHash(secret.toBigInt(), recipient))

  // 2. Clients: plain viem for mint/approve, extended for the portal write.
  const account = privateKeyToAccount(funderKey)
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) })
  const extendedClient = createExtendedL1Client([rpcUrl], funderKey, sepolia)

  // 3. Mint -> approve -> deposit.
  console.log(`[u9] minting ${amount} (raw) of ${token} to ${account.address}…`)
  const minter = getContract({
    address: token,
    abi: MINT_ABI,
    client: { public: publicClient, wallet: walletClient },
  })
  const mintHash = await minter.write.mint([account.address, amount], { account, chain: sepolia })
  await publicClient.waitForTransactionReceipt({ hash: mintHash })
  const erc20 = getContract({
    address: token,
    abi: APPROVE_ABI,
    client: { public: publicClient, wallet: walletClient },
  })
  const approveHash = await erc20.write.approve([portal, amount], { account, chain: sepolia })
  await publicClient.waitForTransactionReceipt({ hash: approveHash })
  console.log(`[u9] approved portal ${portal}`)

  const portalContract = new OxidePortalContract(extendedClient, portal)
  const { event } = await portalContract.deposit(recipientHash, amount, { waitForReceipt: true })
  if (!event) throw new Error("[u9] deposit event missing from receipt")
  console.log(
    `[u9] deposit landed: leafIndex=${event.leafIndex} messageKey=${event.messageKey.toString()}`,
  )

  // 4. Emit the phone-side params IMMEDIATELY. The deposit is irreversible and
  // `messageSecret` is the only key to the locked funds, so print it before the
  // propagation wait — a wait that times out must never strand the claim.
  const params = {
    leafIndex: event.leafIndex.toString(),
    amount: amount.toString(),
    recipient: recipient.toString(),
    messageSecret: secret.toString(),
  }
  console.log("\n=== U9 STORE PARAMS — paste this line into the phone's U9 panel ===")
  console.log(JSON.stringify(params))
  console.log("==================================================================")

  // 5. Wait for L1->L2 propagation (real testnet: minutes) as a convenience, so
  // you know when the phone can Store. Non-fatal: the params above are already
  // captured; a timeout just means retry the phone step later. The phone's
  // `store_unclaimed_deposit` verifies message membership, so it must be ready
  // before that step succeeds.
  const node = createAztecNodeClient(l2NodeUrl)
  const deadline = Date.now() + PROPAGATION_TIMEOUT_MS
  process.stdout.write("[u9] waiting for L1->L2 propagation")
  let ready = false
  while (Date.now() < deadline) {
    if (await isL1ToL2MessageReady(node, event.messageKey)) {
      ready = true
      break
    }
    process.stdout.write(".")
    await new Promise((r) => setTimeout(r, PROPAGATION_POLL_MS))
  }
  console.log(
    ready
      ? "\n[u9] L1->L2 message ready — the phone can Store now."
      : `\n[u9] WARN: message ${event.messageKey.toString()} not ready after ${
          PROPAGATION_TIMEOUT_MS / 60000
        } min. The params above are still valid — retry the phone Store later.`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
