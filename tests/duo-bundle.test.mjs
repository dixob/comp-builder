import {execFileSync} from 'node:child_process';
import test from 'node:test';

test('the inline Duos bundle is current', () => {
  execFileSync(process.execPath, ['scripts/build_duo_bundle.mjs','--check'], {
    cwd: new URL('../',import.meta.url)
  });
});
