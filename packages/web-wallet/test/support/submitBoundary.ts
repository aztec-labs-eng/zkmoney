import { ProvingStage } from "@obsidion/core/types"
import { testWalletDbs } from "./fakeWalletDb"
import { testSession } from "./operations"

export interface WalletSendOptions {
  operationId?: string
  onTxHash?: (txHash: string, tx: { expiresAtMs: number }) => Promise<void>
}

export async function sendLikeTheWallet(
  options: WalletSendOptions,
  txHash: string,
  node: () => void,
  prepared?: unknown,
): Promise<void> {
  if (prepared !== undefined)
    await (options as { onPrepared?: (link: unknown) => Promise<void> }).onPrepared?.(prepared)
  await options.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
  await testSession().page.prover.turn(async ({ stage }) => {
    stage(ProvingStage.Mining, options.operationId ?? "", txHash)
    node()
  })
}

export function watchWalletDb() {
  const saved: (readonly [string, string])[] = []
  const refused: (readonly [string, string])[] = []
  const matches = (
    [key, value]: readonly [string, string],
    [part, text]: readonly [string, string],
  ) => key.includes(part) && value.includes(text)
  testWalletDbs().onApply = (_version, ops) => {
    const writes = ops.flatMap(([key, value]) => (value === null ? [] : [[key, value] as const]))
    if (writes.some((write) => refused.some((rule) => matches(write, rule))))
      throw new Error("quota exceeded")
    saved.push(...writes)
  }
  return {
    holds: (key: string, text: string) => saved.some((write) => matches(write, [key, text])),
    refuse(key: string, text: string) {
      refused.push([key, text])
    },
  }
}
