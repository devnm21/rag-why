#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "Running bash syntax check on shell scripts..."
bash -n "$SCRIPT_DIR/check.sh"
bash -n "$SCRIPT_DIR/deploy.sh"
echo "PASS: shell script syntax"

echo "Building Bicep..."
az bicep build --file main.bicep --outfile main.json
echo "PASS: az bicep build"

echo "Linting Bicep..."
az bicep lint --file main.bicep
echo "PASS: az bicep lint"

echo "Running template policy checker..."
node "$SCRIPT_DIR/check.mjs"
echo "PASS: check.mjs"

echo "All local deploy/azure checks passed."