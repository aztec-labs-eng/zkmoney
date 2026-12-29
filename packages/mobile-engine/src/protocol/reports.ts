/** A failure the person reports from the app, as the web wallet's Report button sends one. */

export interface ReportRequests {
  /**
   * Sends the failure whose `report` id is `failure` to zk.money's error reports, under `title`,
   * the words the app showed for it. The tap is the consent, whatever the analytics answer. Replies
   * whether the reports took it.
   */
  sendReport: { params: { failure: string; title: string }; result: boolean }
  /**
   * Reports to zk.money's error reports that the phone ended the page `losses` times in a row while
   * the account the phone kept opened, so the app stopped asking Face ID by itself. It carries no
   * account detail, and goes only once the person agreed to analytics, since nobody tapped Report.
   * Replies whether the reports took it.
   */
  reportPageLoss: { params: { losses: number }; result: boolean }
  /**
   * The failure whose `report` id is `failure` as text a development build copies: each error's
   * name, message and stack, down its causes. Sends nothing.
   */
  failureTrace: { params: { failure: string }; result: string }
  /**
   * Sends a screen of the app that crashed to zk.money's error reports, under `title`, the words
   * the app showed, with the error's `name` and `message`. The tap is the consent, as for
   * `sendReport`. Replies whether the reports took it.
   */
  reportCrash: { params: { title: string; name: string; message: string }; result: boolean }
  /**
   * Counts a sign-in whose passkey iOS refused before any sheet, as it has not verified the passkey
   * domain for the app: `login_failed` with the code `passkey_unverified`, by the `method` the
   * app asked with, and a report to zk.money's error reports once the person agreed to analytics.
   * Replies whether the reports took it.
   */
  reportPasskeyUnverified: { params: { method: LoginMethod }; result: boolean }
}

/** How a sign-in asked for its passkey: every passkey of the domain, or one remembered account's. */
export type LoginMethod = "chooser" | "pinned"
