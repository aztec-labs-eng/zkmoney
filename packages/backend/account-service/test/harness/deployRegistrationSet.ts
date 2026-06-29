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
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
} from "viem"
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

export const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545"

// Canonical ERC-4337 v0.8 EntryPoint. OxideAccount pins `entryPoint()` to this
// address, so the EntryPoint runtime must be etched here for account validation
// to resolve. (U2 promotes this to the shared src/clients.ts ENTRYPOINT const.)
export const CANONICAL_ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108" as Address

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
      `[harness] no anvil reachable at ${ANVIL_RPC_URL} — start one with \`anvil\` before ` +
        `\`pnpm --filter @obsidion/account-service test:e2e\` (${
          err instanceof Error ? err.message : String(err)
        })`,
    )
  }

  const deployerWallet = createWalletClient({
    account: accounts.deployer,
    chain: foundry,
    transport: http(ANVIL_RPC_URL),
  })
  return { publicClient, deployerWallet, accounts }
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
