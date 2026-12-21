import { TopNavIconButton } from "./NavBars"

export interface BackButtonProps {
  /** For screen readers, such as "Back" or "Back to Requests". */
  label: string
  onClick: () => void
  testId?: string
}

/** The back button before a page's title (Paper 17D8-1): the same disc as a sheet's back button. */
export function BackButton({ label, onClick, testId }: BackButtonProps) {
  return (
    <TopNavIconButton
      variant="sheet"
      icon="arrow-left"
      ariaLabel={label}
      onClick={onClick}
      testId={testId}
    />
  )
}
