import { fmt } from "../../fmt"
import { offersClose, promptsLeft, type BackupMoveRow, type BackupScreen } from "./backupScreen"
import { failedLine, type StepLine } from "./addTracker"
import copy from "../../backupPasskey/screens/FinishScreen/FinishScreen.copy"

type Finish = Extract<BackupScreen, { id: "finish" }>

/** What a row the move works on says; none while it waits on the button, which says it. */
export type MoveRowLine = "confirming" | "preparing" | "working" | "linkExpiring"

/** One of step 4's rows, once the move's rows are read. */
export interface MoveRow {
  kind: BackupMoveRow["kind"]
  label: string
  state: "done" | "current" | "todo"
  line?: MoveRowLine
}

/** Step 4's list: the move's rows once they are read, else the add's four steps with its lines. */
export type FinishSteps =
  | { rows: MoveRow[]; warning?: string; relanding: boolean }
  | { rows?: undefined; line?: StepLine; prompt?: StepLine }

/** Which of A6, C7 and the working step the move shows, with what each needs. */
export type FinishSheet =
  /** C6, handed to the delayed sheet. */
  | { kind: "delayed" }
  /** A closed prompt or a pause holds the move until the user tries again. */
  | { kind: "held"; declined: boolean; steps: FinishSteps }
  | { kind: "approve"; left: number | "several"; steps: FinishSteps }
  /** The attempt's last read failed: the add's tracker shows it. */
  | { kind: "failed" }
  /** B10: the pay's approval moves it all, and the sheet may be closed. */
  | { kind: "automatic"; line?: StepLine }
  /** While an approval is still to come the sheet asks to stay open, and offers no Close. */
  | { kind: "working"; closes: boolean; left: number | "several"; steps: FinishSteps }

const rowLabel = (row: BackupMoveRow) =>
  row.kind !== "links"
    ? copy.rows[row.kind]
    : row.count === 1
    ? copy.rows.link
    : fmt(copy.rows.links, { count: row.count })

/** What holds the move: the attempt's failure first, as on the add's tracker, else a pause. */
const warningOf = ({ failure, paused }: Finish) =>
  failure ? failedLine(failure).detail : paused ? copy.paused.detail : undefined

/** The line of a row the move works on; none while it waits on the button, which says it. */
function rowLine(screen: Finish, row: BackupMoveRow): MoveRowLine | undefined {
  if (row.kind === "links" && screen.linkExpiring) return "linkExpiring"
  if (row.state === "confirming") return "confirming"
  if (row.state === "sending" || screen.busy || screen.approving) return "preparing"
  return screen.ask === "approve" ? undefined : "working"
}

/** Step 4 as the move's rows; while something holds the move, no row works. */
function moveRows(screen: Finish, rows: readonly BackupMoveRow[], held: boolean): MoveRow[] {
  return rows.map((row) => {
    const label = rowLabel(row)
    const { kind } = row
    if (row.state === "done" || row.state === "todo") return { kind, label, state: row.state }
    if (held)
      return {
        kind,
        label,
        state: "todo",
        ...(row.state === "confirming" && { line: "confirming" as const }),
      }
    const line = rowLine(screen, row)
    return { kind, label, state: "current", ...(line && { line }) }
  })
}

function finishSteps(screen: Finish, line?: StepLine, prompt?: StepLine): FinishSteps {
  const { rows, relanding } = screen.progress
  if (!rows) return { ...(line && { line }), ...(prompt && { prompt }) }
  const warning = warningOf(screen)
  return {
    rows: moveRows(screen, rows, warning !== undefined),
    ...(warning && { warning }),
    relanding: relanding === true,
  }
}

/** B10's line under Moving your money: the balances it moves, then the paylinks taken back. */
export function movingLine({ rows = [] }: Finish["progress"]): StepLine | undefined {
  const auto = copy.automatic
  const names = [
    ...new Set(
      rows.flatMap((row) =>
        row.kind === "links" ? [] : [row.kind === "funds" ? "main" : row.kind],
      ),
    ),
  ].map((kind) => auto[kind])
  const funds =
    names.length < 2
      ? names[0]
      : fmt(auto.and, {
          a: names.slice(1, -1).reduce<string>((a, b) => fmt(auto.list, { a, b }), names[0]!),
          b: names.at(-1)!,
        })
  const count = rows.find((row) => row.kind === "links")?.count ?? 0
  const links = count === 0 ? undefined : count === 1 ? auto.link : fmt(auto.links, { count })
  const detail = funds && links ? fmt(auto.moneyAndLinks, { money: funds, links }) : funds ?? links
  return detail ? { detail } : undefined
}

/** Which sheet step 4 shows: A6's last approvals, C7's closed prompt or a pause, or the work. */
export function finishSheet(screen: Finish): FinishSheet {
  if (screen.delay && !screen.ask) return { kind: "delayed" }
  if (screen.declined || screen.paused)
    return {
      kind: "held",
      declined: screen.declined,
      steps: finishSteps(
        screen,
        undefined,
        screen.paused ? { detail: copy.paused.detail, tone: "warning", failed: true } : undefined,
      ),
    }
  const left = promptsLeft(screen.progress)
  if (screen.ask === "approve" || screen.approving)
    return { kind: "approve", left, steps: finishSteps(screen) }
  if (screen.failure) return { kind: "failed" }
  const closes = offersClose(screen)
  if (closes && screen.progress.automatic && !screen.linkExpiring) {
    const line = movingLine(screen.progress)
    return { kind: "automatic", ...(line && { line }) }
  }
  return {
    kind: "working",
    closes,
    left,
    steps: finishSteps(screen, {
      detail: screen.linkExpiring ? copy.working.linkExpiring : copy.working.detail,
    }),
  }
}
