import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractService,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  NodeContractServiceStorage,
  ObsidionAccount,
  ObsidionWallet,
  TokenBridgeService,
  TokenService,
} from "@obsidion/sdk"
import {
  buildAuthProvider,
  clearStoredAccount,
  createBenchPasskey,
  loadStoredAccount,
  saveStoredAccount,
  StoredAccount,
} from "./alphaAuth"
import { FAUCET_AMOUNT, NODE_URL, REGISTRY_URL, TRANSFER_AMOUNT, TRANSFER_RECIPIENT } from "./constants"

export interface BenchContext {
  wallet: ObsidionWallet
  contractService: ContractService
  account: ObsidionAccount | null
  tokenService: TokenService | null
  bridgeService: TokenBridgeService | null
}

/**
 * Stage 1: Boot the wallet (PXE, node, ContractService, registry fetch,
 * register sponsorFPC / token / bridge).
 *
 * Runs once per page load; does not touch the account.
 */
export async function initBench(): Promise<BenchContext> {
  console.log("[bench] initializing...")

  const node = createAztecNodeClient(NODE_URL)
  // PXE fork defaults to WASM prover + WASM simulator in the bundle entrypoint.
  // See packages/pxe/src/entrypoints/client/bundle/utils.ts.
  const wallet = await ObsidionWallet.create(node, { proverEnabled: true })

  // Reset ContractService singleton in case of a hot reload — then seed it
  // for sandbox with the local registry URL.
  ContractService.resetInstance()
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    "sandbox",
    // Use bundled/hardcoded artifacts — sandbox has no public artifact registry.
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    REGISTRY_URL,
  )

  // Force the registry fetch up-front so addresses are cached before any
  // service call hits getContractAddress().
  await contractService.fetchAddressesForRegistry()

  // Register the contracts we'll actually touch with the PXE.
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.USDC)
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionTokenBridge)

  return {
    wallet,
    contractService,
    account: null,
    tokenService: null,
    bridgeService: null,
  }
}

/**
 * Stage 2: Account creation — fresh passkey + fresh master secret.
 *
 * Note: this only registers the account locally (with the wallet + PXE).
 * The contract is NOT deployed on-chain until the first tx, which goes
 * through `entrypoint_setup` instead of `entrypoint`.
 */
export async function createAccount(ctx: BenchContext): Promise<ObsidionAccount> {
  const existing = loadStoredAccount()
  if (existing) {
    console.log("[bench] account already exists in localStorage, rehydrating instead")
    return rehydrateAccount(ctx, existing)
  }

  const secretKey = Fr.random()
  console.log("[bench] creating passkey...")
  const stored = await createBenchPasskey(secretKey.toString())
  saveStoredAccount(stored)

  return attachAccount(ctx, stored)
}

export async function rehydrateAccount(
  ctx: BenchContext,
  stored: StoredAccount,
): Promise<ObsidionAccount> {
  console.log("[bench] rehydrating account from localStorage")
  return attachAccount(ctx, stored)
}

async function attachAccount(ctx: BenchContext, stored: StoredAccount): Promise<ObsidionAccount> {
  const authProvider = buildAuthProvider(stored)
  const secretKey = Fr.fromString(stored.secretKeyHex)
  const account = await ctx.wallet.createObsidionAccount(secretKey, authProvider)
  ctx.account = account
  console.log("[bench] account address:", account.getAddress().toString())

  // Prime token + bridge services now that we have an account.
  ctx.tokenService = await TokenService.create(ctx.wallet, account, "USDC")
  ctx.bridgeService = await TokenBridgeService.create(ctx.wallet, account, ctx.tokenService)
  return account
}

/**
 * Stage 3a: Faucet. Mints tokens via the bridge drip_to_private call.
 * This will ALSO deploy + initialize the account on the first run (via
 * entrypoint_setup), so the first faucet is much slower than subsequent
 * operations. This matches the SDK's paylink fpc-benchmark pattern.
 */
export async function runFaucet(ctx: BenchContext): Promise<string> {
  if (!ctx.bridgeService) throw new Error("bridge service not initialized — create an account first")
  console.log("[bench] faucet: dripping", FAUCET_AMOUNT, "USDC via bridge")
  const result = await ctx.bridgeService.dripToken(FAUCET_AMOUNT)
  const receipt = await result.txPromise
  const txHash = (await result.txHash).toString()
  console.log("[bench] faucet done, tx:", txHash, "receipt:", receipt)
  return txHash
}

/**
 * Stage 3b: The actual benchmark — a private→private transfer paid via our
 * sponsorFPC. Per-kernel proving timings are logged by the PXE fork to the
 * browser console.
 */
export async function runTransfer(ctx: BenchContext): Promise<string> {
  if (!ctx.tokenService) throw new Error("token service not initialized — create an account first")
  const recipient = AztecAddress.fromString(TRANSFER_RECIPIENT)
  console.log(
    "[bench] transfer: sending",
    TRANSFER_AMOUNT,
    "USDC to",
    recipient.toString().slice(0, 10) + "...",
  )
  const start = performance.now()
  const result = await ctx.tokenService.sendToken(recipient, TRANSFER_AMOUNT)
  const receipt = await result.txPromise
  const ms = Math.round(performance.now() - start)
  const txHash = (await result.txHash).toString()
  console.log(
    `[bench] transfer done in ${ms}ms (wall-clock, includes sim+prove+submit+mine), tx:`,
    txHash,
    "receipt:",
    receipt,
  )
  return txHash
}

/**
 * Nukes all local state: passkey metadata from localStorage and PXE's
 * IndexedDB store. Caller should reload the page after this.
 */
export async function wipe(): Promise<void> {
  clearStoredAccount()
  // Wipe every IndexedDB DB the PXE may have created. In the bundle
  // entrypoint these are named `pxe_data` (plus the rollup address suffix
  // from `pxeConfig.dataDirectory`).
  if (typeof indexedDB.databases === "function") {
    const dbs = await indexedDB.databases()
    await Promise.all(
      dbs.map(
        (db) =>
          new Promise<void>((resolve) => {
            if (!db.name) return resolve()
            const req = indexedDB.deleteDatabase(db.name)
            req.onsuccess = req.onerror = req.onblocked = () => resolve()
          }),
      ),
    )
  }
}
