/**
 * Sandbox-only Registry tag claim. Writes the bot's User record (nameHash →
 * l2Address, live rollupVersion) straight into the oxide AccountRegistry so
 * web's sender-tag forward-resolution accepts the bot's transfers.
 *
 * Uses public anvil dev material only — the domain-owner key that signs the
 * EIP-712 NameClaim is anvil's well-known account — so this hard-refuses any
 * chain but 31337. Production claims stay account-service-owned.
 */

import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { userSignup, buildNameClaimTypedData, readUserAddress } from "@oxide/l1-contracts"
import { loadOxideManifestTuple } from "@obsidion/front-core/dist/oxide/loadOxideManifestTuple.js"
import { composeWireNameHash } from "@obsidion/front-core/dist/core/services/wireDomain.js"
import type { Network } from "@obsidion/sdk"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"

/** Anvil dev accounts: #4 is the sandbox stack's domain owner; #8 becomes the bot's L1 account. */
const SANDBOX_DOMAIN_OWNER_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" as Hex
const SANDBOX_BOT_L1_KEY =
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97" as Hex

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address

export interface RegisterSandboxOptions {
  tag: string
  config: ResolvedConfig
}

export async function runRegisterSandbox(opts: RegisterSandboxOptions): Promise<void> {
  const publicClient = createPublicClient({ chain: foundry, transport: http(opts.config.l1RpcUrl) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 31337) {
    throw new Error(
      `register-sandbox refuses chain ${chainId} — it signs with public anvil dev keys (31337 only).`,
    )
  }

  const identity = await loadExistingIdentity({
    tag: opts.tag,
    network: opts.config.network,
    home: opts.config.home,
  })
  const l2Address = identity.persisted.l2Address
  if (!l2Address) {
    throw new Error(
      `Identity "${opts.tag}" has no l2Address yet — run a wallet command (e.g. balance) first.`,
    )
  }

  const tuple = await loadOxideManifestTuple({
    manifestUrl: opts.config.oxideManifestUrl,
    version: opts.config.oxideManifestVersion,
    network: opts.config.network as Network,
  })
  if (!tuple.registry || !tuple.ensDomain || !/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new Error("oxide manifest lacks registry / ensDomain / rollupVersion — is sandbox up?")
  }
  const registry = tuple.registry as Address
  const nameHash = composeWireNameHash(opts.tag, tuple.ensDomain)

  const botL1 = privateKeyToAccount(SANDBOX_BOT_L1_KEY)
  const existing = await readUserAddress(publicClient as never, registry, nameHash)
  if (existing.toLowerCase() === botL1.address.toLowerCase()) {
    log.info("tag already claimed by this bot — nothing to do", { tag: opts.tag, nameHash })
    return
  }
  if (existing !== ZERO_ADDRESS) {
    throw new Error(`Tag "${opts.tag}" is already claimed by ${existing} — pick another --tag.`)
  }

  // Deadline against the CHAIN clock — local networks warp anvil time far past wall clock.
  const block = await publicClient.getBlock()
  const deadline = block.timestamp + 3600n
  const nonce = BigInt(Date.now())

  const domainOwner = privateKeyToAccount(SANDBOX_DOMAIN_OWNER_KEY)
  const signature = await domainOwner.signTypedData(
    buildNameClaimTypedData({
      chainId,
      accountRegistry: registry,
      nameHash,
      userAddress: botL1.address,
      nonce,
      deadline,
    }) as never,
  )

  // K1 stealth key: the bot's secp256k1 xmtp key doubles as its SIPA point (dev-only).
  // viem's account exposes the uncompressed pubkey (0x04 || x || y).
  const rawKey = identity.xmtpSigner.privateKey
  const keyHex = (
    typeof rawKey === "string" ? rawKey : "0x" + Buffer.from(rawKey).toString("hex")
  ) as Hex
  const pubHex = privateKeyToAccount(keyHex).publicKey
  const pub = {
    x: BigInt("0x" + pubHex.slice(4, 68)),
    y: BigInt("0x" + pubHex.slice(68, 132)),
  }

  const walletClient = createWalletClient({
    account: botL1,
    chain: foundry,
    transport: http(opts.config.l1RpcUrl),
  })
  await userSignup(
    walletClient as never,
    publicClient as never,
    registry,
    {
      nameHash,
      l2Address: l2Address as Hex,
      rollupVersion: BigInt(tuple.rollupVersion),
      stealthPublicKey: pub,
      resolver: ZERO_ADDRESS,
    },
    { nonce, deadline, signature },
  )

  log.raw({
    kind: "registered",
    tag: opts.tag,
    nameHash,
    l2Address,
    l1Account: botL1.address,
    rollupVersion: tuple.rollupVersion,
  })
}
