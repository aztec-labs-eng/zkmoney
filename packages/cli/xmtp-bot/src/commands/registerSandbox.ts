/**
 * Sandbox-only publisher of the bot's XMTP binding: a self-bundled EntryPoint userOp runs
 * `setData(XMTP_KV_KEY, binding)` from the bot's OxideAccount (bootstrap owner = its XMTP
 * secp256k1 key). The published binding is what makes the bot an addressable XMTP *recipient* —
 * wallet-side forward resolution reads `getData(XMTP_KV_KEY)` on the registry record's account.
 *
 * The bot's L1 EOA acts as deployer, EntryPoint depositor, and bundler (`handleOps` caller).
 * Uses public anvil dev material only, so this hard-refuses any chain but 31337.
 *
 * **The tag claim itself is no longer done here.** `AccountRegistry.registerUser` admits only
 * `msg.sender == registrationController`, so a name can only be registered by sweeping a funded
 * registration SIPA through `RegistrationController.register`; the self-service `userSignup` this
 * command used to batch does not exist. Claim the tag through the wallet's registration-by-deposit
 * flow first, then run this to publish the binding onto the resulting account.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  EntryPointAbi,
  buildUserOp,
  deployAccount,
  encodeExecuteBatch,
  encodeSetData,
  getAccountNonce,
  getUserOpHash,
  handleOps,
  predictAccountAddress,
  readUserAddress,
  signK1UserOpHash,
  type Call,
} from "@oxide/l1-contracts"
import { loadOxideManifestTuple } from "@obsidion/front-core/dist/oxide/loadOxideManifestTuple.js"
import { composeWireNameHash } from "@obsidion/front-core/dist/core/services/wireDomain.js"
import { buildXmtpBinding, readXmtpBinding, type Network } from "@obsidion/sdk"
import { XMTP_KV_KEY, requireNonZeroL1Address } from "@obsidion/core/oxide"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadExistingIdentity } from "../identity.ts"

/** Anvil dev account #8: funds + bundles for the bot. */
const SANDBOX_BOT_L1_KEY =
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97" as Hex

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address
/** Matches the sponsored onboarding batch's budget (the setData call fits well inside). */
const CALL_GAS_LIMIT = 500_000n
const MIN_ENTRYPOINT_DEPOSIT = parseEther("0.5")

export interface RegisterSandboxOptions {
  tag: string
  config: ResolvedConfig
}

/**
 * The manifest addresses registration predicts against. The factory check is strict non-zero:
 * mainnet's pre-ship placeholder is a truthy zero, and letting it through predicts a silently
 * wrong account.
 */
