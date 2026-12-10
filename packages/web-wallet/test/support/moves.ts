import type { MoveRecord } from "@obsidion/front-core"

/** A move into Savings on the deployment's executor, its burn mined; `over` sets any field. */
export const moveRecord = (over: Partial<MoveRecord> = {}): MoveRecord =>
  ({
    id: "m1",
    holdingId: "fea-sky",
    rail: "executor",
    destination: `0x${"5d".repeat(20)}`,
    direction: "in",
    amount: 10n ** 18n,
    withdrawalLocalId: "w1",
    nonce: "0x02",
    recipientCommitment: "0x03",
    scanFrom: 0n,
    phase: "burned",
    startTime: 0,
    ...over,
  } as MoveRecord)

/** A Sky escrow move into Savings, made before the executor ran them; `over` sets any field. */
export const escrowMoveRecord = (over: Partial<MoveRecord> = {}): MoveRecord => {
  const { destination: _, ...move } = moveRecord() as MoveRecord & { destination?: string }
  return {
    ...move,
    rail: "skyEscrow",
    escrow: { factory: `0x${"fa".repeat(20)}`, address: `0x${"e1".repeat(20)}`, tip: 0n },
    ...over,
  } as MoveRecord
}
