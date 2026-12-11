/**
 * Whether this build has a Card System deployment to talk to (`VITE_CARD_CONFIG`, JSON). The shell shows the Card tab
 * only then. This file holds nothing else, so the shell does not load the card code to ask.
 */
export const cardTabEnabled = Boolean(import.meta.env.VITE_CARD_CONFIG)
