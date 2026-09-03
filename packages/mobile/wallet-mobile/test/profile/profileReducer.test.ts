import { describe, expect, it } from "vitest"
import {
  INITIAL_PROFILE_STATE,
  profileReducer,
  type ProfileAction,
  type ProfileState,
} from "../../src/profile/profileReducer"

function apply(state: ProfileState, ...actions: ProfileAction[]): ProfileState {
  return actions.reduce(profileReducer, state)
}

describe("profileReducer", () => {
  it("starts at the root with no active sheet", () => {
    expect(INITIAL_PROFILE_STATE.route).toBe("root")
    expect(INITIAL_PROFILE_STATE.activeSheet).toBe("none")
  })

  it("NAVIGATE sets the route and closes any open sheet (defensive)", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "OPEN_SHEET", kind: "editTag" })
    const s2 = apply(s1, { type: "NAVIGATE", to: "account" })
    expect(s2.route).toBe("account")
    expect(s2.activeSheet).toBe("none")
  })

  it("OPEN_SHEET sets activeSheet; DISMISS_SHEET clears it", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "OPEN_SHEET", kind: "editTag" })
    expect(s1.activeSheet).toBe("editTag")
    const s2 = apply(s1, { type: "DISMISS_SHEET" })
    expect(s2.activeSheet).toBe("none")
  })

  it("TAG_SUBMIT_* transitions through inflight -> success", () => {
    const s0 = apply(INITIAL_PROFILE_STATE, { type: "OPEN_SHEET", kind: "editTag" })
    const s1 = apply(s0, { type: "TAG_SUBMIT_START" })
    expect(s1.editTagState.isSubmitting).toBe(true)
    const s2 = apply(s1, { type: "TAG_SUBMIT_SUCCESS" })
    expect(s2.editTagState.isSubmitting).toBe(false)
    expect(s2.activeSheet).toBe("none")
  })

  it("TAG_SUBMIT_ERROR captures message and clears inflight", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "TAG_SUBMIT_START" })
    const s2 = apply(s1, { type: "TAG_SUBMIT_ERROR", message: "That tag is taken" })
    expect(s2.editTagState.isSubmitting).toBe(false)
    expect(s2.editTagState.errorMessage).toBe("That tag is taken")
  })

  it("RESET returns to initial state", () => {
    const s1 = apply(
      INITIAL_PROFILE_STATE,
      { type: "NAVIGATE", to: "security" },
      { type: "TAG_SUBMIT_START" },
    )
    const s2 = apply(s1, { type: "RESET" })
    expect(s2).toEqual(INITIAL_PROFILE_STATE)
  })
})
