#!/bin/sh
# Runs blood from the repository root with the LLVM release pinned in .llvm-version.
# workspace.blood pins the compiler itself. Relative paths in arguments start at the root.
set -eu
cd "$(dirname "$0")/.."

version=$(cat .llvm-version)
major=${version%%.*}

find_tool() {
  command -v "$1-$major" || command -v "$1" || {
    echo "blood.sh: $1 not found; install LLVM $version (see README.md)" >&2
    exit 1
  }
}

BLOOD_CC=${BLOOD_CC:-$(find_tool clang)}
BLOOD_WASM_LD=${BLOOD_WASM_LD:-$(find_tool wasm-ld)}
export BLOOD_CC BLOOD_WASM_LD

for tool in "$BLOOD_CC" "$BLOOD_WASM_LD"; do
  found=$("$tool" --version | head -n 1)
  case "$found " in
    *" $version "*) ;;
    *)
      echo "blood.sh: expected LLVM $version, but $tool is: $found" >&2
      exit 1
      ;;
  esac
done

exec blood "$@"
