// The state of the one card action that runs at a time: a transfer, a withdrawal, a lock, a caps change. It changes
// only through `cardActionTransition`.

export type CardActionName =
  | "apply"
  | "setup"
  | "fund"
  | "withdraw"
  | "requestExit"
  | "closeExit"
  | "completeExit"
  | "caps"
  | "lock"
  | "unlock"
  | "replace"
  | "reveal"
  | "recover"

export type CardActionState =
  | { status: "idle" }
  | { status: "working"; name: CardActionName; step?: string }
  | { status: "done"; name: CardActionName }
  | { status: "failed"; name: CardActionName; error: unknown }

export type CardActionEvent =
  | { type: "start"; name: CardActionName }
  | { type: "step"; step: string }
  | { type: "finish" }
  | { type: "fail"; error: unknown }
  | { type: "reset" }

/** The state after `event`, or the same state when the event does not apply. */
export function cardActionTransition(
  state: CardActionState,
  event: CardActionEvent,
): CardActionState {
  switch (event.type) {
    case "start":
      return state.status === "working" ? state : { status: "working", name: event.name }
    case "step":
      return state.status === "working" ? { ...state, step: event.step } : state
    case "finish":
      return state.status === "working" ? { status: "done", name: state.name } : state
    case "fail":
      return state.status === "working"
        ? { status: "failed", name: state.name, error: event.error }
        : state
    case "reset":
      return { status: "idle" }
  }
}
