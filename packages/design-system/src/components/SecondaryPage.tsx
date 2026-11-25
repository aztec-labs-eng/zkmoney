import type { ReactNode } from "react"
import { PageHeader, type PageHeaderProps } from "./PageHeader"

export interface SecondaryPageProps {
  title: string
  /** The way back to the page it was reached from. */
  back: NonNullable<PageHeaderProps["back"]>
  /**
   * "form": one centered column at --page-form-width, for a page filled in top to bottom, as New
   * request and Send. "wide": the primary pages' --shell-content-width, for a page of several
   * actions, as Deposit and Withdraw.
   */
  width: "form" | "wide"
  /** At the far end of the title row, as Decline all. */
  trailing?: ReactNode
  className?: string
  testId?: string
  children: ReactNode
}

/** A page reached from another: its back button and title, then its content at one of two widths. */
export function SecondaryPage({
  title,
  back,
  width,
  trailing,
  className,
  testId,
  children,
}: SecondaryPageProps) {
  return (
    <div
      className={["zkm-secondary-page", "zkm-secondary-page--" + width, className]
        .filter(Boolean)
        .join(" ")}
      data-testid={testId}
    >
      <PageHeader title={title} back={back} trailing={trailing} />
      {children}
    </div>
  )
}
