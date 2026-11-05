// A user's SIPA as a recipient: its address by tag, the forwarding-table row its sweep settles on,
// a token row's funding from the fork's dev account, and the sweep that follows.
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { holdingFeatures } from "@obsidion/core/oxide"
import type { OxideDeployment, OxideTableRow } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxideSipaIntent, readDeploymentTable } from "@obsidion/sdk"
import { DEPOSIT_SWEEP_FEE, ForwardingTableAbi } from "@oxide/l1-contracts"
import {
  createWalletClient,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
} from "viem"
import type { Address, Hash, PublicClient } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { tokenSweepTip } from "../lib/sandboxHoldings.js"
import { resolveTag } from "../lib/sipaTag.js"
import { readSandboxManifest, sandboxTuple } from "../sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "../sandboxPaths.js"
import { L1_RPC_URL } from "./account.js"
import { WalletError } from "@obsidion/core/errors"

/** A SIPA sweeps ERC-20s only, so ETH reaches one as WETH. */
export const AS_WETH =
  "sent as WETH; native ETH at a SIPA needs oxide: a sweep that wraps ETH, see recoverETH"

/** Anvil #0 owns the forwarding table; #2 is the dev account that funds SIPAs. */
const TABLE_OWNER = 0
const DEV_ACCOUNT = 2
const POLL_MS = 3_000
/** A token's `Transfer` logs are searched for a holder this many blocks at a time, this far back. */
const HOLDER_CHUNK = 200n
const HOLDER_CHUNKS = 25

const wethAbi = parseAbi(["function deposit() payable"])
const portalAbi = parseAbi([
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
])

/** The fork's L1, its deployment, and the pinned tuple that names the SIPA contracts. */
export interface SipaChain {
  l1: PublicClient
  deployment: OxideDeployment
  tuple: OxideEnvTuple
}

export const sipaChain = (
  l1: PublicClient,
  deployment: OxideDeployment,
  mainPortal: string,
): SipaChain => ({
  l1,
  deployment,
  tuple: sandboxTuple(readSandboxManifest(SANDBOX_MANIFEST_PATH), mainPortal),
})

const wallet = (addressIndex: number) =>
  createWalletClient({
    account: mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }),
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

/** `user`'s SIPA: an address as given, else `<user>.<ensDomain>` through the CCIP resolver. */
export async function resolveSipa(chain: SipaChain, user: string): Promise<Address> {
  return isAddress(user) ? user : resolveTag(chain.l1, chain.tuple, user)
}

/** The table's Deposit row for `token`, if it has one. */
async function depositRow(chain: SipaChain, token: Address): Promise<OxideTableRow | undefined> {
  const table = await readDeploymentTable(chain.l1, chain.deployment)
  return table.rows.find(
    (r) => isAddressEqual(r.bridge.underlying as Address, token) && r.intents.deposit,
  )
}

const bridgeName = (row: OxideTableRow) => row.bridge.id ?? row.bridge.portal

/** What a SIPA holding `token` sees: the bridge its sweep credits, or why it strays. */
export async function sipaSees(chain: SipaChain, token: Address, symbol: string): Promise<string> {
  const row = await depositRow(chain, token)
  if (!row) {
    return (
      `stray funds on this pin: the forwarding table has no ${symbol} row, so no sweep moves ` +
      "it; `pnpm holdings sipa-rows` adds one (the table owner's addRow, no Oxide commit)"
    )
  }
  return `swept into bridge ${bridgeName(row)}; the recipient's wallet claims it after a reload`
}

/** Adds a Deposit row for each spot holding's bridge the table lacks, as its owner. */
export async function addTokenSipaRows(chain: SipaChain, log: (line: string) => void) {
  const { l1 } = chain
  const table = await readDeploymentTable(l1, chain.deployment)
  const owner = wallet(TABLE_OWNER)
  const fee = BigInt(process.env.OXIDE_SANDBOX_DEPOSIT_FEE || DEPOSIT_SWEEP_FEE)
  for (const holding of holdingFeatures(chain.deployment).holdings) {
    if (holding.kind !== "spot") continue
    const { id, held, feed } = holding
    const token = held.underlying as Address
    if (table.rows.some((r) => isAddressEqual(r.bridge.underlying as Address, token))) {
      log(`${id}: the table has its row`)
      continue
    }
    const sweepTip = await tokenSweepTip(l1, token, feed as Address | undefined, fee)
    const hash = await owner.writeContract({
      address: chain.tuple.forwardingTable as Address,
      abi: ForwardingTableAbi,
      functionName: "addRow",
      args: [
        token,
        held.portal as Address,
        [{ intent: OxideSipaIntent.Deposit, beneficiaryFee: 0n, sweepTip }],
      ],
    })
    await l1.waitForTransactionReceipt({ hash })
    log(`${id}: added the row for ${token} into ${held.portal}, tip ${sweepTip} (${hash})`)
  }
}

