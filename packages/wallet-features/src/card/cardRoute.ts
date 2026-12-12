/** What the shell needs of the card tab before it opens: its path and whether the profile has a Card System. */

/** The card tab's route. */
export const CARD_PATH = "/card"

/** The `cardProgram` feature of the config profile: the Card System and the Vault's constructor values. */
export interface CardProgramVersion {
  registry: string
  settlementAccount: string
  /** Base units of the token. */
  rateCap: string
  /** Seconds. */
  userChangeDelay: number
  /** Seconds. */
  exitDelay: number
  perTxnCap: string
  perDayCap: string
}

export interface CardProgramConfig {
  /** Earlier program versions, newest first; the values below are the current one. */
  previous?: readonly CardProgramVersion[]
  cardApiUrl: string
  registry: string
  settlementAccount: string
  operatorAccount: string
  /** Base units of the token. */
  rateCap: string
  /** Seconds. */
  userChangeDelay: number
  /** Seconds. */
  exitDelay: number
  /** Base units of the token. */
  perTxnCap: string
  perDayCap: string
}

/** The profile's Card System, or undefined where it names none. Cheap: no card code loads. */
export const cardProgramOf = (session: {
  page: { config: { features: { cardProgram?: CardProgramConfig } } }
}): CardProgramConfig | undefined => session.page.config.features.cardProgram
