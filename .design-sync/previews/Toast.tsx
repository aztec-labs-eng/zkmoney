import { Toast } from "@obsidion/web-ds"

export const Success = () => <Toast kind="success" message="All set, sending now." onDismiss={() => {}} />

export const ErrorState = () => <Toast kind="error" message="Something went wrong!" />

export const Progress = () => (
  <Toast kind="progress" message="Keeping it private…" actionLabel="Open" onAction={() => {}} />
)
