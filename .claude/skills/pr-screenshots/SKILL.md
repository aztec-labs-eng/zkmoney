---
name: pr-screenshots
description: Capture before and after screenshots of the web wallet and show them in a PR description. Use when a PR changes what a person sees in the wallet, when someone asks for screenshots in a PR, or to attach any other image, such as a diagram, to a PR description.
---

# Screenshots in a PR description

Take the "before" screenshots before you edit the code, and the "after" screenshots on the last commit. Use the same routes, states and viewports for both. Use `402x879` for a phone and `1280x832` for a desktop, as `CLAUDE.md` does. `402x879` is the size of the Figma phone frames.

Write the screenshots to a new folder outside the repository, for example your session scratchpad. Set `SCRATCH` to that folder in each command, because a shell variable is lost between Bash calls. In a new worktree, run `pnpm bootstrap` from the repository root before the first capture.

This skill needs no sandbox. To show a flow that the demo fixtures cannot simulate, start the full stack with the `run` skill.

## If you already committed the change

Put the base code back for the "before" screenshots. Commit each uncommitted edit before you start, because `git restore` deletes it. Make sure that `git status --short --untracked-files=no` shows nothing.

```bash
git fetch -q origin <PR base branch>
git restore --source="$(git merge-base origin/<PR base branch> HEAD)" --staged --worktree :/
```

Take the "before" screenshots. Then put the change back:

```bash
git restore --source=HEAD --staged --worktree :/
git status --short --untracked-files=no
```

The last command must show nothing. The dev server reads the workspace packages from source, except `@obsidion/contracts`. If the change edits `packages/contracts`, take the "before" screenshots in a second worktree at the base, after `pnpm bootstrap` there.

## 1. Capture a screen that has a demo route

Run `pnpm ui:capture` from `packages/web-wallet`. [The capture README](../../../packages/web-wallet/scripts/ui-capture/README.md) gives the scenarios, the plans and the build that it needs.

Take each route and each size in one run, because each run costs about 20 seconds to start. Quote each `--path` value, because zsh reads `?` as a glob. Give a new output folder to each run:

```bash
SCRATCH=/path/outside/the/repository
cd packages/web-wallet
pnpm ui:capture --scenario onboarding --path '/claim?mock=create' --path '/claim?mock=funded' \
  --viewport 402x879,1280x832 --output-dir "$SCRATCH/before"
```

Each viewport gets its own folder, and each route gets a file name from its path, for example `$SCRATCH/before/402x879/claim-mock-create.png`. A single `--path` writes `final.png`. A failed fixture, a blocked request or a console error fails the command. Do not use the screenshots of a failed run.

Look at each screenshot before you use it. The app ignores a query parameter that it does not read, and two routes then give the same image under two names.

For a state that needs clicks or typed text, run a plan from `scripts/ui-capture/plans/` with `--plan`. A plan can visit several routes with `goto` steps. Its `screenshot` steps name the files. It also writes `final.png`, unless the plan sets `finalScreenshot: false`.

## 2. Capture a screen that no demo route opens

Some screens have no demo route, for example the upgrade sheets in `src/features/cutover/sheets.tsx`. Mount such a screen on its own page, in `packages/web-wallet`, and capture that page with `pnpm ui:capture`.

Do not commit the two files that these steps write.

1. Copy `index.html` to `capture.html`. In the copy, change the script `src` from `/src/boot.tsx` to `/capture-entry.tsx`. The copy keeps the brand font and the page background.
2. Write `capture-entry.tsx`. Import the component first, then the three stylesheets that `src/walletBoot.tsx` imports, in the same order. With this order, a design-system rule replaces a wallet rule of the same specificity, as in the wallet:

   ```tsx
   import { createRoot } from "react-dom/client"
   import { MoveFundsSheet } from "./src/features/cutover/sheets"
   import "../design-system/src/styles/styles.css"
   import "../design-system/src/styles/cards-modals.css"
   import "../design-system/src/styles/contacts.css"

   createRoot(document.getElementById("root")!).render(
     <MoveFundsSheet
       figures={{ total: "$637.20", spendable: "$517.20", savings: "$120.00" }}
       approvals={2}
       onConfirm={() => {}}
       onClose={() => {}}
     />,
   )
   ```

3. Capture the page. Give `--ready` a selector that the component renders, such as its `data-testid`:

   ```bash
   SCRATCH=/path/outside/the/repository
   pnpm ui:capture --path /capture.html --ready '[data-testid="cutover-move-funds"]' \
     --viewport 402x879,1280x832 --output-dir "$SCRATCH/before"
   ```

   The runner opens the demo wallet first, then the page. Each viewport folder gets one `final.png`.

4. Delete `capture.html` and `capture-entry.tsx`. Check that `git status --short` shows neither of them.

## 3. Put the images on an assets branch

This step and the next apply to every image in a PR description, also to an image that does not come from the wallet.

Do not commit the images to the PR branch. Copy the images that you show to `$SCRATCH/assets/`, with names such as `before-402x879.png`. Then put them in a commit on the branch `<branch>-pr-assets`, where `<branch>` is the PR branch. The commit holds only the images. Run the whole block in one Bash call. These commands do not change the checkout:

```bash
SCRATCH=/path/outside/the/repository
T=$(for f in "$SCRATCH"/assets/*.png; do
  printf '100644 blob %s\t%s\n' "$(git hash-object -w "$f")" "$(basename "$f")"
done | git mktree)
if git fetch -q origin "<branch>-pr-assets" 2>/dev/null; then
  C=$(git commit-tree "$T" -p FETCH_HEAD -m "PR screenshots (<issue>)")
else
  C=$(git commit-tree "$T" -m "PR screenshots (<issue>)")
fi
git push origin "${C:?}:refs/heads/<branch>-pr-assets"
test "$(git ls-remote origin refs/heads/<branch>-pr-assets | cut -f1)" = "$C" && echo "pushed $C"
```

If the branch exists, its tip becomes the parent of the new commit. Thus the links in older descriptions and comments continue to work. `${C:?}` stops the block when `C` is empty, because a push with an empty source deletes the remote branch.

The last line prints `pushed <commit>`. Use that commit in the links. If it prints nothing, the push failed; do not write the links.

## 4. Link the images in the description

Link each image through the commit, not the branch, and add `?raw=true`:

```markdown
| Before (402x879) | After (402x879) |
|---|---|
| ![Before: the text touches the border](https://github.com/aztec-labs-eng/obsidion-wallet/blob/<commit>/before-402x879.png?raw=true) | ![After: space between the border and the text](https://github.com/aztec-labs-eng/obsidion-wallet/blob/<commit>/after-402x879.png?raw=true) |
```

Write each alt text as the difference that a person sees. The repository is internal, so a request without a GitHub login gets `404`. Do not delete the `-pr-assets` branch: the PR loads its images from that commit.
