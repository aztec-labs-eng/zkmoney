// Reducer for the Profile tab overlay navigation. Extracted from the route
// file so it can be imported cleanly by tests without dragging the Expo
// Router module graph along.

export type ProfileRoute = "root" | "account" | "security"
export type ProfileActiveSheet = "none" | "editTag"
export type ProfileSubmitState = { isSubmitting: boolean; errorMessage?: string }

export interface ProfileState {
  route: ProfileRoute
  activeSheet: ProfileActiveSheet
  editTagState: ProfileSubmitState
  recoveringSigningKey: boolean
  recoveryStatus: string
}

export type ProfileAction =
  | { type: "NAVIGATE"; to: ProfileRoute }
  | { type: "OPEN_SHEET"; kind: Exclude<ProfileActiveSheet, "none"> }
  | { type: "DISMISS_SHEET" }
  | { type: "TAG_SUBMIT_START" }
  | { type: "TAG_SUBMIT_ERROR"; message: string }
  | { type: "TAG_SUBMIT_SUCCESS" }
  | { type: "RECOVER_KEY_START" }
  | { type: "RECOVER_KEY_STATUS"; message: string }
  | { type: "RECOVER_KEY_DONE"; success: boolean }
  | { type: "RESET" }

export const INITIAL_PROFILE_STATE: ProfileState = {
  route: "root",
  activeSheet: "none",
  editTagState: { isSubmitting: false, errorMessage: undefined },
  recoveringSigningKey: false,
  recoveryStatus: "",
}

export function profileReducer(state: ProfileState, action: ProfileAction): ProfileState {
  switch (action.type) {
    case "NAVIGATE":
      return { ...state, route: action.to, activeSheet: "none" }
    case "OPEN_SHEET":
      return { ...state, activeSheet: action.kind }
    case "DISMISS_SHEET":
      return { ...state, activeSheet: "none" }
    case "TAG_SUBMIT_START":
      return { ...state, editTagState: { isSubmitting: true, errorMessage: undefined } }
    case "TAG_SUBMIT_ERROR":
      return { ...state, editTagState: { isSubmitting: false, errorMessage: action.message } }
    case "TAG_SUBMIT_SUCCESS":
      return {
        ...state,
        activeSheet: "none",
        editTagState: { isSubmitting: false, errorMessage: undefined },
      }
    case "RECOVER_KEY_START":
      if (state.recoveringSigningKey) return state
      return { ...state, recoveringSigningKey: true, recoveryStatus: "" }
    case "RECOVER_KEY_STATUS":
      return { ...state, recoveryStatus: action.message }
    case "RECOVER_KEY_DONE":
      return { ...state, recoveringSigningKey: false }
    case "RESET":
      return INITIAL_PROFILE_STATE
  }
}
