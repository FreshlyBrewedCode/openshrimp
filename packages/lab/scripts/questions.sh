#!/usr/bin/env bash
# Build the isolated Round 12 playtest. Open questions.html directly in a browser.
set -euo pipefail
out=$(realpath -m "${1:?questions.sh <out-dir>}")
cd "$(dirname "$0")/../src/playtest"
bun build questions.tsx --format=iife --target=browser --loader .woff2=file --outdir="$out"
cp questions.html "$out/"
