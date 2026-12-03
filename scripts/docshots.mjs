import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const runner =
  process.env.WEB_DOCSHOTS_RUNNER ||
  path.join(
    os.homedir(),
    '.gemini',
    'config',
    'skills',
    'web-docshots',
    'scripts',
    'capture_web_docshots.mjs'
  );

if (!fs.existsSync(runner)) {
  console.error(`web-docshots runner not found at: ${runner}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const forceBuild = args.includes('--build');
const passArgs = args.filter((a) => a !== '--build');
const hasConfigFlag = passArgs.some((a) => a === '--config' || a.startsWith('--config='));

if (forceBuild || !fs.existsSync(path.resolve('dist/app/index.html'))) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const build = spawnSync(npmCmd, ['run', 'build'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const configArgs = hasConfigFlag ? [] : ['--config', 'scripts/docshots.config.mjs'];
const run = spawnSync(process.execPath, [runner, ...configArgs, ...passArgs], {
  stdio: 'inherit',
});
process.exit(run.status ?? 1);
