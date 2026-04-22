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
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "OPEN_SHEET", kind: "emailAuth" })
    expect(s1.activeSheet).toBe("emailAuth")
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

  it("EMAIL_SUBMIT_* parallels tag submit transitions", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "EMAIL_SUBMIT_START" })
    expect(s1.emailAuthState.isSubmitting).toBe(true)
    const s2 = apply(s1, { type: "EMAIL_SUBMIT_ERROR", message: "bad" })
    expect(s2.emailAuthState.errorMessage).toBe("bad")
    const s3 = apply(s2, { type: "EMAIL_SUBMIT_SUCCESS" })
    expect(s3.emailAuthState.isSubmitting).toBe(false)
    expect(s3.activeSheet).toBe("none")
  })

  it("RECOVER_KEY_START sets inflight; second START while inflight is a no-op", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "RECOVER_KEY_START" })
    expect(s1.recoveringSigningKey).toBe(true)
    const s2 = apply(s1, { type: "RECOVER_KEY_START" })
    expect(s2).toBe(s1)
  })

  it("RECOVER_KEY_STATUS streams status; RECOVER_KEY_DONE clears inflight", () => {
    const s1 = apply(INITIAL_PROFILE_STATE, { type: "RECOVER_KEY_START" })
    const s2 = apply(s1, { type: "RECOVER_KEY_STATUS", message: "Generating passkey..." })
    expect(s2.recoveryStatus).toBe("Generating passkey...")
    const s3 = apply(s2, { type: "RECOVER_KEY_DONE", success: true })
    expect(s3.recoveringSigningKey).toBe(false)
  })

  it("RESET returns to initial state", () => {
    const s1 = apply(
      INITIAL_PROFILE_STATE,
      { type: "NAVIGATE", to: "security" },
      { type: "RECOVER_KEY_START" },
    )
    const s2 = apply(s1, { type: "RESET" })
    expect(s2).toEqual(INITIAL_PROFILE_STATE)
  })
})
