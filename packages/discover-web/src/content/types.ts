export type SiteMode = "prelaunch" | "invite" | "live"

export interface Cta {
  label: string
  /** Absolute URL or in-page anchor (#chapter-id). */
  href: string
  external?: boolean
}

export interface ModeContent {
  /** One-line availability statement shown near CTAs. Must stay implementation-true. */
  availability: string
  primary: Cta
  secondary?: Cta
  /** Campaign motif toggle. No campaign exists in the repo today; keep false until one ships. */
  showCampaignMotif: boolean
}

export type FeatureStatus = "live" | "coming-soon"

export interface FeatureEntry {
  id: string
  title: string
  body: string
  status: FeatureStatus
  /** Chapter anchor that gives this feature its interactive moment. */
  chapterId: string
}

export interface TechnicalNote {
  title: string
  body: string[]
}

export interface ChapterContent {
  id: string
  /** Short label for the chapter indicator. */
  nav: string
  /** Small eyebrow line above the heading. */
  kicker?: string
  heading: string
  paragraphs: string[]
  /** Extra copy beats revealed later in the chapter's scroll range. */
  beats?: string[]
  /** Optional progressive-disclosure technical layer. */
  detail?: TechnicalNote
  /** Plain-language description of the visual scene for screen readers. */
  sceneDescription: string
  /** Scroll length in viewport-heights (>= 1). */
  length: number
}

export interface ClaimReview {
  claim: string
  status: "verified" | "needs-human-review"
  source: string
  note?: string
}
