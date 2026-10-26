import { generate } from "random-words"

/** The shape every drawn tag has. */
export const DRAWN_TAG_SHAPE = /^[a-z]{3,7}-[a-z]{3,7}$/

/** A random `<word>-<word>` tag. */
export function randomDrawnTag(): string {
  return generate({ exactly: 2, minLength: 3, maxLength: 7, join: "-" })
}
