#!/bin/sh
# Netlify skips on success. Missing history or any unexpected input must build.
set -eu
base=${CACHED_COMMIT_REF:-}
head=${COMMIT_REF:-}
for ref in "$base" "$head"; do
  case "$ref" in
    ''|*[!0-9a-f]*) exit 1 ;;
  esac
  [ "${#ref}" -eq 40 ] || exit 1
  git cat-file -e "$ref^{commit}" 2>/dev/null || exit 1
done

# An explicit rebuild can have the same commit as the last cached build.
[ "$base" != "$head" ] || exit 1

# Everything outside these non-runtime paths is a possible frontend input.
root=$(git rev-parse --show-toplevel) || exit 1
cd "$root" || exit 1
git diff --quiet --no-renames "$base" "$head" -- . \
  ':(exclude)README.md' ':(exclude)AGENTS.md' \
  ':(exclude)docs/**' ':(exclude)evidence/**' \
  ':(exclude).github/**' ':(exclude)tests/**' || exit 1
