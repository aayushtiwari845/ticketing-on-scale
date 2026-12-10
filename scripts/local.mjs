import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const compose = ['compose', '-f', 'deploy/compose/compose.yaml'];
const env = { ...process.env };
if (process.getuid) {
  env.LASTCALL_UID ??= String(process.getuid());
  env.LASTCALL_GID ??= String(process.getgid());
}
function run(program, args) {
  const child = spawnSync(program, args, { cwd, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status || 1);
}
switch (process.argv[2]) {
  case 'up':
    run(process.execPath, ['scripts/keys.mjs']);
    run('docker', [...compose, 'up', '--build', '-d', '--wait']);
    run(python, ['scripts/fixtures.py', 'all']);
    break;
  case 'down':
    run('docker', [...compose, '--profile', 'metrics', 'down']);
    break;
  case 'metrics':
    run('docker', [...compose, '--profile', 'metrics', 'up', '-d', 'prometheus', 'grafana']);
    break;
  default:
    console.error('Usage: node scripts/local.mjs up|down|metrics');
    process.exit(2);
}
