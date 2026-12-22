import type { PaylinkRowKind, PaylinkRowState } from "@obsidion/front-core/headless"
import copy from "./paylinkRow.copy"

export const PAYLINK_ROW_TITLE = copy.kind satisfies Record<PaylinkRowKind, string>

export const PAYLINK_ROW_STATUS = copy.state satisfies Record<PaylinkRowState, string>
