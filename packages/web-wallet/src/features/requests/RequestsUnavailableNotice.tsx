import { Icon } from "@obsidion/web-ds"

/** A request list is hidden while its source data cannot be read. */
export function RequestsUnavailableNotice({
  direction = "incoming",
}: {
  direction?: "incoming" | "outgoing" | "all"
}) {
  return (
    <p className="ww-requests-unavailable" role="status">
      <Icon name="information-line" size={16} />
      {direction === "incoming"
        ? "Requests sent to you can't be loaded right now. Trying again…"
        : direction === "outgoing"
        ? "Requests you've sent can't be loaded right now. Trying again…"
        : "Requests can't be loaded right now. Trying again…"}
    </p>
  )
}
