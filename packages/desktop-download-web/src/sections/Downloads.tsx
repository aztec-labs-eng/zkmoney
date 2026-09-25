import {
  ALL_RELEASES_URL,
  ALT_ASSETS,
  ASSETS,
  PLATFORM_KEYS,
  assetUrl,
  downloadUrl,
  useLatestVersion,
  type Asset,
  type PlatformKey,
} from "../releases"
import { PLATFORM_LABELS } from "../platform"

function assetMeta(asset: Asset): string {
  return asset.label ? `${asset.kind} · ${asset.label}` : asset.kind
}

/** The platform's second build, where one exists — currently the Intel Mac installer. */
function AltLink({ platform, className }: { platform: PlatformKey; className: string }) {
  const alt = ALT_ASSETS[platform]
  if (!alt) return null
  return (
    <a className={className} href={assetUrl(alt)}>
      {alt.label} build
    </a>
  )
}

/**
 * The button says what it does; the version, the file and the second build are one quiet line
 * beneath it, where they can be read rather than competing with the label.
 */
function PrimaryDownload({ platform, version }: { platform: PlatformKey; version: string | null }) {
  const alt = ALT_ASSETS[platform]
  return (
    <div className="dlw-primary-group">
      <a className="dlw-primary zkm-type-card-title" href={downloadUrl(platform)}>
        Download for {PLATFORM_LABELS[platform]}
      </a>
      <p className="dlw-primary__meta zkm-type-caption">
        {version ? `v${version}` : "Latest release"} · {assetMeta(ASSETS[platform])}
        {alt ? (
          <>
            {" · "}
            <AltLink platform={platform} className="dlw-link" />
          </>
        ) : null}
      </p>
    </div>
  )
}

export function Downloads({ detected }: { detected: PlatformKey | null }) {
  const others = PLATFORM_KEYS.filter((key) => key !== detected)
  const version = useLatestVersion()

  return (
    <section className="dlw-downloads">
      {detected ? (
        <PrimaryDownload platform={detected} version={version} />
      ) : (
        // OS unknown: every platform is offered with equal weight.
        <div className="dlw-primary-stack">
          {PLATFORM_KEYS.map((key) => (
            <PrimaryDownload key={key} platform={key} version={version} />
          ))}
        </div>
      )}

      {detected && (
        <ul className="dlw-others">
          {others.map((key) => (
            <li key={key}>
              <a className="dlw-others__link zkm-type-body-sm" href={downloadUrl(key)}>
                {PLATFORM_LABELS[key]}
              </a>
              <span className="dlw-others__meta zkm-type-caption">{assetMeta(ASSETS[key])}</span>
              <AltLink platform={key} className="dlw-link zkm-type-caption" />
            </li>
          ))}
        </ul>
      )}

      <p className="dlw-releases-link zkm-type-caption">
        <a className="dlw-link" href={ALL_RELEASES_URL}>
          All versions and release notes on GitHub
        </a>
      </p>
    </section>
  )
}
