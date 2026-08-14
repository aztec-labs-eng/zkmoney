import {
  ALL_RELEASES_URL,
  ASSETS,
  PLATFORM_KEYS,
  downloadUrl,
  useLatestVersion,
  type PlatformKey,
} from "../releases"
import { PLATFORM_LABELS } from "../platform"

function PrimaryButton({ platform, version }: { platform: PlatformKey; version: string | null }) {
  return (
    <a className="dlw-primary" href={downloadUrl(platform)}>
      <span className="dlw-primary__label zkm-type-card-title">
        Download for {PLATFORM_LABELS[platform]}
      </span>
      <span className="dlw-primary__meta zkm-type-caption">
        {version ? `v${version}` : "latest release"} · {ASSETS[platform].kind}
      </span>
    </a>
  )
}

export function Downloads({ detected }: { detected: PlatformKey | null }) {
  const others = PLATFORM_KEYS.filter((key) => key !== detected)
  const version = useLatestVersion()

  return (
    <section className="dlw-downloads">
      {detected ? (
        <PrimaryButton platform={detected} version={version} />
      ) : (
        // OS unknown: every platform is offered with equal weight.
        <div className="dlw-primary-stack">
          {PLATFORM_KEYS.map((key) => (
            <PrimaryButton key={key} platform={key} version={version} />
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
              <span className="dlw-others__meta zkm-type-caption">{ASSETS[key].kind}</span>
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
