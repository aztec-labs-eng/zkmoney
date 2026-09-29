/** Local development can render drafts; hosted builds reject them before bundling. */
export const SHOW_DRAFTS: boolean = import.meta.env.DEV
