export const ProvingStage = {
  Simulating: "simulating",
  Witgen: "witgen",
  Proving: "proving",
  Mining: "mining",
} as const

export type ProvingStage = (typeof ProvingStage)[keyof typeof ProvingStage]

export type OriginalFlowKind =
  | "send"
  | "withdraw"
  | "paylink-create"
  | "paylink-claim"
  | "paylink-refund"

export type TxKind = OriginalFlowKind
