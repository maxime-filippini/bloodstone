#!/bin/sh
# Checks that names read on stdin, one per line, follow Conventional Commits.
# To check a branch: git log --no-merges --format=%s origin/develop..HEAD | scripts/commit-names.sh
set -eu

types='build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'

if bad=$(grep -vE "^($types)(\([a-z0-9][a-z0-9._/-]*\))?!?: [^ ]"); then
  echo "commit-names.sh: these are not Conventional Commits names:" >&2
  printf '%s\n' "$bad" | sed 's/^/  /' >&2
  echo "Expected 'type: summary' or 'type(scope): summary', where type is one of $types" >&2
  exit 1
fi
