import {
  ENCLAVE_SOURCES,
  type EnclaveSources,
  type ImageRow,
  portalsOf,
  useEnclaveImages,
} from "./enclaveImages"

function ImageLinks({ row, sources }: { row: ImageRow; sources: EnclaveSources }) {
  if (!row.eifSha256) return <span className="dlw-images__muted">Not on the public list</span>
  const base = `${sources.imagesUrl}/${row.eifSha256}`
  return (
    <>
      <a href={`${base}/oxide-tee.eif`}>oxide-tee.eif</a>
      {" · "}
      <a href={`${base}/measurements.json`}>measurements.json</a>
      <div className="dlw-images__hash">
        SHA-256 <code>{row.eifSha256}</code>
      </div>
    </>
  )
}

/**
 * The live table of enclave images, rendered by src/theme/MDXComponents.tsx in place of the page's
 * `data-enclave-images` placeholder. It reads the wallet's pinned portal, oxide's manifest and
 * oxide's public image list in the browser, so it is current without a docs rebuild. Each row
 * shows the deployment's `TeeRegistry`, where step 6 registers an enclave.
 */
export function EnclaveImages() {
  const sources = ENCLAVE_SOURCES
  const state = useEnclaveImages(sources)

  if (state.status === "loading") return <p className="dlw-images__muted">Loading the enclave images…</p>
  if (state.status === "error") {
    return (
      <p className="dlw-images__muted">
        The enclave images did not load. The raw list is at <a href={`${sources.imagesUrl}/`}>{sources.imagesUrl}/</a>.
      </p>
    )
  }

  return (
    <div className="dlw-images">
      <p className="dlw-images__muted">
        Network: {sources.network}. Source: <a href={`${sources.imagesUrl}/`}>{sources.imagesUrl}/</a>
      </p>
      <table>
        <thead>
          <tr>
            <th>Deployment</th>
            {/* Proposed copy, pending review. */}
            <th>Portals</th>
            {/* Proposed copy, pending review. */}
            <th>TeeRegistry</th>
            <th>PCR0</th>
            <th>Image</th>
          </tr>
        </thead>
        <tbody>
          {state.rows.map((row) => (
            <tr key={row.deployment.portal}>
              <td>
                {row.deployment.label}
                {row.current ? <span className="dlw-doc-draft">Current</span> : null}
              </td>
              <td>
                {portalsOf(row.deployment).map((portal) => (
                  <div key={portal}>
                    <code>{portal}</code>
                  </div>
                ))}
              </td>
              <td>
                {row.deployment.teeRegistry ? <code>{row.deployment.teeRegistry}</code> : null}
              </td>
              <td>
                <code>{row.pcr0}</code>
              </td>
              <td>
                <ImageLinks row={row} sources={sources} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
