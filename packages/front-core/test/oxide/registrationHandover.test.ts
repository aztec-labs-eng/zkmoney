// @vitest-environment node
/**
 * The resolver shared secret a registration hands its operator: sealed to the key the operator-records
 * Query holds once the operator's entry holds its hash, bound to the account and the registry the
 * consent names, and posted in the sweep's proofs.
 */
import { readFile } from "node:fs/promises"
import { describe, expect, it, vi } from "vitest"
import {
  type Address,
  type Hex,
  type PublicClient,
  decodeFunctionData,
  getAddress,
  hexToBytes,
  isAddressEqual,
  recoverAddress,
  sha256,
} from "viem"
import type { SipaResolverOperatorRecord } from "@obsidion/sdk"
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
  HANDOVER,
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

const ENTRY = {
  l2Address: `0x${"0e".repeat(32)}` as Hex,
  url: "https://resolver.test/{sender}/{data}.json",
  oxidePortal: "0x00000000000000000000000000000000000000d1" as Address,
}

/** A registry whose entry for `RESOLVER` holds the hash of `entryKey`. */
function registryClient(entryKey: Hex): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: [Address] }) => {
      if (functionName !== "resolverOperators" || !isAddressEqual(args[0], RESOLVER))
        throw new Error(`unexpected read: ${functionName}`)
      return [sha256(entryKey), ENTRY.l2Address, ENTRY.url, ENTRY.oxidePortal]
    },
  } as unknown as PublicClient
}

/** `RESOLVER`'s record as the operator-records Query holds it, with `publicKey`. */
const recordOf = (publicKey: Hex): SipaResolverOperatorRecord => ({
  owner: RESOLVER,
  l2Address: ENTRY.l2Address,
  url: ENTRY.url,
  forwardingTable: ENTRY.oxidePortal,
  publicKey,
})

async function register(client: PublicClient, records: SipaResolverOperatorRecord[]) {
  const { deps } = sessionDeps({
    sealResolverSharedSecret: createResolverSharedSecretSealer({
      publicClient: client,
      operatorRecords: async (registry) => (registry === AMR ? records : []),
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
    const payload = await register(registryClient(operatorPublicKey), [recordOf(operatorPublicKey)])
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

  it("is sealed to the operator the derived record names, not the one the env names", async () => {
    const seal = vi.fn(async () => HANDOVER)
    const env = { ...ENV, resolverOperator: "0x00000000000000000000000000000000000000e9" }
    const { deps } = sessionDeps({ env, sealResolverSharedSecret: seal })
    await startOxideRegistrationSession(deps)
    expect(seal).toHaveBeenCalledWith(MSK, { ...context, operator: getAddress(RESOLVER) })
  })

  const OTHER_KEY: Hex = `0x${"cd".repeat(1665)}`
  const SHORT_KEY: Hex = `0x${"cd".repeat(1664)}`

  it.each<{ name: string; code: string; published?: Hex | "the operator's"; entryKey: Hex }>([
    {
      name: "the operator publishes no key",
      code: "resolver.operatorKeyMissing",
      entryKey: OTHER_KEY,
    },
    {
      name: "the operator publishes a key of another length, which its entry names",
      code: "resolver.operatorKeyMissing",
      published: SHORT_KEY,
      entryKey: SHORT_KEY,
    },
    {
      name: "the operator's entry holds another key's hash",
      code: "resolver.operatorKeyChanged",
      published: "the operator's",
      entryKey: OTHER_KEY,
    },
  ])("seals nothing when $name", async ({ code, published, entryKey }) => {
    const { operatorPublicKey } = await operator
    const key = published === "the operator's" ? operatorPublicKey : published
    await expect(
      register(registryClient(entryKey), key ? [recordOf(key)] : []),
    ).rejects.toMatchObject({ code })
  })
})
