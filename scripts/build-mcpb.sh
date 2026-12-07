#!/usr/bin/env bash
# Build a Claude Desktop extension bundle (.mcpb) with production deps only.
#   npm run pack:mcpb   ->  shopify-mcp-<version>.mcpb
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(node -p "require('$root/package.json').version")"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

npm --prefix "$root" run build >/dev/null
cp -R "$root/dist" "$root/manifest.json" "$root/package.json" "$root/package-lock.json" "$root/README.md" "$root/LICENSE" "$stage/"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
rm -f "$stage/package-lock.json"
npx --yes @anthropic-ai/mcpb@2 validate "$stage/manifest.json"
npx --yes @anthropic-ai/mcpb@2 pack "$stage" "$root/shopify-mcp-$version.mcpb"
echo "Built shopify-mcp-$version.mcpb"
