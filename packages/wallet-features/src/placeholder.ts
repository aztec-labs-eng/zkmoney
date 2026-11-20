// tsc and the Hermes check need a source file until the first domain moves in. Delete this then.
// Its type import makes typecheck read front-core's ./headless source, as a Selector's would.
import type { ReadonlyStore } from "@obsidion/front-core/headless"

export type Placeholder = ReadonlyStore<never>
