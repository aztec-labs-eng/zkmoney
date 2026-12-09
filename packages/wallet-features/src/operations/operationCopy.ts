import type { ErrorCode } from "@obsidion/core/errors"
import type { OperationFailureCause, OperationRecord } from "@obsidion/front-core/headless"
import { errorCatalog } from "../errorCatalog"
import type { OperationFlow } from "./operations"
import copy from "./operation.copy"

interface FlowCopy {
  /**
   * Row title while it runs, before the summary ("Sending", "$25 to @alice"); also the working
   * beat's label while it runs as a child operation.
   */
  live: string
  /** Settled row title; none where no settled row is due. */
  settled?: string
  failed: string
  /** A transaction button's label while this runs: local proving is single-flight. */
  busy: string
  icon: string
  /** Who reports the ending: the panel off the operation, or the flow's own record's rows. */
  outcome: "operation" | "record"
  /** Row text for a failure the store recorded itself; `null` writes no row. */
  causes: Readonly<Record<OperationFailureCause, string | null>>
  /** Row text for a failure the flow threw. */
  thrown: string
  /** The whole row text, without the summary, for a thrown failure the flow names by its code. */
  describeFailure?: (code: ErrorCode | undefined) => string | undefined
}

/** `balanceKept`: the amount came out of the balance, so the user needs to hear it is still there. */
function failures(balanceKept: boolean): Pick<FlowCopy, "causes" | "thrown"> {
  const kept = balanceKept ? copy.failure.kept : ""
  return {
    causes: {
      interrupted: `${copy.failure.interrupted}${kept}`,
      dropped: `${copy.failure.dropped}${kept}`,
    },
    thrown: `${copy.failure.thrown}${kept}`,
  }
}

const { flows } = copy

export const OPERATION_COPY: Readonly<Record<OperationFlow, FlowCopy>> = {
  "send": {
    ...flows.send,
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "withdraw": {
    ...flows.withdraw,
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(true),
  },
  "savings": {
    ...flows.savings,
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(true),
  },
  "backup-move": {
    ...flows["backup-move"],
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(true),
  },
  "paylink-create": {
    ...flows["paylink-create"],
    icon: "link",
    outcome: "operation",
    ...failures(true),
  },
  "paylink-claim": {
    ...flows["paylink-claim"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
    describeFailure: (code) =>
      code === "paylink.windowNotOpen" || code === "paylink.windowClosed"
        ? errorCatalog[code].words
        : undefined,
  },
  "paylink-claim-l1": {
    ...flows["paylink-claim-l1"],
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
  },
  "paylink-reclaim": {
    ...flows["paylink-reclaim"],
    icon: "arrow.uturn.backward",
    outcome: "operation",
    ...failures(false),
  },
  "deposit": {
    ...flows.deposit,
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "request-link": {
    ...flows["request-link"],
    icon: "link",
    outcome: "operation",
    causes: {
      interrupted: copy.requestLink.interrupted,
      dropped: copy.requestLink.dropped,
    },
    thrown: copy.requestLink.thrown,
  },
  "pay-details": {
    ...flows["pay-details"],
    icon: "link",
    outcome: "operation",
    ...failures(false),
  },
  "split": {
    ...flows.split,
    icon: "link",
    outcome: "operation",
    ...failures(false),
  },
  "migration": {
    ...flows.migration,
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
  },
  // Only saved records carry this flow: a migration's arrival address, published before its burn.
  "migration-arrival": {
    ...flows["migration-arrival"],
    icon: "arrow.down.left",
    outcome: "operation",
    // It runs before the burn: nothing moved, and the move is offered again.
    causes: { interrupted: null, dropped: null },
    thrown: copy.migrationArrival,
    describeFailure: () => copy.migrationArrival,
  },
  "doubler-play": {
    ...flows["doubler-play"],
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "doubler-claim": {
    ...flows["doubler-claim"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Background: nothing lists it. It moves winnings someone else's settle left on a bet account.
  "doubler-sweep": {
    ...flows["doubler-sweep"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "doubler-open": {
    ...flows["doubler-open"],
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "doubler-withdraw-pot": {
    ...flows["doubler-withdraw-pot"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "doubler-settle": {
    ...flows["doubler-settle"],
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(false),
  },
  "doubler-expire": {
    ...flows["doubler-expire"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "doubler-withdraw": {
    ...flows["doubler-withdraw"],
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
}

export function flowCopy(flow: string): FlowCopy {
  return OPERATION_COPY[flow as OperationFlow] ?? OPERATION_COPY.send
}

/** A transaction button's label while another transaction proves, named after `current`. */
export function busyLabelOf(current: OperationRecord | undefined): string {
  return current ? flowCopy(current.flow).busy : copy.busy
}
