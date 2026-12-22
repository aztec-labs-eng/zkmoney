// @vitest-environment node
/**
 * The resolver shared secret a registration hands its operator: sealed to the key the operator published on
 * L1, bound to the account and the registry the consent names, and posted in the sweep's proofs.
 */
import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import {
  type Address,
  type Hex,
  type PublicClient,
  decodeFunctionData,
  hexToBytes,
  recoverAddress,
  sha256,
} from "viem"
import { accountPersonalSignHash } from "@obsidion/l1-contracts/account.js"
import { SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeRegistrationProofs } from "@obsidion/l1-contracts/intent.js"
import {
  BROWSER_MLKEM1024_P384,
  importOperatorPrivateKey,
  openResolverSharedSecret,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { deriveBootstrapKey, deriveResolverSharedSecret } from "../../src/oxide/oxideAccountKeys"
import { startOxideRegistrationSession } from "../../src/oxide/oxideRegistration"
import { consentDigest } from "../../src/oxide/oxideRegistrationData"
import { buildRegistrationSelfSweepCall } from "../../src/oxide/oxideRegistrationSweep"
import { createResolverSharedSecretSealer } from "../../src/oxide/resolverSharedSecretHandover"
import {
  AMR,
  ENV,
  FEE_TOKEN,
  MSK,
  OWNER,
  RECORD_DATA,
  RESOLVER,
  SIPA,
  sessionDeps,
} from "./oxideRegistrationFakes"

// An operator key pair from the resolver shared secret's vector file.
const operator = readFile(
  new URL("../../../l1-contracts/test/fixtures/resolver_shared_secret.json", import.meta.url),
  "utf8",
).then((raw) => JSON.parse(raw) as { operatorPrivateKey: Hex; operatorPublicKey: Hex })

/** A registry whose entry for `RESOLVER` hashes `published`, the key its latest event carries. */
function registryClient(published: Hex, entryKey: Hex = published): PublicClient {
  const entry = {
    publicKeyHash: sha256(entryKey),
    l2Address: `0x${"0e".repeat(32)}`,
    url: "https://resolver.test/{sender}/{data}.json",
    oxidePortal: "0x00000000000000000000000000000000000000d1",
  }
  return {
    getBlockNumber: async () => 200n,
    readContract: async ({ functionName, args }: { functionName: string; args: [Address] }) => {
      if (functionName !== "resolverOperators" || args[0] !== RESOLVER)
        throw new Error(`unexpected read: ${functionName}`)
      return [entry.publicKeyHash, entry.l2Address, entry.url, entry.oxidePortal]
    },
    getContractEvents: async ({ eventName }: { eventName: string }) => {
      if (eventName !== "ResolverOperatorUpdated") throw new Error(`unexpected scan: ${eventName}`)
      const args = { resolverOperator: RESOLVER, entry, publicKey: published }
      return [{ args, blockNumber: 150n, logIndex: 0, removed: false }]
    },
  } as unknown as PublicClient
}

const TUPLE = { deployedAtBlock: "100", portal: "0x00000000000000000000000000000000000000d2" }

async function register(client: PublicClient) {
  const { deps } = sessionDeps({
    sealResolverSharedSecret: createResolverSharedSecretSealer({
      publicClient: client,
      tuple: TUPLE,
    }),
  })
  const out = await startOxideRegistrationSession(deps)
  if (out.status !== "awaiting_deposit") throw new Error(`unexpected ${out.status}`)
  return out.payload
}

describe("a registration's sealed resolver shared secret", () => {
  const context = {
    chainId: BigInt(ENV.l1ChainId),
    registry: AMR,
    account: OWNER,
    operator: RESOLVER,
  }

  it("rides the sweep's proofs and opens, under the account and the registry, to the wallet's shared secret", async () => {
    const { operatorPrivateKey, operatorPublicKey } = await operator
    const payload = await register(registryClient(operatorPublicKey))
    const call = buildRegistrationSelfSweepCall(payload, {
      deployed: true,
      relayer: OWNER,
      manifest: { sipaFactory: "0x00000000000000000000000000000000000000f1", token: FEE_TOKEN },
    })
    const { args } = decodeFunctionData({ abi: SIPAAbi, data: call.data })
    const { handover, consentSig } = decodeRegistrationProofs(args[3] as Hex)
    const key = await importOperatorPrivateKey(
      hexToBytes(operatorPrivateKey),
      BROWSER_MLKEM1024_P384,
    )
    const open = (c: typeof context) =>
      openResolverSharedSecret(key, handover, c, BROWSER_MLKEM1024_P384)

    expect(handover).toBe(payload.handover)
    expect((await open(context)).toString()).toBe(
      deriveResolverSharedSecret(MSK, RESOLVER).toString(),
    )
    await expect(
      open({ ...context, account: "0x00000000000000000000000000000000000000a2" }),
    ).rejects.toThrow()
    // The consent the sweep verifies covers this handover.
    const digest = consentDigest(RECORD_DATA, handover, ENV.l1ChainId, AMR, SIPA)
    expect(
      await recoverAddress({
        hash: accountPersonalSignHash(OWNER, ENV.l1ChainId, digest),
        signature: consentSig,
      }),
    ).toBe(deriveBootstrapKey(MSK).address)
  })

  it("is not sealed to a key whose hash the operator's entry does not hold", async () => {
    const { operatorPublicKey } = await operator
    const other = `0x${"cd".repeat(1665)}` as Hex
    await expect(register(registryClient(operatorPublicKey, other))).rejects.toBeInstanceOf(Error)
  })
})
