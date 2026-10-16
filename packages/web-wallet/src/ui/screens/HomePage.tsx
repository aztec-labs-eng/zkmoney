import type { ReactNode } from "react"
import { GradientText } from "@obsidion/web-ds"
import { PanelScrollArea } from "../PanelScrollArea"

export function HomePage({
  title = "Home",
  resetKey,
  children,
}: {
  title?: string
  resetKey?: string
  children: ReactNode
}) {
  return (
    <section className="ww-panel ww-home" data-view={resetKey} data-testid="home-page">
      <div className="ww-panel__head">
        <GradientText className="zkm-type-page-title">{title}</GradientText>
      </div>
      <PanelScrollArea innerClassName="ww-home__content" resetKey={resetKey}>
        {children}
      </PanelScrollArea>
    </section>
  )
}
