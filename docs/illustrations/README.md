# Refresh the README illustrations

The [English README](../../README.md) and [Chinese README](../../README.zh-CN.md) use the same six layouts. The checked-in [WebP images](../images/illustrations/) are ready to display. Regeneration needs the separate `readme-illustrations` skill, its `playwright-core` dependency and Chrome. Set `SKILL` to the directory containing its `SKILL.md`.

- [Scene](./_scene.mjs) opens the production VS Code Webview in fresh browser contexts. It supplies host callbacks for a [fictional project](./_sample.mjs). No VS Code profile, CLI login or personal chat logs are needed.
- [Layout](./_build.mjs) pairs English and Chinese text with crops from a 600 × 900 CSS pixel viewport at 110% UI font size. [Card styles](./cards.css) extend the skill’s theme. Fonts and UI changes can shift crop boundaries.

From the repository root, use a clean checkout with the [build dependencies](../../README.md#build-and-test). Build the VS Code bundle and serve only its output on loopback in the first terminal.

```sh
npm run build:webview
python3 -m http.server 48639 --bind 127.0.0.1 --directory webview/dist
```

In a second terminal, check that the server above started successfully. Generate into a fresh temporary directory. The browser uses synthetic settings and the script below removes inherited service credentials.

```sh
set -eu
: "${SKILL:?Set SKILL to the readme-illustrations directory}"
work=$(mktemp -d)
mkdir -p "$work/home" "$work/tmp" "$work/pages"
cp "$SKILL/templates/base.css" "$work/pages/"
for lang in en zh; do
  env -i PATH="$PATH" HOME="$work/home" USERPROFILE="$work/home" TMPDIR="$work/tmp" \
    CODEX_HOME="$work/home/.codex" CLAUDE_CONFIG_DIR="$work/home/.claude" UI_LANG="$lang" \
    node "$SKILL/scripts/capture.mjs" docs/illustrations/_scene.mjs --out "$work/pages/shots/$lang"
done
node docs/illustrations/_build.mjs "$work/pages"
env -i PATH="$PATH" HOME="$work/home" USERPROFILE="$work/home" TMPDIR="$work/tmp" \
  node "$SKILL/scripts/render.mjs" "$work/pages" --out "$work/images"
echo "$work/images"
```

Inspect all 24 images in both languages and themes. Check names, line breaks, chart labels and crop edges. Resolve render warnings and keep each file under 450 KiB. Stop the server with Ctrl+C. Copy only the reviewed WebPs into `docs/images/illustrations/`, then run `node --test scripts/readme-illustrations.test.mjs scripts/vsix.test.mjs`. Commit the assets with their README references. Keep the intermediate PNGs and HTML outside the repository.
