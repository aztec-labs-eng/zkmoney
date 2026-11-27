import type { PaylinkRowKind, PaylinkRowState } from "@obsidion/front-core/headless"
import copy from "./paylinkRow.copy"

/** A paylink row's name, by front-core's `PaylinkRowView.kind`. */
export const PAYLINK_ROW_TITLE = copy.kind satisfies Record<PaylinkRowKind, string>

/** A paylink row's status pill, by front-core's `PaylinkRowView.state`. */
export const PAYLINK_ROW_STATUS = copy.state satisfies Record<PaylinkRowState, string>
