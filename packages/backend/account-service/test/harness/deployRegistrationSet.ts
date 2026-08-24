/**
 * Local-anvil registration contract set (plan §5). Stands up the full onboarding
 * stack the service talks to — EntryPoint etched to its canonical address,
 * OxideAccountFactory, a funded stock OxidePaymaster, and the Registry — on an
 * anvil the test owns. This is the substrate every a2/a1 e2e flow runs against.
 *
 * Forked from the pin's end-to-end/src/account.test.ts deploy choreography
 * (vendor/oxide/yarn-project/end-to-end), tracking the pin's deploy-helper
 * signatures — several return structured results (e.g. deployResolverVerifierAndZkTranscriptLib
 * → { verifier, ... }, deployAccountRegistryAndSIPAFactory → { registry, ... }), so destructure the
 * address each caller needs.
 */

import {
  EntryPointAbi,
  deployEntryPoint,
  deployOxideAccountFactory,
  deployOxidePaymaster,
  deployAccountRegistryAndSIPAFactory,
  deployResolverVerifierAndZkTranscriptLib,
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

import { ENTRYPOINT } from "../../src/clients.js"
import { hasP256Precompile } from "../../src/preflight.js"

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
      `[harness] no anvil reachable at ${ANVIL_RPC_URL} — start one with \`anvil --odyssey\` ` +
        `(foundry ≤1.3; on newer foundry: \`anvil --hardfork osaka\`) before ` +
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
  if (!(await hasP256Precompile(publicClient))) {
    throw new Error(
      `[harness] anvil at ${ANVIL_RPC_URL} has no P-256 precompile at 0x100 — every onboarding ` +
        `would revert with \`AA23 reverted\` (out-of-gas in WebAuthn validation). Restart anvil ` +
        `with \`anvil --odyssey\` (foundry ≤1.3) or \`anvil --hardfork osaka\` (newer).`,
    )
  }
}

/**
 * Deploys the EntryPoint and relocates its runtime to the canonical address the account expects.
 * The EntryPoint's SenderCreator (which runs `initCode`) only accepts calls from the EntryPoint
 * address baked into it at construction, so that immutable is patched to the canonical address too
 * (mirrors oxide's end-to-end harness).
 */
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

  const senderCreator = (await publicClient.readContract({
    address: deployed,
    abi: EntryPointAbi,
    functionName: "senderCreator",
  } as any)) as Address
  const scRuntime = (await publicClient.getCode({ address: senderCreator }))!
  const patched = scRuntime
    .split(deployed.slice(2).toLowerCase())
    .join(CANONICAL_ENTRY_POINT.slice(2).toLowerCase())
  await publicClient.request({
    method: "anvil_setCode" as any,
    params: [senderCreator, patched] as any,
  })
  return CANONICAL_ENTRY_POINT
}

/**
 * Deploys the full registration set. The resolver verifier is deployed but never
 * exercised (the service never calls `resolveWithProof`); `deployAccountRegistryAndSIPAFactory`
 * transitively deploys the SIPAFactory it links against.
 */
export async function deployRegistrationSet(params: {
  deployerWallet: WalletClient
  publicClient: PublicClient
  sponsor: Address
  bundler: Address
  domainOwner: Address
  paymasterFunding?: bigint
}): Promise<RegistrationSet> {
  const { deployerWallet, publicClient, sponsor, bundler, domainOwner } = params

  const entryPoint = await deployCanonicalEntryPoint(deployerWallet, publicClient)
  const factory = await deployOxideAccountFactory(deployerWallet, publicClient)

  const paymaster = await deployOxidePaymaster(
    deployerWallet,
    publicClient,
    entryPoint,
    sponsor,
    bundler,
  )
  await fundPaymaster(
    deployerWallet,
    publicClient,
    paymaster,
    params.paymasterFunding ?? parseEther("1"),
  )

  const { verifier } = await deployResolverVerifierAndZkTranscriptLib(deployerWallet, publicClient)
  // The registry ctor also takes the fee wiring (factory, beneficiary id 0, fee token, min, fee).
  // Nothing here exercises `register()` — `userSignup` is fee-free — so the beneficiary and
  // fee-token slots take the deployer address (the ctor only rejects zeroes) and min/fee are 0.
  const deployerAddress = deployerWallet.account!.address
  const { accountRegistry: registry } = await deployAccountRegistryAndSIPAFactory(
    deployerWallet,
    publicClient,
    verifier,
    domainOwner,
    factory,
    deployerAddress,
    deployerAddress,
    0n,
    0n,
  )

  return { entryPoint, factory, paymaster, registry }
}
