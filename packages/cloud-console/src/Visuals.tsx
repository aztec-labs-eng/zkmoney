import type { CSSProperties } from "react"

export function Icon({ name }: { name: "report" | "code" | "refresh" | "lock" | "copy" | "plus" }) {
  const paths = {
    report: "M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h5",
    code: "m8 7-5 5 5 5 m8-10 5 5-5 5 m-3-13-2 16",
    refresh: "M20 11a8 8 0 1 0-2 6 M20 4v7h-7",
    lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
    copy: "M8 8h13v13H8z M16 8V3H3v13h5",
    plus: "M12 5v14 M5 12h14",
  }
  return (
    <svg className="console-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}

export function contextTone(context: string | null | undefined) {
  if (context == null) return "neutral"
  let hash = 0
  for (const character of context) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) | 0
  return ["violet", "cyan", "pink", "mint"][(hash >>> 0) % 4]
}

export function stagger(index: number, step: number, maximum: number): CSSProperties {
  return { "--motion-delay": `${Math.min(index * step, maximum)}ms` } as CSSProperties
}
