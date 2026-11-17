import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ProbePage } from "../../src/core/registration/nameAvailability"
import { queries } from "../../src/engine/query"
import { memoryStore } from "../../src/engine/store"

/** A page's query factory over its own timers, always visible; its clock follows faked time. */
const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

/** A tag probe's page: a claim server at a fixed URL, and a tuple under `ensDomain`. */
export function probePage(ensDomain: string): ProbePage {
  const tuple = { ensDomain, rollupVersion: "1" } as OxideEnvTuple
  return {
    config: { accountServiceUrl: "https://account-service.test" },
    chain: {
      oxideTuple: testQuery()<[], OxideEnvTuple>("oxideTuple", { load: async () => tuple })(),
    },
    query: testQuery(),
  }
}
