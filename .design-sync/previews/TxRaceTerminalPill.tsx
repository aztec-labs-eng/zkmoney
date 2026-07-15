import { TxRaceTerminalPill } from "@obsidion/web-ds"

export const Cancelled = () => <TxRaceTerminalPill variant="minedAsReplacement" flow="send" />

export const WentThroughAnyway = () => (
  <TxRaceTerminalPill variant="minedAsOriginal" flow="send" onLinkClick={() => {}} />
)

export const BothFailed = () => <TxRaceTerminalPill variant="bothFailed" onLinkClick={() => {}} />

export const NetworkError = () => <TxRaceTerminalPill variant="submitRejected" onLinkClick={() => {}} />

export const CheckingOutcome = () => <TxRaceTerminalPill variant="nullifierConflict" />

export const StillPending = () => <TxRaceTerminalPill variant="stillPending" />
