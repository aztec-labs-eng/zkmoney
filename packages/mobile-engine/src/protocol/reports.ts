/** A failure the person reports from the app, as the web wallet's Report button sends one. */

export interface ReportRequests {
  /**
   * Sends the failure whose `report` id is `failure` to zk.money's error reports, under `title`,
   * the words the app showed for it. The tap is the consent, whatever the analytics answer. Replies
   * whether the reports took it.
   */
  sendReport: { params: { failure: string; title: string }; result: boolean }
}
