// Run inside an isolated source export of either D or E. Vitest discovers
// only test files, so add the opt-in case exclusively and remove it on exit.
import { constants, copyFileSync, existsSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const paged = existsSync(resolve('src/bridge/services/HistoryTurns.ts'));
const source = new URL('./test/history-stress.ts', import.meta.url);
const test = resolve('vscode-webview/stress.test.ts');
copyFileSync(source, test, constants.COPYFILE_EXCL);
try {
  execFileSync('npm', ['run','prepare:webview'], {stdio:'inherit'});
  for (const provider of ['claude','codex']) {
    execFileSync(process.execPath, ['webview/node_modules/vitest/vitest.mjs','run',
      '--config','vscode-webview/vitest.config.mjs','stress.test.ts'], {
      stdio:'inherit', env:{...process.env,BENCH_PROVIDER:provider,BENCH_PAGED:String(paged)},
    });
  }
} finally {
  unlinkSync(test);
}
