import { expect, it } from "vitest"

import { DOC_VALUES } from "../../../../docs/src/metrics.ts"
import { FORWARDED_PROPS } from "../../src/routes/events.js"

it.each(["doc", "from_doc"])("forwards exactly the docs site's pages as %s", (key) => {
  const spec = FORWARDED_PROPS[key]
  expect(spec?.kind === "enum" ? [...spec.values].sort() : []).toEqual([...DOC_VALUES].sort())
})
