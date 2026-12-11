// The page's thread probe in a real browser, for threads.browser.mjs, which calls it through
// `window.threadsLoad`.
import { threadsLoad } from "../../src/platform/threads"

Object.assign(window, { threadsLoad })
