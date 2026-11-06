export interface SnowmanState {
  /** Pokes that have loosened the nose since it was last put back. */
  pokes: number
  nose: "on" | "falling" | "off" | "returning"
  reaction?: "wobble" | "shiver"
  /** Counts reactions, so each one restarts its animation. */
  beat: number
}

/** `settled`: the nose's fall or return animation ended. */
export type SnowmanEvent = "poke" | "settled" | "fix"

/** The poke that knocks the nose off. */
export const NOSE_POKES = 5

export const INITIAL_SNOWMAN: SnowmanState = { pokes: 0, nose: "on", beat: 0 }

export function snowman(state: SnowmanState, event: SnowmanEvent): SnowmanState {
  const react = (
    reaction: SnowmanState["reaction"],
    patch: Partial<SnowmanState> = {},
  ): SnowmanState => ({ ...state, ...patch, reaction, beat: state.beat + 1 })
  switch (event) {
    case "poke": {
      if (state.nose === "off") return react("shiver")
      if (state.nose !== "on") return state
      const pokes = state.pokes + 1
      return react("wobble", pokes === NOSE_POKES ? { nose: "falling" } : { pokes })
    }
    case "settled":
      if (state.nose === "falling") return { ...state, nose: "off" }
      return state.nose === "returning" ? react("wobble", { pokes: 0, nose: "on" }) : state
    case "fix":
      return state.nose === "off" ? { ...state, nose: "returning" } : state
  }
}
