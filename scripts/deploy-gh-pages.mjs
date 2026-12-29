#!/usr/bin/env node
/**
 * Builds `@wa2port/host-web` (base: `/wa2port/`) and publishes `packages/host-web/dist/`
 * to the `gh-pages` branch via a temporary git worktree (no GitHub Actions workflow needed).
 *
 * Usage:
 *   node scripts/deploy-gh-pages.mjs [--dry-run] [--skip-build] [--remote origin] [--branch gh-pages]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { dryRun: false, skipBuild: false, remote: 'origin', branch: 'gh-pages' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--remote' && argv[i + 1]) opts.remote = argv[++i];
    else if (a === '--branch' && argv[i + 1]) opts.branch = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

function run(cmd, args, cwd = rootDir) {
  return execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

function runQuiet(cmd, args, cwd = rootDir) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const opts = parseArgs(process.argv.slice(2));
const distDir = join(rootDir, 'packages/host-web/dist');

if (!opts.skipBuild) {
  console.log('[deploy-gh-pages] Building @wa2port/host-web...');
  run('pnpm', ['--filter', '@wa2port/host-web', 'run', 'build']);
}

if (!existsSync(join(distDir, 'index.html'))) {
  console.error(`[deploy-gh-pages] Missing ${distDir}/index.html`);
  process.exit(1);
}

const headSha = runQuiet('git', ['rev-parse', '--short', 'HEAD']);
if (opts.dryRun) {
  console.log(`[deploy-gh-pages] Dry run complete (${distDir} ready for ${opts.remote}/${opts.branch} @ ${headSha}).`);
  process.exit(0);
}

const wtDir = mkdtempSync(join(tmpdir(), 'wa2port-gh-pages-'));
try {
  let hasRemoteBranch = true;
  try {
    runQuiet('git', ['fetch', opts.remote, opts.branch]);
  } catch {
    hasRemoteBranch = false;
  }

  if (hasRemoteBranch) {
    run('git', ['worktree', 'add', '-B', opts.branch, wtDir, `${opts.remote}/${opts.branch}`]);
  } else {
    run('git', ['worktree', 'add', '--orphan', '-b', opts.branch, wtDir]);
  }

  for (const name of readdirSync(wtDir)) {
    if (name === '.git') continue;
    rmSync(join(wtDir, name), { recursive: true, force: true });
  }

  cpSync(distDir, wtDir, { recursive: true });
  writeFileSync(join(wtDir, '.nojekyll'), '', 'utf8');
  if (!existsSync(join(wtDir, '404.html'))) {
    cpSync(join(distDir, 'index.html'), join(wtDir, '404.html'));
  }

  run('git', ['add', '-A'], wtDir);
  const status = runQuiet('git', ['status', '--porcelain'], wtDir);
  if (!status) {
    console.log('[deploy-gh-pages] No changes to deploy.');
  } else {
    run('git', ['commit', '-m', `deploy(web): publish host-web from ${headSha}`], wtDir);
    run('git', ['push', opts.remote, opts.branch], wtDir);
    console.log(`[deploy-gh-pages] Deployed ${headSha} to ${opts.remote}/${opts.branch}.`);
  }
} finally {
  try {
    run('git', ['worktree', 'remove', '--force', wtDir]);
  } catch {
    rmSync(wtDir, { recursive: true, force: true });
  }
}
