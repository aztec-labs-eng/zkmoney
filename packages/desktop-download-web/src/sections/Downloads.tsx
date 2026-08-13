import {
  PLATFORM_KEYS,
  formatSize,
  type LatestState,
  type PlatformAsset,
  type PlatformKey,
} from "../latest"
import { PLATFORM_LABELS, kindLabel } from "../platform"

function meta(version: string, asset: PlatformAsset): string {
  return [version && `v${version}`, kindLabel(asset.kind), formatSize(asset.size)]
    .filter(Boolean)
    .join(" · ")
}

function PrimaryButton({
  platform,
  asset,
  version,
}: {
  platform: PlatformKey
  asset: PlatformAsset
  version: string
}) {
  return (
    <a className="dlw-primary" href={asset.url}>
      <span className="dlw-primary__label zkm-type-card-title">
        Download for {PLATFORM_LABELS[platform]}
      </span>
      <span className="dlw-primary__meta zkm-type-caption">{meta(version, asset)}</span>
    </a>
  )
}

export function Downloads({
  state,
  detected,
}: {
  state: LatestState
  detected: PlatformKey | null
}) {
  if (state.status === "loading") {
    return (
      <section className="dlw-downloads">
        <div className="dlw-card dlw-card--muted zkm-type-body">Looking up the latest release…</div>
      </section>
    )
  }

  // No index means no trustworthy installer URLs; say so rather than linking somewhere broken.
  if (state.status === "error") {
    return (
      <section className="dlw-downloads">
        <div className="dlw-card dlw-card--muted">
          <p className="zkm-type-card-title">Downloads are temporarily unavailable</p>
          <p className="dlw-card__body zkm-type-body-sm">
            We couldn&rsquo;t reach the release index. Please try again in a few minutes.
          </p>
        </div>
      </section>
    )
  }

  const { version, platforms } = state.latest
  const available = PLATFORM_KEYS.filter((key) => platforms[key])

  if (available.length === 0) {
    return (
      <section className="dlw-downloads">
        <div className="dlw-card dlw-card--muted">
          <p className="zkm-type-card-title">No builds published yet</p>
          <p className="dlw-card__body zkm-type-body-sm">Check back shortly.</p>
        </div>
      </section>
    )
  }

  const primary = detected && platforms[detected] ? detected : null
  const others = available.filter((key) => key !== primary)

  return (
    <section className="dlw-downloads">
      {primary ? (
        <PrimaryButton platform={primary} asset={platforms[primary]!} version={version} />
      ) : (
        // OS unknown (or no build for it): every platform is offered with equal weight.
        <div className="dlw-primary-stack">
          {available.map((key) => (
            <PrimaryButton key={key} platform={key} asset={platforms[key]!} version={version} />
          ))}
        </div>
      )}

      {primary && others.length > 0 && (
        <ul className="dlw-others">
          {others.map((key) => (
            <li key={key}>
              <a className="dlw-others__link zkm-type-body-sm" href={platforms[key]!.url}>
                {PLATFORM_LABELS[key]}
              </a>
              <span className="dlw-others__meta zkm-type-caption">
                {[kindLabel(platforms[key]!.kind), formatSize(platforms[key]!.size)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