export function sandboxRegistrationAddresses(tuple: {
  registry?: string
  ensDomain?: string
  rollupVersion?: string
  entryPoint?: string
  accountFactory?: string
}): { registry: Address; factory: Address; entryPoint: Address; ensDomain: string } {
  if (!tuple.registry || !tuple.ensDomain || !/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new Error("oxide manifest lacks registry / ensDomain / rollupVersion — is sandbox up?")
  }
  if (!tuple.entryPoint) {
    throw new Error("oxide manifest lacks entryPoint — is sandbox up?")
  }
  return {
    registry: tuple.registry as Address,
    factory: requireNonZeroL1Address(tuple.accountFactory, "accountFactory") as Address,
    entryPoint: tuple.entryPoint as Address,
    ensDomain: tuple.ensDomain,
  }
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
    manifestUrl: opts.config.oxidePointer.manifestUrl,
    version: opts.config.oxidePointer.version,
    portal: opts.config.oxidePointer.portal,
    expectedGitSha: opts.config.oxidePointer.expectedGitSha,
    network: opts.config.network as Network,
  })
  const { registry, factory, entryPoint, ensDomain } = sandboxRegistrationAddresses(tuple)
  const nameHash = composeWireNameHash(opts.tag, ensDomain)

  const botL1 = privateKeyToAccount(SANDBOX_BOT_L1_KEY)
  const walletClient = createWalletClient({
    account: botL1,
    chain: foundry,
    transport: http(opts.config.l1RpcUrl),
  })

  // Bootstrap owner = the bot's XMTP key: it signs the userOp AND the binding envelope.
  const rawKey = identity.xmtpSigner.privateKey
  const keyHex = (
    typeof rawKey === "string" ? rawKey : "0x" + Buffer.from(rawKey).toString("hex")
  ) as Hex
  const bootstrap = privateKeyToAccount(keyHex)
  const account = await predictAccountAddress(publicClient as never, factory, bootstrap.address)

  const existing = await readUserAddress(publicClient as never, registry, nameHash)
  const alreadyOurs = existing.toLowerCase() === account.toLowerCase()
  if (!alreadyOurs && existing.toLowerCase() === botL1.address.toLowerCase()) {
    throw new Error(
      `Tag "${opts.tag}" was claimed by the legacy EOA flow (${existing}); the record's account ` +
        "cannot change, so it can never carry an XMTP binding. Re-register under a fresh --tag.",
    )
  }
  if (!alreadyOurs && existing !== ZERO_ADDRESS) {
    throw new Error(`Tag "${opts.tag}" is already claimed by ${existing} — pick another --tag.`)
  }
  // Throws on a not-yet-deployed account (read against an EOA) — that's just "no binding".
  const binding = await readXmtpBinding(publicClient as never, account, chainId).catch(() => null)
  if (alreadyOurs && binding) {
    log.info("tag claimed and XMTP binding published — nothing to do", {
      tag: opts.tag,
      account,
      xmtpAddress: binding.xmtpAddress,
    })
    return
  }

  // Deploy the account (idempotent: skipped when code already exists) and fund its prefund.
  if (!(await publicClient.getCode({ address: account }))) {
    await deployAccount(walletClient as never, publicClient as never, factory, bootstrap.address, {
      waitForReceipt: true,
    })
    log.info("OxideAccount deployed", { account, bootstrap: bootstrap.address })
  }
  const deposit = (await publicClient.readContract({
    address: entryPoint,
    abi: EntryPointAbi,
    functionName: "balanceOf",
    args: [account],
  } as never)) as bigint
  if (deposit < MIN_ENTRYPOINT_DEPOSIT) {
    const hash = await walletClient.writeContract({
      address: entryPoint,
      abi: EntryPointAbi,
      functionName: "depositTo",
      args: [account],
      value: parseEther("1"),
    } as never)
    await publicClient.waitForTransactionReceipt({ hash })
  }

  if (!alreadyOurs) {
    throw new Error(
      `Tag "${opts.tag}" is not registered to ${account}. Self-service signup was removed upstream ` +
        "(`AccountRegistry.registerUser` admits only the RegistrationController), so a name is now " +
        "claimed by funding and sweeping a registration SIPA. Register the tag through the wallet's " +
        "registration-by-deposit flow, then re-run this command to publish the XMTP binding.",
    )
  }

  const calls: Call[] = []
  calls.push({
    target: account,
    value: 0n,
    data: encodeSetData(
      XMTP_KV_KEY,
      buildXmtpBinding({ xmtpMaterial: identity.xmtpSigner, account, chainId }),
    ),
  })

  const userOp = buildUserOp({
    sender: account,
    nonce: await getAccountNonce(publicClient as never, entryPoint, account),
    callData: encodeExecuteBatch(calls),
    gas: { callGasLimit: CALL_GAS_LIMIT },
  })
  userOp.signature = await signK1UserOpHash(
    bootstrap,
    await getUserOpHash(publicClient as never, entryPoint, userOp),
  )
  // handleOps succeeds even when the inner op reverts, so the on-chain post-conditions below
  // are the real success check.
  await handleOps(walletClient as never, publicClient as never, entryPoint, [userOp], botL1.address, {
    waitForReceipt: true,
  })

  const claimant = await readUserAddress(publicClient as never, registry, nameHash)
  if (claimant.toLowerCase() !== account.toLowerCase()) {
    throw new Error(`userOp landed but the registry resolves "${opts.tag}" to ${claimant}`)
  }
  const published = await readXmtpBinding(publicClient as never, account, chainId)
  if (published?.xmtpAddress.toLowerCase() !== identity.xmtpSigner.address.toLowerCase()) {
    throw new Error("userOp landed but the XMTP binding did not verify against the bot's key")
  }

  log.raw({
    kind: "registered",
    tag: opts.tag,
    nameHash,
    l2Address,
    l1Account: account,
    xmtpAddress: published.xmtpAddress,
    rollupVersion: tuple.rollupVersion,
  })
}
