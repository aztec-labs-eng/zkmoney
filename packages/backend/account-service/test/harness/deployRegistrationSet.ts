/**
 * Local-anvil registration contract set (plan §5). Stands up the full onboarding
 * stack the service talks to — EntryPoint etched to its canonical address,
 * OxideAccountFactory, a funded stock OxidePaymaster, and the Registry — on an
 * anvil the test owns. This is the substrate every a2/a1 e2e flow runs against.
 *
 * Forked from the pin's end-to-end/src/account.test.ts deploy choreography
 * (vendor/oxide/yarn-project/end-to-end); the pin signatures need no
 * reconciliation since we fork from the pin itself.
 */

import {
  deployEntryPoint,
  deployOxideAccountFactory,
  deployOxidePaymaster,
  deployRegistry,
  deployResolverVerifier,
  fundPaymaster,
} from "@oxide/l1-contracts"
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  concatHex,
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
} from "viem"
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import { ENTRYPOINT } from "../../src/clients.js"

export const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545"

// The EntryPoint runtime must be etched at its canonical address (OxideAccount
// pins `entryPoint()` to it). Single source: src/clients.ts ENTRYPOINT.
export const CANONICAL_ENTRY_POINT = ENTRYPOINT

// The canonical anvil dev keys (accounts [0..5] of ANVIL_TEST_MNEMONIC). Test
// harness only: deployer relays deploys, user self-submits the a2 signup, the
// rest back the a1 operator roles the service signs with.
export const ANVIL_PRIVATE_KEYS = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  user: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  sponsor: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  bundler: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  domainOwner: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  bootstrap: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
} as const

// The EIP-7951 / RIP-7212 P-256 precompile lives at 0x100. OxideAccount verifies
// WebAuthn assertions through OZ's `P256.verify`, which calls this precompile and
// only falls back to a ~330k-gas Solidity implementation when it's absent — far
// over the op's 150k verificationGasLimit, so a precompile-less chain fails every
// onboarding with an opaque `AA23 reverted` (out-of-gas in validation). Production
// (Osaka) ships the precompile; anvil ships it only under `--odyssey`.
const P256_VERIFY_PRECOMPILE: Address = "0x0000000000000000000000000000000000000100"

// A fixed valid P-256 signature (msgHash ‖ r ‖ s ‖ qx ‖ qy) — the precompile returns
// 32-byte `0x..01` when present, empty calldata when absent. Used only to probe support.
const P256_PROBE_INPUT: Hex = concatHex([
  "0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b",
  "0x881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db",
  "0x57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02",
  "0x946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415",
  "0xa13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709",
])

export type HarnessRole = keyof typeof ANVIL_PRIVATE_KEYS

export interface HarnessClients {
  publicClient: PublicClient
  deployerWallet: WalletClient
  accounts: Record<HarnessRole, PrivateKeyAccount>
}

export interface RegistrationSet {
  entryPoint: Address
  factory: Address
  paymaster: Address
  registry: Address
}

/** viem clients + the canonical anvil accounts, after a reachability preflight. */
export async function createHarnessClients(): Promise<HarnessClients> {
  const accounts = Object.fromEntries(
    Object.entries(ANVIL_PRIVATE_KEYS).map(([role, pk]) => [role, privateKeyToAccount(pk)]),
  ) as Record<HarnessRole, PrivateKeyAccount>

  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(ANVIL_RPC_URL),
    ccipRead: false,
  })
  try {
    await publicClient.getChainId()
  } catch (err) {
    throw new Error(
      `[harness] no anvil reachable at ${ANVIL_RPC_URL} — start one with \`anvil --odyssey\` before ` +
        `\`pnpm --filter @obsidion/account-service test:e2e\` (${
          err instanceof Error ? err.message : String(err)
        })`,
    )
  }
  await assertP256Precompile(publicClient)

  const deployerWallet = createWalletClient({
    account: accounts.deployer,
    chain: foundry,
    transport: http(ANVIL_RPC_URL),
  })
  return { publicClient, deployerWallet, accounts }
}

/** Fails fast (with the fix) when anvil lacks the P-256 precompile the account needs. */
async function assertP256Precompile(publicClient: PublicClient): Promise<void> {
  const { data } = await publicClient.call({
    to: P256_VERIFY_PRECOMPILE,
    data: P256_PROBE_INPUT,
  })
  if (!data || data === "0x" || BigInt(data) !== 1n) {
    throw new Error(
      `[harness] anvil at ${ANVIL_RPC_URL} has no P-256 precompile at 0x100 — every onboarding ` +
        `would revert with \`AA23 reverted\` (out-of-gas in WebAuthn validation). Restart anvil ` +
        `with \`anvil --odyssey\`.`,
    )
  }
}

/** Deploys the EntryPoint and relocates its runtime to the canonical address. */
export async function deployCanonicalEntryPoint(
  deployerWallet: WalletClient,
  publicClient: PublicClient,
): Promise<Address> {
  const deployed = await deployEntryPoint(deployerWallet, publicClient)
  const runtime = await publicClient.getCode({ address: deployed })
  await publicClient.request({
    method: "anvil_setCode" as any,
    params: [CANONICAL_ENTRY_POINT, runtime] as any,
  })
  return CANONICAL_ENTRY_POINT
}

/**
 * Deploys the full registration set. The resolver verifier is deployed but never
 * exercised (the service never calls `resolveWithProof`); `deployRegistry`
 * transitively deploys the SIPAFactory it links against.
 */
export async function deployRegistrationSet(params: {
  deployerWallet: WalletClient
  publicClient: PublicClient
  sponsor: Address
  domainOwner: Address
  paymasterFunding?: bigint
}): Promise<RegistrationSet> {
  const { deployerWallet, publicClient, sponsor, domainOwner } = params

  const entryPoint = await deployCanonicalEntryPoint(deployerWallet, publicClient)
  const factory = await deployOxideAccountFactory(deployerWallet, publicClient)

  const paymaster = await deployOxidePaymaster(deployerWallet, publicClient, entryPoint, sponsor)
  await fundPaymaster(deployerWallet, publicClient, paymaster, params.paymasterFunding ?? parseEther("1"))

  const verifier = await deployResolverVerifier(deployerWallet, publicClient)
  const registry = await deployRegistry(deployerWallet, publicClient, verifier, domainOwner)

  return { entryPoint, factory, paymaster, registry }
}
