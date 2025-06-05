export const AUTO_ADD_EMAIL_RECIPIENTS_KEY = "obsidion_auto_add_email_recipients"

export class UserPreferencesStorage {
  public static getAutoAddEmailRecipients(): boolean {
    const saved = localStorage.getItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    // Set default value in localStorage if it doesn't exist
    this.setAutoAddEmailRecipients(true)
    return true
  }

  public static setAutoAddEmailRecipients(value: boolean): void {
    localStorage.setItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY, JSON.stringify(value))
  }
}
