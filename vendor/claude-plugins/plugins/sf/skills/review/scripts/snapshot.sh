#!/bin/sh
# Print a git tree id for the working tree as it is now: staged and unstaged
# changes, deletions, and untracked files, with ignored files and nested
# repositories left out. Builds the tree in a throwaway index, so the real
# index, HEAD, and working tree are untouched.
#
# Diff two snapshots, or a commit and a snapshot, with: git diff <a> <b>
set -eu

cd "$(git rev-parse --show-toplevel)"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# cp -p keeps the index's mtime, which git needs to notice edits made in the
# same second the index was written. With no index, git starts from empty.
index=$(git rev-parse --git-path index)
if [ -f "$index" ]; then
  cp -p "$index" "$tmp/index"
fi
export GIT_INDEX_FILE="$tmp/index"

# Path lists go through a file so a failing ls-files stops the script.
# Untracked files first: --replace drops a tracked entry that now sits where
# a new file or directory is, and --remove skips a file that vanished since
# it was listed. update-index skips nested repositories, listed with a
# trailing slash, with an "Ignoring path" note on stderr.
git ls-files -z --others --exclude-standard >"$tmp/paths"
git update-index -z --add --remove --replace --stdin <"$tmp/paths"

# Then tracked files that were modified or deleted.
git ls-files -z --modified >"$tmp/paths"
git update-index -z --remove --stdin <"$tmp/paths"

git write-tree
