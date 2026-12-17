#!/usr/bin/env bash
set -euo pipefail
case "$RUNNER_OS/$RUNNER_ARCH" in
  Windows/X64) platform=win32-x64-archive ;;
  Linux/X64) platform=linux-x64 ;;
  macOS/ARM64) platform=darwin-arm64 ;;
  macOS/X64) platform=darwin ;;
  *) echo 'Unsupported desktop runner' >&2; exit 1 ;;
esac
if [[ "$HOST_VERSION" == stable ]]; then
  endpoint="update/$platform/stable/latest"
else
  endpoint="versions/$HOST_VERSION/$platform/stable"
fi
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
curl -fsSL --retry 3 "https://update.code.visualstudio.com/api/$endpoint" -o "$fixture/build.json"
url=$(node -p 'const url=require(process.argv[1]).url; if (new URL(url).origin !== "https://vscode.download.prss.microsoft.com") throw Error("Unexpected download host"); url' "$fixture/build.json")
curl -fsSL --retry 3 "$url" -o "$fixture/code.archive"
node -e 'const hash = require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[2]));
  if (hash.digest("hex") !== require(process.argv[1]).sha256hash) throw Error("VS Code digest mismatch")' "$fixture/build.json" "$fixture/code.archive"
runner=(node)
case "$RUNNER_OS" in
  Linux)
    tar xzf "$fixture/code.archive" -C "$fixture"
    code="$fixture/VSCode-linux-x64/code"
    runner=(xvfb-run -a node)
    if [[ "$HOST_VERSION" == stable ]]; then export CCGUI_DESKTOP_UI=1; fi
    ;;
  Windows)
    # Git Bash's GNU tar cannot extract ZIPs. Windows ships libarchive in System32.
    windows=$(node -p 'process.env.SystemRoot')
    "$windows/System32/tar.exe" -xf "$fixture/code.archive" -C "$fixture"
    code="$fixture/Code.exe"
    ;;
  macOS)
    ditto -x -k "$fixture/code.archive" "$fixture"
    code="$fixture/Visual Studio Code.app/Contents/MacOS/Code"
    if [[ ! -x "$code" ]]; then code="${code%/*}/Electron"; fi
    ;;
esac
vsix="packages/vscode-cc-gui-$(node -p 'require("./package.json").version').vsix"
args=("$code" "$vsix")
# Both historical binaries unconditionally call the terminal shell API missing on 1.85.
if [[ "$HOST_VERSION" == stable ]]; then args+=(packages/vscode-0.2.0.vsix packages/ccgui-repair.vsix); fi
"${runner[@]}" scripts/upstream/verify-install.mjs "${args[@]}"
