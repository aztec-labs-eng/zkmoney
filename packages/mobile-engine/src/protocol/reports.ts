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
}
