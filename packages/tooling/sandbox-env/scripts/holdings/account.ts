/**
 * The zk.money account the `savings`, `invest` and `holdings` commands move from: an Obsidion
 * account whose keys and PXE store persist under the state dir, so each command reuses it. It pays
 * fees through the sandbox's SponsoredFPC.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import type { Account } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { Network } from "@obsidion/core/constants"
import type { OxideBridge } from "@obsidion/core/oxide"
import {
  ContractService,
  EcdsaK256AlphaAuthProvider,
  NodeContractServiceStorage,
  TokenService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  loadTeeSigner,
  sendEmptyTxs,
} from "@obsidion/sdk"
import type { ObsidionAccount } from "@obsidion/sdk"
import { ObsidionWalletTest, shareStackTokenImmutables } from "@obsidion/sdk/test"
import { createPublicClient, http } from "viem"
import type { Hex, PublicClient } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { SANDBOX_ENV_ROOT } from "../sandboxPaths.js"
import { WalletError } from "@obsidion/core/errors"

export const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"

export const HOLDINGS_STATE_DIR = resolve(
  process.env.HOLDINGS_STATE_DIR || join(SANDBOX_ENV_ROOT, ".holdings"),
)

/** What `account create` stores. Sandbox keys: the state dir is not a secret store. */
export interface StoredAccount {
  alias: string
  address: string
  masterSecret: string
  signingKey: Hex
  /** Takes a move back with `MultiStepExecutor.recover` while its route reverts. */
  recoveryKey: Hex
  /** The sandbox the account was made on; a restarted sandbox has another rollup. */
  rollup: string
}

const accountPath = (alias: string) => join(HOLDINGS_STATE_DIR, "accounts", `${alias}.json`)
/** The account's state on one device: its own PXE and database. */
const onDevice = (alias: string, device?: string) => (device ? `${alias}@${device}` : alias)
const pxeDir = (alias: string, device?: string) =>
  join(HOLDINGS_STATE_DIR, "pxe", onDevice(alias, device))
export const dbPath = (alias: string, device?: string) =>
  join(HOLDINGS_STATE_DIR, "db", `${onDevice(alias, device)}.json`)

export function readStoredAccount(alias: string): StoredAccount {
  const path = accountPath(alias)
  if (!existsSync(path)) {
    throw new WalletError(
      "wallet.missing",
      `no account ${alias}: run \`pnpm holdings account create --account ${alias}\``,
    )
  }
  return JSON.parse(readFileSync(path, "utf8")) as StoredAccount
}

export interface CliSession {
  node: AztecNode
  l1: PublicClient
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  stored: StoredAccount
  /** The bridge's token service for the account. */
  tokenService: (bridge: OxideBridge) => Promise<TokenService>
  /** Runs `send` after the session's earlier txs: the wallet proves one at a time. */
  serial: <T>(send: () => Promise<T>) => Promise<T>
  /** Produces one L2 block. */
  advance: () => Promise<void>
  close: () => Promise<void>
}

async function openWallet(node: AztecNode, alias: string, device?: string) {
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletTest.create(node, {
    dataDirectory: pxeDir(alias, device),
    proverEnabled: nodeInfo.realProofs,
  })
  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { source: "local-ledger", oxideEnvProfile: null },
  )
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  // The sandbox's first prefunded account sends the empty txs that drive blocks.
  const [filler] = await getInitialTestAccountsData()
  const manager = await wallet.createSchnorrAccount(
    filler!.secret,
    filler!.salt,
    filler!.signingKey,
    filler!.type,
  )
  const fillerAccount: Account = manager
    .getAccountContract()
    .getAccount(await manager.getCompleteAddress())
  await wallet.setAccounts([fillerAccount])
  return { wallet, fillerAccount }
}

async function sandboxRollup(node: AztecNode): Promise<string> {
  return (await node.getL1ContractAddresses()).rollupAddress.toString()
}

/** Makes the account, or with `replace` a new one in place of a stored one. */
export async function createAccount(alias: string, replace: boolean): Promise<StoredAccount> {
  if (existsSync(accountPath(alias)) && !replace) {
    throw new WalletError(
      "config.invalid",
      `account ${alias} exists; pass --replace to make a new one`,
    )
  }
  rmSync(pxeDir(alias), { recursive: true, force: true })
  rmSync(dbPath(alias), { force: true })
  const node = createAztecNodeClient(NODE_URL)
  const { wallet } = await openWallet(node, alias)
  try {
    const masterSecret = Fr.random()
    const signingKey = generatePrivateKey()
    const account = await wallet.createObsidionAccount(
      masterSecret,
      new EcdsaK256AlphaAuthProvider(Buffer.from(signingKey.slice(2), "hex")),
    )
    const stored: StoredAccount = {
      alias,
      address: account.getAddress().toString(),
      masterSecret: masterSecret.toString(),
      signingKey,
      recoveryKey: generatePrivateKey(),
      rollup: await sandboxRollup(node),
    }
    mkdirSync(join(HOLDINGS_STATE_DIR, "accounts"), { recursive: true })
    writeFileSync(accountPath(alias), `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 })
    return stored
  } finally {
    await wallet.stop()
  }
}

/** `device` opens the account on a PXE and database of its own, as a second device would. */
export async function openSession(
  alias: string,
  bridges: readonly OxideBridge[],
  device?: string,
): Promise<CliSession> {
  const stored = readStoredAccount(alias)
  const node = createAztecNodeClient(NODE_URL)
  if ((await sandboxRollup(node)) !== stored.rollup) {
    throw new WalletError(
      "config.invalid",
      `account ${alias} is from another sandbox: run \`pnpm holdings account create --account ${alias} --replace\``,
    )
  }
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  shareStackTokenImmutables(l1, ...bridges.map((b) => b.tuple))
  const { wallet, fillerAccount } = await openWallet(node, alias, device)
  const account = await wallet.createObsidionAccount(
    Fr.fromString(stored.masterSecret),
    new EcdsaK256AlphaAuthProvider(Buffer.from(stored.signingKey.slice(2), "hex")),
  )
  if (!account.getAddress().equals(AztecAddress.fromStringUnsafe(stored.address))) {
    throw new WalletError(
      "invariant",
      `account ${alias}: its keys derive ${account.getAddress()}, not ${stored.address}`,
    )
  }
  const paymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
  const services = new Map<string, Promise<TokenService>>()
  const tokenService = (bridge: OxideBridge) => {
    const key = bridge.portal.toLowerCase()
    let service = services.get(key)
    if (!service) {
      service = loadTeeSigner(bridge.tuple.enclaveUrl!, bridge.portal as Hex, l1 as never).then(
        (signer) =>
          TokenService.create(
            wallet,
            account,
            AztecAddress.fromStringUnsafe(bridge.l2Token),
            signer,
          ),
      )
      services.set(key, service)
    }
    return service
  }
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(send: () => Promise<T>): Promise<T> => {
    const run = queue.then(send, send)
    queue = run
    return run
  }
  return {
    node,
    l1,
    wallet,
    account,
    stored,
    tokenService,
    serial,
    advance: () =>
      serial(() =>
        sendEmptyTxs(wallet as never, fillerAccount as never, 1, paymentMethod as never),
      ).then(() => undefined),
    close: () => wallet.stop(),
  }
}

export const recoveryAddress = (stored: StoredAccount) =>
  privateKeyToAccount(stored.recoveryKey).address
