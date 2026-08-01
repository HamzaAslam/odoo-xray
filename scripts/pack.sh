#!/usr/bin/env bash
#
# Package Odoo X-Ray into a Chrome Web Store-ready zip (manifest.json at the root
# of the archive). No build step — this is only a zip with dev files stripped.
#
#   Usage:  scripts/pack.sh
#   Output: dist/odoo-xray-<version>.zip
#
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(grep -oE '"version"[[:space:]]*:[[:space:]]*"[^"]+"' manifest.json \
  | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')"
out="dist/odoo-xray-${version}.zip"

mkdir -p dist
rm -f "$out"

# Ship the runnable extension + LICENSE/PRIVACY/SECURITY/README; drop dev-only docs,
# tooling, VCS and prior builds.
zip -r "$out" . \
  -x '.git/*' 'dist/*' 'scripts/*' '*.zip' \
     '.gitignore' '.DS_Store' 'docs/*' \
     'CHANGELOG.md' 'CONTRIBUTING.md' \
     'CHROME_STORE_SUBMISSION.md' 'STORE_LISTING.md' >/dev/null

echo "built $out"
