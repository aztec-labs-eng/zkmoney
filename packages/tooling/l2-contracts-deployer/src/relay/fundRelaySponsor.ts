/**
 * The L1 half of funding a RelaySponsor: a deposit of AZTEC in the RelayVault for the sponsor. The vault sends a
 * credit message to L2, which `RelayLedger.credit` consumes for the sponsor's balance.
 */
import { erc20Abi, parseAbi, parseEventLogs, type Hex, type Log } from "viem"
import { isMainnetChain } from "./relaySponsorInputs.js"

export const relayVaultFundingAbi = parseAbi([
  "function AZTEC() view returns (address)",
  "function LEDGER() view returns (bytes32)",
  "function deposit(bytes32 _app, uint256 _amount)",
  "event Credited(bytes32 indexed app, uint256 amount, bytes32 messageHash, uint256 messageIndex)",
])

/** A mined deposit: what `RelayLedger.credit` needs, and what a rerun takes as `--creditOnly`. */
export interface RelayDeposit {
  txHash: string
  amount: string
  messageHash: string
  messageIndex: string
}

/** Refuses Ethereum mainnet unless the operator allowed it by name. */
export function assertFundableChain(chainId: number, allowMainnet: boolean): void {
  if (isMainnetChain(chainId) && !allowMainnet) {
    throw new Error(
      "the L1 RPC serves Ethereum mainnet (chain 1); pass --allow-mainnet to deposit real AZTEC",
    )
  }
}

/** A whole number of AZTEC as wei. */
export function aztecAmount(value: string | undefined): bigint {
  if (!value || !/^[1-9][0-9]*$/.test(value)) {
    throw new Error("--amount must be a whole number of AZTEC above zero")
  }
  return BigInt(value) * 10n ** 18n
}

/** The deposit that `--creditOnly` names. */
export function parseRelayDeposit(json: string): RelayDeposit {
  const value = JSON.parse(json) as Partial<RelayDeposit>
  for (const key of ["amount", "messageHash", "messageIndex"] as const) {
    if (typeof value[key] !== "string") throw new Error(`--creditOnly lacks ${key}`)
  }
  return {
    txHash: value.txHash ?? "",
    amount: value.amount!,
    messageHash: value.messageHash!,
    messageIndex: value.messageIndex!,
  }
}

/** The credit of `sponsor` that a deposit's receipt holds. */
export function creditedDeposit(
  receipt: { transactionHash: string; logs: Log[] },
  vault: string,
  sponsor: string,
): RelayDeposit {
  const credited = parseEventLogs({
    abi: relayVaultFundingAbi,
    eventName: "Credited",
    logs: receipt.logs,
  }).filter(
    (log) =>
      log.address.toLowerCase() === vault.toLowerCase() && BigInt(log.args.app) === BigInt(sponsor),
  )
  if (credited.length !== 1) {
    throw new Error(
      `deposit ${receipt.transactionHash} credited the sponsor ${credited.length} times`,
    )
  }
  const { amount, messageHash, messageIndex } = credited[0]!.args
  return {
    txHash: receipt.transactionHash,
    amount: amount.toString(),
    messageHash,
    messageIndex: messageIndex.toString(),
  }
}

/** The L1 calls of a deposit. An extended viem client has them all. */
export interface DepositClient {
  account: { address: Hex }
  readContract(args: unknown): Promise<unknown>
  writeContract(args: unknown): Promise<Hex>
  waitForTransactionReceipt(args: { hash: Hex }): Promise<{
    status: string
    transactionHash: string
    logs: Log[]
  }>
}

/**
 * Approves the vault for `amount` and deposits it for `sponsor`. It refuses a vault that is not paired with
 * `ledger`, and a balance below `amount`.
 */
export async function depositForSponsor(
  l1: DepositClient,
  args: { vault: string; ledger: string; sponsor: string; amount: bigint },
): Promise<RelayDeposit> {
  const vault = args.vault as Hex
  const read = (functionName: "AZTEC" | "LEDGER") =>
    l1.readContract({ address: vault, abi: relayVaultFundingAbi, functionName }) as Promise<Hex>
  const [token, ledger] = await Promise.all([read("AZTEC"), read("LEDGER")])
  if (BigInt(ledger) !== BigInt(args.ledger)) {
    throw new Error(`vault ${args.vault} is paired with ledger ${ledger}, not ${args.ledger}`)
  }
  const balance = (await l1.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [l1.account.address],
  })) as bigint
  if (balance < args.amount) {
    throw new Error(
      `${l1.account.address} holds ${balance} of AZTEC ${token}, below ${args.amount}`,
    )
  }
  const mined = async (hash: Hex) => {
    const receipt = await l1.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`L1 transaction ${hash} failed`)
    return receipt
  }
  await mined(
    await l1.writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "approve",
      args: [vault, args.amount],
    }),
  )
  const receipt = await mined(
    await l1.writeContract({
      address: vault,
      abi: relayVaultFundingAbi,
      functionName: "deposit",
      args: [args.sponsor as Hex, args.amount],
    }),
  )
  return creditedDeposit(receipt, args.vault, args.sponsor)
}
