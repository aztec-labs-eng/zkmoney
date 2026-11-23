// @vitest-environment node
/** Every relay a committed OHTTP pin names has a display label in the relay copy. */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { parseOhttpPin } from "@obsidion/config-client"
import { OHTTP_PIN_DIR } from "../../../bakedConfigProfile"
import copy from "../../../src/ui/relay.copy"

it("every relay a committed pin names has a display label", () => {
  const files = existsSync(OHTTP_PIN_DIR)
    ? readdirSync(OHTTP_PIN_DIR).filter((f) => f.endsWith(".json"))
    : []
  const names = files.flatMap((f) =>
    parseOhttpPin(JSON.parse(readFileSync(join(OHTTP_PIN_DIR, f), "utf8"))).relays.map(
      (r) => r.name,
    ),
  )
  expect(names.filter((name) => copy.labels[name] === undefined)).toEqual([])
})
