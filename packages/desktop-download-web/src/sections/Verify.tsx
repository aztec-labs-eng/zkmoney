import { sha256sumsUrl, type LatestState, type PlatformKey } from "../latest"
import { verifyCommand } from "../platform"

/**
 * Checksum verification is a Linux-only instruction: the macOS and Windows installers are
 * code-signed, so the OS verifies them on open. The section hides when the visitor is confidently
 * on macOS/Windows and shows for Linux and unrecognised platforms.
 */
export function Verify({ state, detected }: { state: LatestState; detected: PlatformKey | null }) {
  if (detected === "mac" || detected === "windows") return null
  const latest = state.status === "ready" ? state.latest : null
  const sumsUrl = latest ? sha256sumsUrl(latest) : null

  return (
    <section className="dlw-verify">
      <h2 className="dlw-verify__title zkm-type-title-sm">Verify your download (Linux)</h2>
      <p className="dlw-verify__intro zkm-type-body-sm">
        Download{" "}
        {sumsUrl ? (
          <a className="dlw-link" href={sumsUrl}>
            SHA256SUMS
          </a>
        ) : (
          <code>SHA256SUMS</code>
        )}{" "}
        — the fingerprint list published with the release — on zk.money's GitHub page. Put it into
        the same folder as the AppImage (usually Downloads). Then open a terminal and run:
      </p>
      <code className="dlw-commands__code">
        {"cd ~/Downloads\n"}
        {verifyCommand("linux", "")}
      </code>
      <p className="dlw-commands__hint zkm-type-caption">
        You should see the AppImage&rsquo;s name followed by <code>OK</code>.
      </p>
      <p className="dlw-verify__note zkm-type-caption">
        <strong>If it says FAILED, don&rsquo;t run the AppImage</strong> — delete it, then download
        the file again from this page. If the fresh copy still fails the check, don&rsquo;t run it —
        contact us through zk.money&rsquo;s official channels.
      </p>
    </section>
  )
}
