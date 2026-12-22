import { generate } from "random-words"

export const DRAWN_TAG_SHAPE = /^[a-z]{3,7}-[a-z]{3,7}$/

export function randomDrawnTag(): string {
  return generate({ exactly: 2, minLength: 3, maxLength: 7, join: "-" })
}
