const DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }
const UTC_DATE = new Intl.DateTimeFormat("en-US", { ...DAY, timeZone: "UTC" })
const LOCAL_DATE = new Intl.DateTimeFormat("en-US", DAY)

function format(formatter: Intl.DateTimeFormat, iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatter.format(date)
}

export const formatUtcDate = (iso: string) => format(UTC_DATE, iso)
export const formatLocalDate = (iso: string) => format(LOCAL_DATE, iso)
/** `Nov 30, 2026` for Unix `seconds`, in the device's time zone. */
export const formatLocalDay = (seconds: number) =>
  formatLocalDate(new Date(seconds * 1000).toISOString())

const LOCAL_TIME = new Intl.DateTimeFormat("en-US", {
  ...DAY,
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
})
/** `Nov 30, 2026, 6:00 PM GMT+1` for Unix `seconds`, in the device's time zone. */
export const formatLocalTime = (seconds: number) =>
  format(LOCAL_TIME, new Date(seconds * 1000).toISOString())
