// A user's SIPA as a send's recipient: its address by tag, what its sweep credits, and the
// forwarding-table rows a token position needs before a SIPA sweeps its token.
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { positionFeatures } from "@obsidion/core/oxide"
import { OxideSipaIntent, readDeploymentTable } from "@obsidion/sdk"
import { ForwardingTableAbi } from "@oxide/l1-contracts"
import { createWalletClient, erc20Abi, http, isAddress, isAddressEqual, parseAbi } from "viem"
import type { Address } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { TOKEN_SWEEP_TIP } from "../lib/sandboxVaults.js"
import { resolveTag } from "../lib/sipaTag.js"
import { readSandboxManifest, sandboxTuple } from "../sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "../sandboxPaths.js"
import { L1_RPC_URL } from "./account.js"
import type { Opened } from "./session.js"

/** No Oxide commit, on main at 3f3f63da or any branch, lets a SIPA take native ETH. */
export const NATIVE_AT_SIPA =
  "stray funds on this pin: a SIPA has no receive(), and no Oxide commit adds one " +
  "(checked to main 3f3f63da); send WETH instead"

const tuple = (opened: Opened) =>
  sandboxTuple(readSandboxManifest(SANDBOX_MANIFEST_PATH), opened.main.portal)

/** `user`'s SIPA: an address as given, else `<user>.<ensDomain>` through the CCIP resolver. */
export async function resolveSipa(opened: Opened, user: string): Promise<Address> {
  if (isAddress(user)) return user
  return resolveTag(opened.session.l1, tuple(opened), user)
}

/** What a SIPA holding `token` sees: the bridge its sweep credits, or why it strays. */
export async function sipaSees(opened: Opened, token: Address, symbol: string): Promise<string> {
  const table = await readDeploymentTable(opened.session.l1, opened.deployment)
  const row = table.rows.find(
    (r) => isAddressEqual(r.bridge.underlying as Address, token) && r.intents.deposit,
  )
  if (!row) {
    return (
      `stray funds on this pin: the forwarding table has no ${symbol} row, so no sweep moves ` +
      "it; `pnpm positions sipa-rows` adds one (the table owner's addRow, no Oxide commit)"
    )
  }
  const position = positionFeatures(opened.deployment).positions.find(
    (p) => p.position.portal.toLowerCase() === row.bridge.portal.toLowerCase(),
  )
  return (
    `swept into bridge ${row.bridge.id ?? row.bridge.portal}` +
    `${
      position ? ` (position ${position.id})` : ""
    }; the recipient's wallet claims it after a reload`
  )
}

/** Adds a Deposit row for each token position's bridge the table lacks, as its owner. */
export async function addTokenSipaRows(opened: Opened, log: (line: string) => void) {
  const { l1 } = opened.session
  const table = await readDeploymentTable(l1, opened.deployment)
  const forwardingTable = tuple(opened).forwardingTable as Address
  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const wallet = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  for (const { id, kind, position } of positionFeatures(opened.deployment).positions) {
    if (kind !== "token") continue
    const token = position.underlying as Address
    if (table.rows.some((r) => isAddressEqual(r.bridge.underlying as Address, token))) {
      log(`${id}: the table has its row`)
      continue
    }
    const hash = await wallet.writeContract({
      address: forwardingTable,
      abi: ForwardingTableAbi,
      functionName: "addRow",
      args: [
        token,
        position.portal as Address,
        [{ intent: OxideSipaIntent.Deposit, beneficiaryFee: 0n, sweepTip: TOKEN_SWEEP_TIP }],
      ],
    })
    await l1.waitForTransactionReceipt({ hash })
    log(`${id}: added the row for ${token} into ${position.portal} (${hash})`)
  }
}

const wethAbi = parseAbi(["function deposit() payable"])

/** Pays `sipa` `amount` of the dev account's ETH: wrapped, unless `native`. */
export async function sendEthToSipa(
  opened: Opened,
  weth: Address,
  sipa: Address,
  amount: bigint,
  native: boolean,
): Promise<void> {
  const { l1 } = opened.session
  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const wallet = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  if (native) {
    await l1.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: sipa, value: amount }),
    })
    return
  }
  await l1.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address: weth,
      abi: wethAbi,
      functionName: "deposit",
      value: amount,
    }),
  })
  await l1.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address: weth,
      abi: erc20Abi,
      functionName: "transfer",
      args: [sipa, amount],
    }),
  })
}
