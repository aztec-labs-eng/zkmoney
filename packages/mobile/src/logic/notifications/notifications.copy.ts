/** Words the app adds to the web's bell, for the requests the account's contacts sent it. */
export const copy = {
  /**
   * Proposed copy, pending review: an open request a contact sent, and their reminder of it. `who`
   * is the name the person gave them, else their @tag.
   */
  request: {
    title: "Asked for money",
    description: "{who} asked you for {amount}",
    noted: "{who} asked you for {amount} · {note}",
  },
  reminder: {
    title: "Reminder",
    description: "{who} sent a reminder for {amount}",
  },
}
