import type copy from "./FestiveScene.copy"

type Line = keyof typeof copy.lines

export interface SnowmanState {
  /** Pokes since the nose was last put back. */
  pokes: number
  nose: "on" | "falling" | "off" | "returning"
  line?: Line
  reaction?: "wobble" | "shiver"
  /** Counts reactions, so each one restarts the reaction and the bubble. */
  beat: number
}

/** `settled`: the nose's fall or return animation ended. */
export type SnowmanEvent = "poke" | "settled" | "fix" | "hush"

const WARNINGS: Line[] = ["greet", "tickle", "careful", "loose"]
const NOSELESS: Line[] = ["missing", "sniff"]
/** The poke after the last warning knocks the nose off. */
export const NOSE_POKES = WARNINGS.length + 1

export const INITIAL_SNOWMAN: SnowmanState = { pokes: 0, nose: "on", beat: 0 }

export function snowman(state: SnowmanState, event: SnowmanEvent): SnowmanState {
  const react = (
    line: Line,
    reaction: SnowmanState["reaction"],
    patch: Partial<SnowmanState>,
  ): SnowmanState => ({ ...state, ...patch, line, reaction, beat: state.beat + 1 })
  switch (event) {
    case "poke": {
      const pokes = state.pokes + 1
      if (state.nose === "off") {
        return react(NOSELESS[(pokes - NOSE_POKES - 1) % NOSELESS.length], "shiver", { pokes })
      }
      if (state.nose !== "on") return state
      return pokes === NOSE_POKES
        ? react("lost", "wobble", { pokes, nose: "falling" })
        : react(WARNINGS[pokes - 1], "wobble", { pokes })
    }
    case "settled":
      if (state.nose === "falling") return { ...state, nose: "off" }
      return state.nose === "returning"
        ? react("thanks", "wobble", { pokes: 0, nose: "on" })
        : state
    case "fix":
      return state.nose === "off" ? { ...state, nose: "returning" } : state
    case "hush":
      return { ...state, line: undefined }
  }
}
