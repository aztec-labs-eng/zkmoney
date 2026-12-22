export type InlineResolveStatus = "resolving" | "found" | "not_found" | "not_upgraded" | "failed"

export interface InlineResolveResult {
  tag: string
  status: InlineResolveStatus
  address?: string
}
