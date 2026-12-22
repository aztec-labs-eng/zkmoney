export type Placeholders<T extends string> = T extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Placeholders<Rest>
  : never

export type Vars<T extends string, V = string | number> = [Placeholders<T>] extends [never]
  ? []
  : [vars: Record<Placeholders<T>, V>]

export function fmt<T extends string>(template: T, ...[vars]: Vars<T>): string {
  if (!vars) return template
  const values = vars as Record<string, string | number>
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  )
}
