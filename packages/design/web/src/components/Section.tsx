import type { ComponentPropsWithoutRef } from "react"

/**
 * A page's section: a `SectionHeader` over its content, `--section-title-gap` apart, while the page
 * keeps `--section-gap` between its sections (Figma 2601:53463).
 */
export function Section({ className, ...props }: ComponentPropsWithoutRef<"section">) {
  return <section className={className ? `zkm-section ${className}` : "zkm-section"} {...props} />
}
