/**
 * What a screen's attempt reads of the latest render: the passkey attempt its command runs as, where
 * the screen holds one, and the cancel of the ceremony gate it holds.
 */
export interface ScreenAttemptInputs {
  attempt?: { readonly current: { unmounted(): void } | undefined }
  cancel?: () => void
}

/**
 * The command a screen runs, per showing (useScreenFlow). `begin` hands a new command its signal and
 * aborts the one before. The showing's end marks the held passkey attempt unmounted, cancels the
 * screen's gate and aborts the command: nothing commits for a screen that is gone.
 */
export function openScreenAttempt(latest: () => ScreenAttemptInputs) {
  let command: AbortController | undefined
  return {
    begin(): AbortSignal {
      command?.abort()
      command = new AbortController()
      return command.signal
    },
    /** The user's cancel: the running command stops. */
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
