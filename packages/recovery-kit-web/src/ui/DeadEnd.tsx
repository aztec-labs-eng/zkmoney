import React from "react"
import { Callout, PrimaryGradientButton } from "@obsidion/web-ds"
import { useServices } from "../services/ServicesContext"

/**
 * Honest dead end: a clear explanation of why there is no self-service action, plus the
 * privacy-scrubbed diagnostics export to take elsewhere. Never renders a fake action.
 */
export function DeadEnd({
  title,
  context,
  children,
}: {
  title: string
  context: Record<string, unknown>
  children: React.ReactNode
}) {
  const { diagnostics } = useServices()
  return (
    <Callout
      tone="warning"
      title={title}
      action={
        <PrimaryGradientButton
          title="Export diagnostic bundle"
          buttonStyle="dark"
          onClick={() => diagnostics.exportBundle(context)}
        />
      }
    >
      {children}
    </Callout>
  )
}
