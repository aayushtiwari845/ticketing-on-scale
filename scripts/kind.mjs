import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const win = process.platform === 'win32';
const localKind = join(cwd, '.local', 'bin', 'kind' + (win ? '.exe' : ''));
const kind = process.env.KIND || (existsSync(localKind) ? localKind : 'kind');
const python = process.env.PYTHON || (win ? 'python' : 'python3');
const names = ['booking', 'catalog', 'ticket', 'issuer', 'gateway'];
const prefix = ['--context', 'kind-lastcall', '-n', 'lastcall'];

function run(command, args, capture = false, input) {
  const result = spawnSync(command, args, { cwd, stdio: capture ? ['pipe', 'pipe', 'inherit']
    : input ? ['pipe', 'inherit', 'inherit'] : 'inherit', input, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  return result.stdout?.trim();
}
const ctl = (...args) => run('kubectl', [...prefix, ...args]);
const apply = (kind, name, ...flags) => {
  const manifest = run('kubectl', [...prefix, 'create', ...kind.split(' '), name, ...flags, '--dry-run=client', '-o', 'yaml'], true);
  run('kubectl', [...prefix, 'apply', '-f', '-'], false, manifest);
};
const image = (name, tag) => 'lastcall/' + name + ':' + tag;

function build(tag) {
  for (const name of names) {
    const dockerfile = ['issuer', 'gateway'].includes(name) ? 'deploy/' + name : 'services/' + name;
    run('docker', ['build', '-t', image(name, tag), '-f', dockerfile + '/Dockerfile', '.']);
  }
}
function deploy(tag) {
  run(process.execPath, ['scripts/keys.mjs']);
  const clusters = run(kind, ['get', 'clusters'], true);
  if (!clusters.split(/\r?\n/).includes('lastcall')) {
    run(kind, ['create', 'cluster', '--config', 'deploy/k8s/kind.yaml', '--wait', '180s']);
  }
  for (const name of names) run(kind, ['load', 'docker-image', '--name', 'lastcall', image(name, tag)]);
  apply('namespace', 'lastcall');
  apply('secret generic', 'jwt-public', '--from-file=public.pem=.local/keys/public.pem');
  apply('secret generic', 'jwt-private', '--from-file=private.pem=.local/keys/private.pem');
  apply('secret generic', 'database-credentials', ...['postgres', 'catalog', 'booking', 'ticket']
    .map(name => '--from-literal=' + name + '=' + name + '-local'));
  apply('secret generic', 'rabbit-credentials', '--from-literal=user=lastcall', '--from-literal=password=lastcall-local');
  apply('secret generic', 'grafana-credentials', '--from-literal=password=lastcall-local');
  apply('configmap', 'database-init', '--from-file=deploy/compose/init/01-databases.sql');
  apply('configmap', 'rabbit-plugins', '--from-file=observability/enabled_plugins');
  apply('configmap', 'prometheus-config', '--from-file=prometheus.yml=observability/prometheus-kind.yml');
  apply('configmap', 'grafana-config', '--from-file=observability/provisioning/datasources/prometheus.yml',
    '--from-file=observability/provisioning/dashboards/lastcall.yml');
  apply('configmap', 'grafana-dashboards', '--from-file=observability/dashboards/lastcall.json');
  const overlay = run('kubectl', ['kustomize', 'deploy/k8s/local'], true);
  const rendered = overlay.replaceAll(/lastcall\/(booking|catalog|ticket|issuer|gateway):local/g,
    (_, name) => image(name, tag));
  run('kubectl', [...prefix, 'apply', '-f', '-'], false, rendered);
  for (const name of ['postgres', 'rabbit', ...names]) ctl('rollout', 'status', 'deployment/' + name, '--timeout=180s');
  run(python, ['scripts/fixtures.py', 'all', '--kind']);
  run(process.execPath, ['scripts/smoke.mjs']);
}
const [action, requested] = process.argv.slice(2);
if (action === 'down') {
  run(kind, ['delete', 'cluster', '--name', 'lastcall']);
} else if (['up', 'build', 'deploy'].includes(action)) {
  const tag = requested || run('git', ['rev-parse', '--short=12', 'HEAD'], true);
  if (!/^[0-9a-f]{7,40}$/.test(tag)) throw new Error('Expected Git SHA for the image tag');
  if (action !== 'deploy') build(tag);
  if (action !== 'build') deploy(tag);
} else {
  console.error('Usage: node scripts/kind.mjs up|build|deploy [git-sha], or down');
  process.exit(2);
}
