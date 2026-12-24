import { spawnSync } from 'node:child_process';

// pnpm forwards a leftover `--` into the script. WDIO then treats `--spec` as a
// positional argument and runs every spec.
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();

const result = spawnSync('wdio', ['run', 'src/wdio.conf.ts', '--logLevel', 'error', ...args], {
  stdio: 'inherit'
});
process.exit(result.status ?? 1);
