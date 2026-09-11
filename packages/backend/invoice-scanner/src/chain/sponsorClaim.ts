/**
 * The ClaimFPC eligibility a backend account mints for itself on a sandbox.
 *
 * The wallet gets its NameClaim from the account service after a passkey ceremony. A service has
 * neither passkey nor browser, so here it signs its own — and the statement is the same one the
 * wallet's carries, because the FPC checks exactly three things: that the pinned domain owner signed
 * `(nameHash, userAddress, nonce, deadline)`, that `userAddress` is what the account factory predicts
 * for the bootstrap key in the witness, and that the same bootstrap key signed this L2 address. The
 * factory is asked for the prediction rather than the CREATE2 being recomputed here, so a rolled
 * factory cannot leave this stale.
 *
 * Sandbox only: the domain owner's key is published with the deployment.
 */

import { concatHex, createPublicClient, http, keccak256, parseAbi, toBytes, toHex, type Hex } from "viem"
import { foundry } from "viem/chains"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

/** The sandbox deploy's domain owner (`DEFAULT_DOMAIN_OWNER_KEY` in `deploySandboxOxide.ts`). */
export const SANDBOX_DOMAIN_OWNER_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" as const

const L2_BINDING_PREFIX = "OBSIDION_L2_BINDING_V1"

const FACTORY_ABI = parseAbi([
  "function predictAccountAddress(address bootstrap) view returns (address)",
])

/** `NameClaimWitness` as `subscribe_with_name_claim` takes it: raw bytes, signatures as r||s. */
export interface SandboxNameClaim {
  nameHash: Uint8Array
  nonce: Uint8Array
  deadline: Uint8Array
  claimSig: Uint8Array
  bootstrapPubKeyX: Uint8Array
  bootstrapPubKeyY: Uint8Array
  bindingSig: Uint8Array
  /** What the claim names on L1, for the log line that says which account was claimed. */
  oxideAccount: Hex
}

const bytes32 = (value: bigint): Uint8Array => toBytes(toHex(value, { size: 32 }))

/**
 * Mint one claim for `l2Address`. `handle` only has to be unique per account: the FPC nullifies one
 * subscription per OxideAccount, and the Registry is never read.
 */
export async function mintSandboxNameClaim(args: {
  l1RpcUrl: string
  chainId: number
  registry: Hex
  factory: Hex
  l2Address: string
  handle: string
  domainOwnerKey?: Hex
}): Promise<SandboxNameClaim> {
  const l1 = createPublicClient({ chain: foundry, transport: http(args.l1RpcUrl) })
  const bootstrap = privateKeyToAccount(generatePrivateKey())
  const oxideAccount = await l1.readContract({
    address: args.factory,
    abi: FACTORY_ABI,
    functionName: "predictAccountAddress",
    args: [bootstrap.address],
  })

  const domainOwner = privateKeyToAccount(args.domainOwnerKey ?? SANDBOX_DOMAIN_OWNER_KEY)
  const nameHash = keccak256(toBytes(args.handle))
  const nonce = BigInt(keccak256(toBytes(`${args.handle}:${args.l2Address}`)).slice(0, 18))
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600)

  const claimSig = await domainOwner.signTypedData({
    domain: {
      name: "Oxide AccountRegistry",
      version: "1",
      chainId: args.chainId,
      verifyingContract: args.registry,
    },
    types: {
      NameClaim: [
        { name: "nameHash", type: "bytes32" },
        { name: "userAddress", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "NameClaim",
    message: { nameHash, userAddress: oxideAccount, nonce, deadline },
  })

  // keccak("OBSIDION_L2_BINDING_V1" || l2 address), signed raw by the bootstrap key.
  const bindingSig = await bootstrap.sign({
    hash: keccak256(
      concatHex([toHex(new TextEncoder().encode(L2_BINDING_PREFIX)), args.l2Address as Hex]),
    ),
  })
  const pub = toBytes(bootstrap.publicKey) // 0x04 || x || y

  return {
    nameHash: toBytes(nameHash),
    nonce: bytes32(nonce),
    deadline: bytes32(deadline),
    claimSig: toBytes(claimSig).slice(0, 64),
    bootstrapPubKeyX: pub.slice(1, 33),
    bootstrapPubKeyY: pub.slice(33, 65),
    bindingSig: toBytes(bindingSig).slice(0, 64),
    oxideAccount,
  }
}
