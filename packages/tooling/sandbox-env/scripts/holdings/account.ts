/**
 * The zk.money account the `holdings` commands move from: an Obsidion account whose keys and PXE
 * store persist under the sandbox's state dir, so each command reuses it. It pays fees through the
 * sandbox's SponsoredFPC, and its burns ride the state dir's ClaimFPC.
 */
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { Account } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideBridge } from "@obsidion/core/oxide"
import {
  ContractService,
  EcdsaK256AlphaAuthProvider,
  NodeContractServiceStorage,
  TokenService,
  loadTeeSigner,
  readOxideTokenImmutables,
  sendEmptyTxs,
  type ObsidionAccount,
  type OxideTokenImmutablesSource,
} from "@obsidion/sdk"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { createPublicClient, fallback, http, type Address, type Hex, type PublicClient } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { foundry } from "viem/chains"
import { atomicWrite } from "../lib/atomicWrite.js"
import { depositSandboxToken, fundedDepositorKey } from "../lib/sandboxTokenDeposit.js"
import { createAztecDeploymentWallet } from "../sandboxDeploymentWallet.js"
import { openExits, type Exits } from "./exitFpc.js"
import type { Served } from "./served.js"

/** What `account create` saves. Sandbox keys: the state dir is not a secret store. */
export interface StoredAccount {
  alias: string
  address: string
  masterSecret: string
  signingKey: Hex
  /** The L1 key a move's recovery opens to. */
  recoveryKey: Hex
}

/** Where one account's state lives under the state dir. */
export const accountPaths = (stateDir: string, alias: string) => ({
  keys: join(stateDir, "accounts", `${alias}.json`),
  pxe: join(stateDir, "pxe", alias),
  db: join(stateDir, "db", `${alias}.json`),
})

export function readStoredAccount(stateDir: string, alias: string): StoredAccount {
  const { keys } = accountPaths(stateDir, alias)
  if (!existsSync(keys)) throw new WalletError("wallet.missing", `no account ${alias} at ${keys}`)
  return JSON.parse(readFileSync(keys, "utf8")) as StoredAccount
}

export interface AccountEnv {
  stateDir: string
  served: Served
}

/** A fallback transport: the co-signer's client type takes no other. */
const l1Client = (l1RpcUrl: string) =>
  createPublicClient({ chain: foundry, transport: fallback([http(l1RpcUrl)]) })

/** The portal's L1 contract. The cast bridges this package's viem client to oxide's. */
export const portalContract = (l1: PublicClient, portal: string) =>
  new OxidePortalContract(
    l1 as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
    portal as Address,
  )

/**
 * The account's wallet on its PXE store, reading its contracts as the profile names them and its
 * tokens' immutables from `tokenImmutables`.
 */
function openWallet(
  { stateDir, served }: AccountEnv,
  alias: string,
  node?: AztecNode,
  tokenImmutables?: OxideTokenImmutablesSource,
) {
  return createAztecDeploymentWallet(node ?? served.nodeUrl, {
    dataDirectory: accountPaths(stateDir, alias).pxe,
    tokenImmutables,
    contractService: (node, pxe) =>
      new ContractService(
        new NodeContractServiceStorage(Network.SANDBOX),
        node,
        pxe,
        Network.SANDBOX,
        { source: "profile", config: served.contracts, oxideEnvProfile: served.oxide },
      ),
  })
}

const obsidionAccount = (wallet: ObsidionWalletTest, stored: Omit<StoredAccount, "address">) =>
  wallet.createObsidionAccount(
    Fr.fromString(stored.masterSecret),
    new EcdsaK256AlphaAuthProvider(Buffer.from(stored.signingKey.slice(2), "hex")),
  )

/**
 * Makes and saves the account, and deploys the state dir's ClaimFPC where it keeps none; `replace`
 * makes a new account in place of a saved one.
 */
export async function createAccount(
  env: AccountEnv,
  alias: string,
  replace = false,
): Promise<StoredAccount> {
  const paths = accountPaths(env.stateDir, alias)
  if (existsSync(paths.keys) && !replace)
    throw new WalletError("config.invalid", `account ${alias} exists at ${paths.keys}`)
  rmSync(paths.pxe, { recursive: true, force: true })
  rmSync(paths.db, { force: true })
  const deployer = await openWallet(env, alias)
  try {
    await openExits(env, deployer, l1Client(env.served.l1RpcUrl))
    const keys = {
      alias,
      masterSecret: Fr.random().toString(),
      signingKey: generatePrivateKey(),
      recoveryKey: generatePrivateKey(),
    }
    const account = await obsidionAccount(deployer.wallet, keys)
    const stored: StoredAccount = { ...keys, address: account.getAddress().toString() }
    atomicWrite(paths.keys, `${JSON.stringify(stored, null, 2)}\n`, 0o600)
    return stored
  } finally {
    await deployer.wallet.stop()
  }
}

