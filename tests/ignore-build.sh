#!/bin/sh
set -eu
rule="$(pwd)/scripts/ignore-build.sh"
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
git init -q -b fixture

commit() {
  git add -A
  git -c commit.gpgsign=false commit -qm fixture
  git rev-parse HEAD
}

check() {
  status=0
  CACHED_COMMIT_REF="$1" COMMIT_REF="$2" sh "$rule" || status=$?
  if [ "$status" != "$3" ]; then
    echo "FAIL $4 expected $3, got $status" >&2
    exit 1
  fi
  echo "PASS $4"
}

mkdir -p docs evidence src
echo base > src/main.js
base=$(commit)
touch README.md docs/guide.md evidence/mobile.png
notes=$(commit)
check "$base" "$notes" 0 "skip documentation and evidence"
check "" "$notes" 1 "build without cache"
check "$base" "" 1 "build without head"
check "$base" "0000000000000000000000000000000000000000" 1 "build without history"
check "$base" "HEAD" 1 "build on malformed revision"
for path in src/main.js package-lock.json netlify.toml public/map.bin vite.config.ts; do
  mkdir -p "$(dirname "$path")"
  echo change >> "$path"
  next=$(commit)
  check "$notes" "$next" 1 "build on $path"
  notes=$next
done
mv src/main.js docs/example.js
check "$notes" "$(commit)" 1 "build on source removal into docs"
