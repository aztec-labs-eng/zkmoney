/// <reference types="@storybook/react-native/metro-env" />
import type { Meta, Preview, StoryObj } from "@storybook/react-native"
import { createElement, type ComponentType } from "react"
import { SET_CURRENT_STORY } from "storybook/internal/core-events"
import { isExportStory, storyNameFromExport, toId } from "storybook/internal/csf"
import { addons, composeStory } from "storybook/preview-api"
import { Appearance } from "react-native"
import { palettes } from "@obsidion/mobile-ds"

/** The navigator's groups, in the order it lists them. Every story's title starts with one. */
export const groups = [
  "Foundations",
  "Buttons",
  "Avatars",
  "Status & Feedback",
  "Rows & Lists",
  "Navigation",
  "Payments",
  "Sheets & Modals",
  "Backgrounds",
]

const { color } = palettes[Appearance.getColorScheme() === "light" ? "light" : "dark"].flat

/**
 * The backgrounds a story can name in `parameters.backgrounds.default`, in the theme of the phone's
 * appearance when Storybook starts.
 */
export const backgrounds = [
  { name: "canvas", value: color.canvas },
  { name: "sheet", value: color.sheet },
]

/** One story, ready to draw outside Storybook's own view. */
export interface Variant {
  id: string
  name: string
  Story: ComponentType
  /** The story fills the screen (`layout: "fullscreen"`), so an overview draws it in a phone frame. */
  fullscreen: boolean
  background?: string
}

/** A component with its stories and the paragraphs of its doc. */
export interface Entry {
  title: string
  group: string
  name: string
  doc: string[]
  variants: Variant[]
}

const storyFiles = require.context("../../design/mobile", false, /\.stories\.tsx$/)
const docFiles = require.context("../../design/mobile/docs", false, /\.md$/)

/** How Storybook for React Native draws a story: its component, given its args. */
const annotations: Preview = {
  render: (args, { component, id }) => {
    if (!component) throw new Error(`${id} has no component to draw`)
    return createElement(component, args)
  },
}

let catalog: Entry[] | undefined

/** Every component with a story, in the navigator's order. */
export function components(): Entry[] {
  catalog ??= storyFiles.keys().map(load).sort(byNavigatorOrder)
  return catalog
}

function load(path: string): Entry {
  const { default: meta, ...stories } = storyFiles(path) as { default: Meta } & Record<
    string,
    StoryObj
  >
  const title = meta.title ?? path
  const name = title.split("/").at(-1) ?? title
  const variants = Object.entries(stories)
    .filter(([key]) => isExportStory(key, meta))
    .map(([key, story]): Variant => {
      const Story = composeStory(story, meta, annotations, {}, key)
      const background = Story.parameters.backgrounds?.default
      return {
        id: toId(title, storyNameFromExport(key)),
        name: story.name ?? storyNameFromExport(key),
        Story,
        fullscreen: Story.parameters.layout === "fullscreen",
        background: backgrounds.find((option) => option.name === background)?.value,
      }
    })
  return { title, group: title.split("/")[0], name, doc: doc(name), variants }
}

/** The doc's paragraphs, without its front matter. */
function doc(name: string): string[] {
  const path = `./${name}.md`
  if (!docFiles.keys().includes(path)) return []
  const text: string = docFiles(path)
  return text
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
}

/** `storySort` in preview.tsx: the groups in their order, then the components alphabetically. */
function byNavigatorOrder(a: Entry, b: Entry) {
  return (
    rank(a.group) - rank(b.group) ||
    a.group.localeCompare(b.group) ||
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "accent" })
  )
}

function rank(group: string) {
  const index = groups.indexOf(group)
  return index === -1 ? groups.length : index
}

/** An overview story, as the bar over a single story leads back to it. */
export interface Overview {
  id: string
  name: string
  /** The group it shows, or none when it shows every group. */
  group?: string
}

let lastOverview: Overview | undefined
let pendingFocus: string | undefined

/** Shows a story, as picking it in the navigator does. `focus` scrolls an overview to that component. */
export function open(storyId: string, focus?: string) {
  pendingFocus = focus
  addons.getChannel().emit(SET_CURRENT_STORY, { storyId })
}

/** The component the overview being opened should scroll to, once. */
export function takeFocus() {
  const focus = pendingFocus
  pendingFocus = undefined
  return focus
}

export function visit(overview: Overview) {
  lastOverview = overview
}

export function visited() {
  return lastOverview
}
