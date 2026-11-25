import { createElement, Fragment, type ReactNode } from "react"
import type { Vars } from "@obsidion/wallet-features/fmt"

export { fmt, type Placeholders } from "@obsidion/wallet-features/fmt"

/** `fmt` for placeholders filled with React nodes, such as a bold figure inside a sentence. */
export function fmtNodes<T extends string>(template: T, ...[vars]: Vars<T, ReactNode>): ReactNode {
  if (!vars) return template
  const values = vars as Record<string, ReactNode>
  const parts = template
    .split(/\{(\w+)\}/g)
    .map((part, i) => (i % 2 === 0 ? part : part in values ? values[part] : `{${part}}`))
  return createElement(Fragment, null, ...parts)
}
