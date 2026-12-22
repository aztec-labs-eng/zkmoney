import type { ComponentPropsWithoutRef } from "react"

export function Section({ className, ...props }: ComponentPropsWithoutRef<"section">) {
  return <section className={className ? `zkm-section ${className}` : "zkm-section"} {...props} />
}
