const required = [
  'package.json', 'dist/extension.js', 'webview/dist/index.html',
  'webview/dist/assets/index.js', 'webview/dist/assets/style.css',
  'ai-bridge/daemon.js', 'ai-bridge/channel-manager.js', 'ai-bridge/package.json',
  'ai-bridge/node_modules/sql.js/package.json',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.js',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.wasm',
];

export function checkEntries(entries) {
  const files = new Set(entries);
  for (const file of required) {
    if (!files.has('extension/' + file)) throw new Error('Missing ' + file);
  }
  for (const file of entries) {
    if (file === 'extension.vsixmanifest' || file === '[Content_Types].xml') continue;
    const name = file.slice('extension/'.length);
    if (!file.startsWith('extension/') || file.includes('\\') || file.includes('../')
      || /(?:^|\/)(?:\.|credentials\.json$|secrets\/)|\.(?:pem|key|p12|pfx)$/i.test(name)
      || /^(?:docs\/|AGENTS\.md|node_modules\/|src\/|webview\/(?!dist\/))/.test(name)
      || /(?:^|\/)(?:scripts|tests?|testing|fixtures|__tests__)\//.test(name)
      || /(?:\.test\.[cm]?js|\.map|\.tsx?|\.mts|\.vsix|package-lock\.json)$/.test(name)
      || (name.includes('node_modules/') && !name.startsWith('ai-bridge/node_modules/sql.js/'))) {
      throw new Error('Unexpected VSIX entry ' + file);
    }
  }
}
