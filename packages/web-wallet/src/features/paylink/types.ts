import type { LinkView } from "@obsidion/front-core"

export type CreateStage = "building" | "proving" | "submitting"

/** A link with the URL this wallet shares it at. */
export interface PaymentLink extends LinkView {
  url: string
}
