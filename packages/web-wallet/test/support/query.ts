import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries } from "@obsidion/front-core"

/** A page's query factory over its own timers, always visible. */
export const testQuery = () => queries({ pace: createPace(), visible: memoryStore(true).readonly })
