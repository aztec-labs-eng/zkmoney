import { TopNavIconButton } from "./NavBars"

export interface BackButtonProps {
  label: string
  onClick: () => void
  testId?: string
}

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
