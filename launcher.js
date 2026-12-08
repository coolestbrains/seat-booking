/*
 * One-click launcher: installs dependencies (first run only), builds the
 * Angular app when its sources changed, then starts the server and opens the
 * browser. Used by start.bat / start.sh.   Usage: node launcher.js [rebuild]
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = __dirname;
const serverDir = path.join(root, 'server');
const clientDir = path.join(root, 'client');
const builtIndex = path.join(clientDir, 'dist', 'client', 'browser', 'index.html');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 18 || (major === 18 && minor < 19)) {
  console.error(`Node.js 18.19 or newer is required (found ${process.version}). Get it from https://nodejs.org`);
  process.exit(1);
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, NG_CLI_ANALYTICS: 'false' } });
  if (r.status !== 0) {
    console.error(`\nFailed: ${cmd} ${args.join(' ')} (in ${cwd})`);
    process.exit(r.status || 1);
  }
}

function installIfNeeded(dir, name) {
  if (!fs.existsSync(path.join(dir, 'node_modules'))) {
    console.log(`\n> Installing ${name} dependencies (first run only, may take a few minutes)...`);
    run('npm', ['install', '--no-audit', '--no-fund'], dir);
  }
}

function newestMtime(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  return fs.readdirSync(p).reduce((m, f) => Math.max(m, newestMtime(path.join(p, f))), 0);
}

installIfNeeded(serverDir, 'server');
installIfNeeded(clientDir, 'client');

const sources = ['src', 'angular.json', 'package.json', 'tsconfig.json', 'tsconfig.app.json']
  .map((f) => path.join(clientDir, f)).filter(fs.existsSync);
const stale = !fs.existsSync(builtIndex)
  || process.argv.includes('rebuild')
  || Math.max(...sources.map(newestMtime)) > fs.statSync(builtIndex).mtimeMs;

if (stale) {
  console.log('\n> Building the Angular app...');
  run(process.execPath, [path.join(clientDir, 'node_modules', '@angular', 'cli', 'bin', 'ng.js'), 'build'], clientDir);
}

process.env.OPEN_BROWSER = process.env.OPEN_BROWSER || '1';
require('./server/server.js');