export interface OpenedAccount {
  l1RpcUrl: string
  l1: PublicClient
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  stored: StoredAccount
  paymentMethod: Awaited<ReturnType<typeof createAztecDeploymentWallet>>["paymentMethod"]
  /** The account's token service on `bridge`. A burn sets its co-signer; a read needs none. */
  tokenService: (bridge: OxideBridge) => Promise<TokenService>
  /** Connects the bridge's co-signer. */
  teeSigner: (bridge: OxideBridge) => ReturnType<typeof loadTeeSigner>
  /** The ClaimFPC that sponsors the account's burns, opened on first use. */
  exits: () => Promise<Exits>
  /** Produces one L2 block: the sandbox makes one only for a tx. */
  advance: () => Promise<void>
  close: () => Promise<void>
}

/**
 * Opens the saved account on its PXE. `node` replaces the client of the served node URL, for a
 * test that withholds what the node answers.
 */
export async function openAccount(
  env: AccountEnv,
  alias: string,
  node?: AztecNode,
): Promise<OpenedAccount> {
  const { l1RpcUrl, deployment } = env.served
  const stored = readStoredAccount(env.stateDir, alias)
  const l1 = l1Client(l1RpcUrl)
  // A token's private functions read its immutables from the PXE, which takes them from L1.
  const portals = new Map(deployment.bridges.map((b) => [b.l2Token.toLowerCase(), b.portal]))
  const { wallet, from, paymentMethod } = await openWallet(env, alias, node, async (token) => {
    const portal = portals.get(token.toString().toLowerCase())
    if (!portal) throw new WalletError("config.invalid", `no bridge holds token ${token}`)
    return readOxideTokenImmutables(portalContract(l1, portal))
  })
  try {
    const account = await obsidionAccount(wallet, stored)
    if (!account.getAddress().equals(AztecAddress.fromStringUnsafe(stored.address)))
      throw new WalletError("invariant", `account ${alias} derives ${account.getAddress()}`)
    return {
      l1RpcUrl,
      l1,
      wallet,
      account,
      stored,
      paymentMethod,
      tokenService: tokenServices(wallet, account),
      teeSigner: (bridge) =>
        loadTeeSigner(
          bridge.tuple.enclaveUrl,
          bridge.portal as Hex,
          l1 as unknown as Parameters<typeof loadTeeSigner>[2],
        ),
      exits: once(() => openExits(env, { wallet, from, paymentMethod }, l1)),
      advance: () => sendEmptyTxs(wallet, from, 1, paymentMethod),
      close: () => wallet.stop(),
    }
  } catch (error) {
    await wallet.stop()
    throw error
  }
}

/** `make`'s result, made on first use; a failed make is made again. */
function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined
  return () =>
    (made ??= make().catch((error: unknown) => {
      made = undefined
      throw error
    }))
}

/** One token service per bridge, built on first use; a failed build is built again. */
function tokenServices(wallet: ObsidionWalletTest, account: Account) {
  const built = new Map<string, Promise<TokenService>>()
  return (bridge: OxideBridge) => {
    const key = bridge.portal.toLowerCase()
    const service =
      built.get(key) ??
      TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(bridge.l2Token)).catch(
        (error: unknown) => {
          built.delete(key)
          throw error
        },
      )
    built.set(key, service)
    return service
  }
}

/**
 * Mints `amount` of the bridge's L1 token, or wraps it where the token is WETH, deposits it to the
 * account and claims the deposit.
 */
export async function fundAccount(
  opened: OpenedAccount,
  bridge: OxideBridge,
  amount: bigint,
  { wrap = false } = {},
): Promise<void> {
  const recipient = opened.account.getAddress()
  const deposit = await depositSandboxToken({
    l1RpcUrl: opened.l1RpcUrl,
    node: opened.wallet.node,
    token: bridge.underlying as Address,
    wrap,
    portal: bridge.portal as Address,
    depositorKey: await fundedDepositorKey(opened.l1RpcUrl, wrap ? amount : 0n),
    recipient,
    amount,
    advance: opened.advance,
  })
  const token = await opened.tokenService(bridge)
  await token.claimSweptDeposit({
    inboxIndex: BigInt(deposit.leafIndex),
    amount: BigInt(deposit.amount),
    recipient,
    sharedSecretSalt: Fr.fromString(deposit.messageSecret),
  })
}
