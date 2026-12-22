import type { ConversionKind, ExecutorHolding, MultiStepExecutor } from "@obsidion/core/oxide"
import { WalletError } from "@obsidion/core/errors"
import type { Step } from "@obsidion/l1-contracts/multi_step/index.js"
import { BaseError, erc20Abi, keccak256, numberToHex, slice } from "viem"
import type { PublicClient } from "viem"
import { findBalanceOfSlot, mappingSlot } from "../tip/balanceSlot.js"
import type { HoldingDeployment } from "./holdingDeployment.js"

export type MoveDirection = "in" | "out"

export type ConversionClient = Pick<PublicClient, "readContract" | "getBlock" | "simulateBlocks">

export interface ConversionQuote {
  out: bigint
  fee: bigint
  minOut: bigint
}

export interface BoundConversion {
  steps(direction: MoveDirection, minOut: bigint): Step[]
  quote(direction: MoveDirection, amount: bigint): Promise<ConversionQuote>
}

export const atPar = async (
  _direction: MoveDirection,
  amount: bigint,
): Promise<ConversionQuote> => ({
  out: amount,
  fee: 0n,
  minOut: amount,
})

export interface ConversionAdapter {
  readonly kind: ConversionKind
  bind(
    client: ConversionClient,
    deployment: HoldingDeployment,
    executor: MultiStepExecutor,
  ): Promise<BoundConversion>
}

export type ConversionAdapters = Partial<Record<ConversionKind, ConversionAdapter>>

export const conversionAdapters = (...adapters: ConversionAdapter[]): ConversionAdapters =>
  Object.fromEntries(adapters.map((adapter) => [adapter.kind, adapter]))

export async function bindConversion(
  conversions: ConversionAdapters,
  client: ConversionClient,
  holding: ExecutorHolding,
  deployment: HoldingDeployment,
): Promise<BoundConversion> {
  const adapter = conversions[holding.conversion]
  if (!adapter) {
    throw new WalletError(
      "holding.unsupported",
      `${holding.id}: conversion ${holding.conversion} has no route`,
    )
  }
  return adapter.bind(client, deployment, holding.executor)
}

const QUOTE_RECIPIENT = slice(
  keccak256(new TextEncoder().encode("obsidion.vault-move.step-quote-recipient")),
  12,
)

export async function quoteStep(
  client: Pick<PublicClient, "readContract" | "simulateBlocks">,
  step: Step,
  amount: bigint,
): Promise<bigint> {
  const balanceOfSlot = await findBalanceOfSlot(client, step.in)
  const held = {
    to: step.out,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [QUOTE_RECIPIENT],
  } as const
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          {
            address: step.in,
            stateDiff: [
              {
                slot: mappingSlot(step.adapter, balanceOfSlot),
                value: numberToHex(amount, { size: 32 }),
              },
            ],
          },
        ],
        calls: [
          held,
          { to: step.adapter, data: step.encode({ amount, recipient: QUOTE_RECIPIENT }) },
          held,
        ],
      },
    ],
  })
  const [before, run, after] = block?.calls ?? []
  const failed = [before, run, after].find((call) => call?.status !== "success")
  if (failed || before?.status !== "success" || after?.status !== "success") {
    const error = failed?.status === "failure" ? failed.error : undefined
    const reason = error instanceof BaseError ? error.shortMessage : error?.message ?? "no call"
    throw new WalletError("move.routeUnread", `${step.fn} reverts: ${reason}`, { cause: error })
  }
  return (after.result as bigint) - (before.result as bigint)
}
