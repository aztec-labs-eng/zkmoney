import { WalletError } from "@obsidion/core/errors"
import type { SimulatorClient } from "@obsidion/card/simulator"

/** One sandbox action: what the panel asks the provider simulator to do. */
export type SandboxAction =
  | { kind: "authorize"; cardId: string; cents: number; merchant?: string; mcc?: string }
  | { kind: "settle"; txnId: string; cents?: number }
  | { kind: "refund"; cardId: string; cents: number; txnId?: string }
  | { kind: "reverse"; txnId: string; cents?: number }
  | { kind: "attach"; cardId?: string }

/**
 * Runs a sandbox action. It is the panel's only write, and it only asks the simulator to create
 * provider events. It never builds a chain transaction, a Vault call or a balance: the Card
 * System books the events and moves the funds itself. A build with no simulator has no panel.
 */
export async function runSandbox(simulator: SimulatorClient | undefined, action: SandboxAction) {
  if (!simulator) throw new WalletError("card.notConfigured", "sandbox is off")
  switch (action.kind) {
    case "authorize":
      return simulator.authorize(action)
    case "settle":
      return simulator.settle(action)
    case "refund":
      return simulator.refund(action)
    case "reverse":
      return simulator.reverse(action)
    case "attach":
      return simulator.attach(action)
  }
}
