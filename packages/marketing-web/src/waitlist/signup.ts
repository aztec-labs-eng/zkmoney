/** The three waitlists, one per page. */
export type List = "app" | "card" | "beta"

/** One sign-up, as the page sends it. The Card list asks for the region its invites open by. */
export type Signup =
  | { list: "app" | "beta"; email: string }
  | { list: "card"; email: string; region: string }

/** Sign-ups are not stored yet: this sends nothing and resolves at once. */
export async function submitSignup(_signup: Signup): Promise<void> {}
