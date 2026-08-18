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

function PrimaryDownload({ platform, version }: { platform: PlatformKey; version: string | null }) {
  return (
    <div className="dlw-primary-group">
      <a className="dlw-primary" href={downloadUrl(platform)}>
        <span className="dlw-primary__label zkm-type-card-title">
          Download for {PLATFORM_LABELS[platform]}
        </span>
        <span className="dlw-primary__meta zkm-type-caption">
          {version ? `v${version}` : "latest release"} · {assetMeta(ASSETS[platform])}
        </span>
      </a>
      <AltLink platform={platform} className="dlw-primary-alt zkm-type-caption" />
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
              <AltLink platform={key} className="dlw-others__link zkm-type-caption" />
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