/**
 * Pays `sipa` `amount` of `token` from the dev account: the wrapped native token wrapped from its
 * ETH, any other taken from a holder on the fork, whom anvil impersonates.
 */
export async function fundSipa(
  chain: SipaChain,
  token: Address,
  wrapsNative: boolean,
  sipa: Address,
  amount: bigint,
): Promise<Hash> {
  const { l1 } = chain
  const dev = wallet(DEV_ACCOUNT)
  const confirm = async (hash: Hash) => (await l1.waitForTransactionReceipt({ hash }), hash)
  if (wrapsNative) {
    await confirm(
      await dev.writeContract({
        address: token,
        abi: wethAbi,
        functionName: "deposit",
        value: amount,
      }),
    )
  } else {
    await fromHolder(l1, token, dev.account.address, amount).then(confirm)
  }
  return confirm(
    await dev.writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [sipa, amount],
    }),
  )
}

/** Moves `amount` of `token` to `to` from a recent recipient of it that holds enough. */
async function fromHolder(
  l1: PublicClient,
  token: Address,
  to: Address,
  amount: bigint,
): Promise<Hash> {
  const holder = await findHolder(l1, token, amount)
  const rpc = (method: string, params: unknown[]) => l1.request({ method, params } as never)
  await rpc("anvil_impersonateAccount", [holder])
  await rpc("anvil_setBalance", [holder, "0xDE0B6B3A7640000"])
  try {
    const impersonated = createWalletClient({
      account: holder,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    return await impersonated.writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [to, amount],
    })
  } finally {
    await rpc("anvil_stopImpersonatingAccount", [holder])
  }
}

/** The newest recipient of `token` that holds `amount`, searched back from the head. */
async function findHolder(l1: PublicClient, token: Address, amount: bigint): Promise<Address> {
  let toBlock = await l1.getBlockNumber()
  for (let chunk = 0; chunk < HOLDER_CHUNKS; chunk++, toBlock -= HOLDER_CHUNK) {
    const logs = await l1.getContractEvents({
      address: token,
      abi: erc20Abi,
      eventName: "Transfer",
      fromBlock: toBlock - HOLDER_CHUNK + 1n,
      toBlock,
    })
    for (const to of new Set(logs.map((l) => l.args.to!).reverse())) {
      const held = await l1.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [to],
      })
      if (held >= amount) return to
    }
  }
  throw new WalletError(
    "deposit.fundingFailed",
    `no recipient of ${token} in the last ${
      HOLDER_CHUNK * BigInt(HOLDER_CHUNKS)
    } blocks holds ${amount}`,
  )
}

/**
 * Waits up to `waitMs` for the relayer's sweep of `sipa`'s `token`, from `fromBlock`: the tx
 * that moves it out, and the portal deposit in it.
 */
export async function awaitSweep(
  chain: SipaChain,
  token: Address,
  unit: { symbol: string; decimals: number },
  sipa: Address,
  fromBlock: bigint,
  waitMs: number,
  log: (line: string) => void,
): Promise<void> {
  const { l1 } = chain
  const row = await depositRow(chain, token)
  if (!row) return
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const [swept] = await l1.getContractEvents({
      address: token,
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: sipa },
      fromBlock,
    })
    if (swept) {
      const receipt = await l1.getTransactionReceipt({ hash: swept.transactionHash })
      const [deposit] = parseEventLogs({ abi: portalAbi, logs: receipt.logs }).filter((l) =>
        isAddressEqual(l.address, row.bridge.portal as Address),
      )
      log(`  swept in      ${swept.transactionHash}`)
      if (!deposit) {
        log(`  no portal deposit in that tx: the sweep did not reach ${bridgeName(row)}`)
        return
      }
      const amount = `${formatUnits(deposit.args.amount, unit.decimals)} ${unit.symbol}`
      log(
        `  deposited     ${amount} into ${bridgeName(row)} for the recipient ` +
          `(inbox index ${deposit.args.index})`,
      )
      return
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  log(`  no sweep after ${waitMs / 1000} s: is the sandbox relayer running?`)
}
