/** The general list, plus the three campaign lists. */
export type List = "general" | "app" | "card" | "beta"

/** One sign-up, as the page sends it. The Card list asks for the region its invites open by. */
export type Signup =
  | {
      list: "general"
      email: string
      interests: string[]
      /** Optional follow-up answers, keyed by interest. New features holds free text. */
      answers?: { app?: string; card?: string; beta?: string }
    }
  | { list: "app" | "beta"; email: string }
  | { list: "card"; email: string; region: string }

/** Sign-ups are not stored yet: this sends nothing and resolves at once. */
export async function submitSignup(_signup: Signup): Promise<void> {}
