export interface ScreenAttemptInputs {
  attempt?: { readonly current: { unmounted(): void } | undefined }
  cancel?: () => void
}

export function openScreenAttempt(latest: () => ScreenAttemptInputs) {
  let command: AbortController | undefined
  return {
    begin(): AbortSignal {
      command?.abort()
      command = new AbortController()
      return command.signal
    },
    abort() {
      command?.abort()
    },
    start(signal: AbortSignal) {
      signal.addEventListener(
        "abort",
        () => {
          const { attempt, cancel } = latest()
          attempt?.current?.unmounted()
          cancel?.()
          command?.abort()
        },
        { once: true },
      )
    },
  }
}
