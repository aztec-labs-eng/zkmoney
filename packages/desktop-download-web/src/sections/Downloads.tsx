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
} from "../lib/releases"
import { DEVICE_LABELS, PLATFORM_LABELS } from "../lib/platform"

type Build = { platform: PlatformKey; asset: Asset }

/** "Apple Silicon Macs (.dmg)" — the one shape every build on the page is named in. */
function buildLabel({ platform, asset }: Build): string {
  const device = DEVICE_LABELS[platform]
  return `${asset.label ? `${asset.label} ${device}` : device} (${asset.kind})`
}

function builds(platform: PlatformKey): Build[] {
  const alt = ALT_ASSETS[platform]
  return [{ platform, asset: ASSETS[platform] }, ...(alt ? [{ platform, asset: alt }] : [])]
}

/**
 * Every build but the one the button already serves. An unrecognized platform gets buttons for all
 * three, so the list then names all of them rather than guessing which one is the visitor's.
 */
function otherBuilds(detected: PlatformKey | null): Build[] {
  if (!detected) return PLATFORM_KEYS.flatMap(builds)
  return [
    ...builds(detected).slice(1),
    ...PLATFORM_KEYS.filter((k) => k !== detected).flatMap(builds),
  ]
}

export function Downloads({ detected }: { detected: PlatformKey | null }) {
  const version = useLatestVersion()
  const release = version ? `Version ${version}` : "Latest release"

  return (
    <section className="dlw-downloads">
      <div className="dlw-primary-stack">
        {(detected ? [detected] : PLATFORM_KEYS).map((platform) => (
          <a
            key={platform}
            className="dlw-primary zkm-type-card-title"
            href={downloadUrl(platform)}
          >
            Download for {PLATFORM_LABELS[platform]}
          </a>
        ))}
      </div>

      <ul className="dlw-facts zkm-type-body">
        <li>
          {detected
            ? `${release}, for ${buildLabel({ platform: detected, asset: ASSETS[detected] })}`
            : `${release}, on every build below`}
        </li>
        {otherBuilds(detected).map((build) => (
          <li key={build.asset.name}>
            <a className="dlw-link" href={assetUrl(build.asset)}>
              {buildLabel(build)}
            </a>
          </li>
        ))}
        <li>
          <a className="dlw-link" href={ALL_RELEASES_URL}>
            All versions and release notes on GitHub
          </a>
        </li>
      </ul>
    </section>
  )
}
