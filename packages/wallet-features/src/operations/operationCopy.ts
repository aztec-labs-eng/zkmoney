import type { ErrorCode } from "@obsidion/core/errors"
import type { OperationFailureCause, OperationRecord } from "@obsidion/front-core/headless"
import { errorCatalog } from "../errorCatalog"
import type { OperationFlow } from "./operations"
import copy from "./operation.copy"

interface FlowCopy {
  live: string
  settled?: string
  failed: string
  busy: string
  icon: string
  outcome: "operation" | "record"
  causes: Readonly<Record<OperationFailureCause, string | null>>
  thrown: string
  describeFailure?: (code: ErrorCode | undefined) => string | undefined
}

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
  "old-version-withdraw": {
    ...flows["old-version-withdraw"],
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
  },
  "deposit-refund": {
    ...flows["deposit-refund"],
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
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
  "split-update": {
    ...flows["split-update"],
    icon: "link",
    outcome: "operation",
    ...failures(false),
  },
  "split-cancel": {
    ...flows["split-cancel"],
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
  "migration-arrival": {
    ...flows["migration-arrival"],
    icon: "arrow.down.left",
    outcome: "operation",
    causes: { interrupted: null, dropped: null },
    thrown: copy.migrationArrival,
    describeFailure: () => copy.migrationArrival,
  },
}

export function flowCopy(flow: string): FlowCopy {
  return OPERATION_COPY[flow as OperationFlow] ?? OPERATION_COPY.send
}

export function busyLabelOf(current: OperationRecord | undefined): string {
  return current ? flowCopy(current.flow).busy : copy.busy
}
