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
import type { Served } from "./served.js"

export interface StoredAccount {
  alias: string
  address: string
  masterSecret: string
  signingKey: Hex
  recoveryKey: Hex
}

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

export const portalContract = (l1: PublicClient, portal: string) =>
  new OxidePortalContract(
    l1 as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
    portal as Address,
  )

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
  const { wallet } = await openWallet(env, alias)
  try {
    const keys = {
      alias,
      masterSecret: Fr.random().toString(),
      signingKey: generatePrivateKey(),
      recoveryKey: generatePrivateKey(),
    }
    const account = await obsidionAccount(wallet, keys)
    const stored: StoredAccount = { ...keys, address: account.getAddress().toString() }
    atomicWrite(paths.keys, `${JSON.stringify(stored, null, 2)}\n`, 0o600)
    return stored
  } finally {
    await wallet.stop()
  }
}

export interface OpenedAccount {
  l1RpcUrl: string
  l1: PublicClient
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  stored: StoredAccount
  paymentMethod: Awaited<ReturnType<typeof createAztecDeploymentWallet>>["paymentMethod"]
  tokenService: (bridge: OxideBridge) => Promise<TokenService>
  teeSigner: (bridge: OxideBridge) => ReturnType<typeof loadTeeSigner>
  advance: () => Promise<void>
  close: () => Promise<void>
}

export async function openAccount(
  env: AccountEnv,
  alias: string,
  node?: AztecNode,
): Promise<OpenedAccount> {
  const { l1RpcUrl, deployment } = env.served
  const stored = readStoredAccount(env.stateDir, alias)
  const l1 = createPublicClient({ chain: foundry, transport: fallback([http(l1RpcUrl)]) })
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
      advance: () => sendEmptyTxs(wallet, from, 1, paymentMethod),
      close: () => wallet.stop(),
    }
  } catch (error) {
    await wallet.stop()
    throw error
  }
}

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
