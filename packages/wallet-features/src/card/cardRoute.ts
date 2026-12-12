/** What the shell needs of the card tab before it opens: its path and whether the profile has a Card System. */

/** The card tab's route. */
export const CARD_PATH = "/card"

/** The `cardProgram` feature of the config profile: the Card System and the Vault's constructor values. */
export interface CardProgramConfig {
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
  /** `"test"`: the Card System's test environment, whose dev routes stand in for the chain. */
  l2?: "test"
  /** The dev routes of the test environment. */
  simUrl?: string
}

/**
 * What a profile or a preview build names of the program. In test mode the Vault values may be
 * missing: the card tab reads them from the test environment when it opens.
 */
export type CardProgramRef = Pick<CardProgramConfig, "cardApiUrl" | "l2" | "simUrl"> &
  Partial<CardProgramConfig>

/** The test environment that a staging preview or a local page uses when its profile names no program. */
export const BUILT_IN_TEST_PROGRAM: CardProgramRef = {
  cardApiUrl: "https://card-api.dev.zk.money",
  simUrl: "https://card-sim.dev.zk.money",
  l2: "test",
}

/** A staging pull-request preview (`wallet-pr-<n>.staging.zk.money`) or a local page. Never a production host. */
export const isPreviewHost = (host: string | undefined): boolean =>
  host !== undefined &&
  (host === "localhost" || /^wallet-pr-[a-z0-9-]+\.staging\.zk\.money$/.test(host))

/** The page's host, where the platform has one. */
const pageHost = (): string | undefined =>
  (globalThis as { location?: { hostname?: string } }).location?.hostname

/**
 * The profile's Card System, or undefined where it names none. Cheap: no card code loads. A preview
 * host with no `cardProgram` gets the built-in test environment.
 */
export const cardProgramOf = (
  session: { page: { config: { features: { cardProgram?: CardProgramRef } } } },
  host: string | undefined = pageHost(),
): CardProgramRef | undefined =>
  session.page.config.features.cardProgram ??
  (isPreviewHost(host) ? BUILT_IN_TEST_PROGRAM : undefined)
