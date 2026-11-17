/**
 * A Node PXE over the sandbox, as the tests' witness of what the page's batches did on chain: the
 * ClaimFPC's selectors, and for a rotated account both of its accounts with their ClaimFPC
 * subscription notes on the `registered` rail.
 */
import { createPrivateKey, createPublicKey } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { FunctionSelector, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { createAztecNodeClient } from "@aztec-labs/stdlib/interfaces/client"
import { TxHash } from "@aztec-labs/stdlib/tx"
import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import {
  ContractService,
  NodeContractServiceStorage,
  WebAuthnAlphaAuthProvider,
  claimFpcSubscriptionUses,
  loadClaimFpcPolicy,
  registerSponsorFpc,
  type ContractServiceFactory,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { ObsidionWalletTest } from "@obsidion/sdk/test"

const PROFILE_URL = process.env.CONFIG_PROFILE_URL ?? "http://localhost:8083/profiles/sandbox.json"
/** The ClaimFPC rail a signed-in account's sponsored payments ride. */
const RAIL_REGISTERED = "registered"

/** The sdk's Node test wallet, re-pointed at the production WebAuthn account class the page runs. */
class ProductionAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName() {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

/** A passkey's public key, 64 bytes x‖y hex, from the PKCS#8 key the virtual authenticator holds. */
export function passkeyPubkey(privateKeyBase64: string): string {
  const jwk = createPublicKey(
    createPrivateKey({
      key: Buffer.from(privateKeyBase64, "base64"),
      format: "der",
      type: "pkcs8",
    }),
  ).export({ format: "jwk" })
  return Buffer.concat([
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("hex")
}

/** The signer of an account bound to `set` that reads with `passkey` and signs nothing. */
const readOnly = (passkey: string, set: readonly string[]) => {
  const bytes = Buffer.from(passkey, "hex")
  return new WebAuthnAlphaAuthProvider(
    bytes.subarray(0, 32),
    bytes.subarray(32, 64),
    () => Promise.reject(new Error("this reader signs nothing")),
    set,
  )
}

/** Every ClaimFPC function by selector, so a batch's entry call is named from the artifact. */
async function selectorNames(artifact: ContractArtifact): Promise<Record<string, string>> {
  const names: Record<string, string> = {}
  for (const f of artifact.functions)
    names[(await FunctionSelector.fromNameAndParameters(f.name, f.parameters)).toString()] = f.name
  return names
}

/** A fresh Node PXE over the sandbox profile with the ClaimFPC's `registered` rail registered. */
export async function openSandboxWallet() {
  const profile = await fetchConfigProfile(PROFILE_URL)
  const { version } = resolveVersion(profile)
  const dataDirectory = mkdtempSync(join(tmpdir(), "pxe-engine-page-"))
  const node = createAztecNodeClient(version.nodeUrl)
  const contractService: ContractServiceFactory = (node, pxe) =>
    new ContractService(
      new NodeContractServiceStorage(Network.SANDBOX),
      node,
      pxe,
      Network.SANDBOX,
      {
        source: "profile",
        config: toContractServiceConfig(profile),
        oxideEnvProfile: version.oxide,
      },
    )
  // `create` builds its own class, so only its PXE is taken.
  const { pxe, networkId } = await ObsidionWalletTest.create(node, { dataDirectory })
  const wallet = new ProductionAccountWallet(pxe, node, networkId, { contractService })
  const { rail, fpcAddress } = await loadClaimFpcPolicy(wallet.contractService, RAIL_REGISTERED)
  if (!fpcAddress) throw new Error("the sandbox profile names no ClaimFPC")
  const fpcArtifact = await registerSponsorFpc(wallet, {
    fpcAddress,
    fpcArtifact: await wallet.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.claimFpc,
      fpcAddress,
    ),
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })

  /**
   * The account's live ClaimFPC notes and its uses on the rail. Reading the uses first runs the
   * contract's note sync for the account.
   */
  const subscription = async (account: ObsidionAccount) => {
    const user = account.getAddress()
    const uses = await claimFpcSubscriptionUses(wallet, fpcAddress, fpcArtifact, user, rail.railId)
    const notes = await pxe.debug.getNotes({
      contractAddress: fpcAddress,
      owner: user,
      scopes: [user],
    })
    return {
      uses,
      notes: notes.map((n) => ({
        txHash: n.txHash.toString(),
        nullifier: n.siloedNullifier.toString(),
      })),
    }
  }

  return {
    selectors: await selectorNames(fpcArtifact),
    fpcAddress: fpcAddress.toString(),
    /** Both accounts of a rotated account's master key: the sign-up key's own and the whole set's. */
    async openRotated(secretKey: string, signUp: string, set: readonly string[]) {
      const msk = Fr.fromString(secretKey)
      const oneKey = await wallet.createObsidionAccount(msk, readOnly(signUp, [signUp]))
      const twoKey = await wallet.createObsidionAccount(msk, readOnly(signUp, set))
      for (const sender of [oneKey, twoKey]) await wallet.registerSender(sender.getAddress())
      return { oneKey, twoKey }
    },
    subscription,
    /** The nullifiers a mined transaction emitted. */
    async nullifiers(txHash: string) {
      const effect = await node.getTxEffect(TxHash.fromString(txHash))
      if (!effect) throw new Error(`the node has no effect for ${txHash}`)
      return effect.data.nullifiers.map((n) => n.toString())
    },
    async close() {
      await wallet.stop()
      rmSync(dataDirectory, { recursive: true, force: true })
    },
  }
}
export type SandboxWallet = Awaited<ReturnType<typeof openSandboxWallet>>

/** The ClaimFPC's function names by selector, read from the artifact the sandbox serves. */
export async function claimFpcSelectors(): Promise<Record<string, string>> {
  const sandbox = await openSandboxWallet()
  try {
    return sandbox.selectors
  } finally {
    await sandbox.close()
  }
}
