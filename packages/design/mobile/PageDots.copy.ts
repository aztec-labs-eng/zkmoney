export const copy = {
  /** What VoiceOver and TalkBack call the page control. */
  label: "Page",
  /** The page that shows, such as "Savings, 3 of 3". */
  value: (page: string, at: number, count: number) => `${page}, ${at} of ${count}`,
}
