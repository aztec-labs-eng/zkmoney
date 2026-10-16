import type { ReactNode, RefObject } from "react"
import { ScrollArea } from "./ScrollArea"

interface PanelScrollAreaProps {
  children: ReactNode
  fixedHeader?: ReactNode
  innerClassName?: string
  scrollRef?: RefObject<HTMLDivElement | null>
  resetKey?: string
}

export function PanelScrollArea({
  children,
  fixedHeader,
  innerClassName,
  scrollRef,
  resetKey,
}: PanelScrollAreaProps) {
  const scroller = (
    <ScrollArea
      variant="panel"
      innerClassName={innerClassName}
      scrollRef={scrollRef}
      resetKey={resetKey}
    >
      {children}
    </ScrollArea>
  )
  return (
    <div className="ww-panel__surface">
      {fixedHeader ? (
        <>
          <div className="ww-panel__fixed">{fixedHeader}</div>
          <div className="ww-panel__scroll-region">{scroller}</div>
        </>
      ) : (
        scroller
      )}
    </div>
  )
}
