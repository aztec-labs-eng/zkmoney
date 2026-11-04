import { Icon } from "@obsidion/web-ds"
import copy from "./TorEndpointsNote.copy"

/** A note line in the endpoint editor's style. */
export function EndpointNote({ text, testId }: { text: string; testId?: string }) {
  return (
    <p className="ww-endpoints__note" data-testid={testId}>
      <Icon name="info-circle" size={14} color="var(--text-secondary)" />
      <span>{text}</span>
    </p>
  )
}

/** What zk.money Desktop's Tor setting covers, above the endpoint fields. */
export function TorEndpointsNote({ torOn }: { torOn: boolean }) {
  return (
    <div className="ww-endpoints__field" data-testid="endpoints-tor-note">
      <EndpointNote text={torOn ? copy.on : copy.off} />
      <EndpointNote text={copy.outside} />
    </div>
  )
}
