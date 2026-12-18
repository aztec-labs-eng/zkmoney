import shared from "../../../design-system/src/notFound/notFound.copy"

/** The page an unknown path serves (/not-found.html). `copy.ts` serves it to `{{notFound.*}}`. */
export default {
  ...shared,
  title: "Page not found | zk.money",
  back: "Back to zk.money",
} as const
