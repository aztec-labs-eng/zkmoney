import type { ReactNode } from "react"
import { PageHeader, type PageHeaderProps } from "./PageHeader"

export interface SecondaryPageProps {
  title: string
  back: NonNullable<PageHeaderProps["back"]>
  width: "form" | "wide"
  trailing?: ReactNode
  className?: string
  testId?: string
  children: ReactNode
}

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
      <div className="zkm-secondary-page__body">{children}</div>
    </div>
  )
}
