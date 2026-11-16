import type { TagRefusal } from "@obsidion/front-core"

export default {
  empty: "Enter a tag",
  tooLong: "At most {max} characters",
  characters: "Letters, numbers and hyphens only",
  edgeHyphen: "No leading or trailing hyphen",
  innerUnderscore: "Underscores only at the start",
  doubleHyphen: "No double hyphen in the 3rd and 4th place",
} as const satisfies Record<TagRefusal, string>
