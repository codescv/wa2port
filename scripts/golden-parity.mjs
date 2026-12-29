#!/usr/bin/env node
/**
 * 187-scene Kotlin-vs-TypeScript golden parity harness for `@wa2port/engine`.
 *
 * Usage (from the repo root; see docs/capacitor/PARITY.md):
 *   scripts/dev-env.sh node scripts/golden-parity.mjs [--resource <WA2 dir>] [--out <parity dir>]
 *        [--kotlin]          regenerate the Kotlin goldens first (needs the legacy `core/` + a JDK 17-21)
 *        [--write-manifest]  rewrite packages/engine/test/parity/scene-manifest.json (hash-only)
 *        [--no-crossload]    skip the bidirectional SaveData cross-load phase
 *
 * Inputs:  WA2_RESOURCE_DIR (or --resource) — the user's own WA2 install (never committed).
 * Outputs: WA2_PARITY_DIR (or --out, default <repo>/resource/parity) — gitignored NDJSON traces.
 * Only the text-free, hash-only manifest is ever committed.
 *
 * Exit code 0 only when every compared trace is identical (and, without Kotlin goldens, when every
 * TypeScript scene hash matches the committed manifest).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};

const resourceDir = path.resolve(opt('--resource', process.env.WA2_RESOURCE_DIR ?? path.join(repo, 'resource', 'WA2')));
const outDir = path.resolve(opt('--out', process.env.WA2_PARITY_DIR ?? path.join(repo, 'resource', 'parity')));
const manifestPath = path.join(repo, 'packages', 'engine', 'test', 'parity', 'scene-manifest.json');

if (!fs.existsSync(path.join(resourceDir, 'script.pak')) && !fs.existsSync(path.join(resourceDir, 'ck-gal.pak'))) {
  console.log(`[parity] SKIP: no WA2 install at ${resourceDir} (set WA2_RESOURCE_DIR)`);
  process.exit(0);
}
fs.mkdirSync(outDir, { recursive: true });

// ------------------------------------------------------------------------------------------ build
function run(cmd, cmdArgs, env = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: repo, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed (${r.status})`);
}

const buildDir = path.join(outDir, 'ts-build');
fs.rmSync(buildDir, { recursive: true, force: true });
const tsc = path.join(repo, 'node_modules', '.bin', 'tsc');
run(tsc, ['-p', 'packages/engine/tsconfig.json', '--noEmit', 'false', '--outDir', buildDir, '--declaration', 'false', '--declarationMap', 'false', '--sourceMap', 'false']);
fs.writeFileSync(path.join(buildDir, 'package.json'), '{"type":"module"}\n');
fs.symlinkSync(path.join(repo, 'packages', 'engine', 'node_modules'), path.join(buildDir, 'node_modules'), 'dir');

const hasCore = fs.existsSync(
  path.join(repo, 'core', 'src', 'test', 'kotlin', 'com', 'wa2port', 'core', 'parity', 'ParityTraceDumper.kt'),
);
if (flag('--kotlin')) {
  if (!hasCore) {
    console.error(
      '[parity] ERROR: --kotlin requires the legacy core/ directory, which was removed after v2.0.0.\n' +
        'See docs/capacitor/PARITY.md to regenerate goldens from commit 06a15ca0453d766df6d527b97b0ff3b55f87c3ea.',
    );
    process.exit(1);
  }
  console.log('[parity] generating Kotlin goldens (legacy core/, temporary dumper)…');
  run('./gradlew', ['--offline', ':core:test', '--tests', 'com.wa2port.core.parity.ParityTraceDumper', '--rerun-tasks'], {
    WA2_ROOT: resourceDir,
    WA2_PARITY_OUT: outDir,
    WA2_PARITY_MODE: 'golden',
  });
}

const E = await import(pathToFileURL(path.join(buildDir, 'index.js')).href);

// ------------------------------------------------------------------------------- node resource src
class NodeResourceSource {
  constructor(root) {
    this.root = root;
    this.kind = 'memory';
    this.displayLabel = root;
    this.fds = new Map();
  }
  abs(rel) {
    return path.join(this.root, ...rel.split('/').filter(Boolean));
  }
  async listDir(rel) {
    const dir = this.abs(rel);
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .map((d) => {
        const st = fs.statSync(path.join(dir, d.name));
        return { name: d.name, lowerName: d.name.toLowerCase(), isDirectory: st.isDirectory(), size: st.isDirectory() ? 0 : st.size };
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  async stat(rel) {
    try {
      return { size: fs.statSync(this.abs(rel)).size };
    } catch {
      return null;
    }
  }
  async readRange(rel, offset, length) {
    let fd = this.fds.get(rel);
    if (fd === undefined) {
      fd = fs.openSync(this.abs(rel), 'r');
      this.fds.set(rel, fd);
    }
    const buf = Buffer.alloc(length);
    let n = 0;
    while (n < length) {
      const k = fs.readSync(fd, buf, n, length - n, offset + n);
      if (k <= 0) break;
      n += k;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, n);
  }
  async close() {
    for (const fd of this.fds.values()) fs.closeSync(fd);
    this.fds.clear();
  }
}

const dataDir = path.join(repo, 'packages', 'engine', 'data');
E.installEngineData({
  cnCellsTsv: fs.readFileSync(path.join(dataDir, 'cn_cells.tsv'), 'utf8'),
  cnRenderRemapTsv: fs.readFileSync(path.join(dataDir, 'cn_render_remap.tsv'), 'utf8'),
  cgCardsTsv: fs.readFileSync(path.join(dataDir, 'cg_cards.tsv'), 'utf8'),
});

const t0 = Date.now();
const assets = await E.Wa2Assets.open(new NodeResourceSource(resourceDir));
const store = new E.ScenarioStore(assets);
console.log(`[parity] assets indexed in ${Date.now() - t0} ms; ${store.sceneNames.length} scenes`);

// ------------------------------------------------------------------------------------- TS dumper
// The Kotlin VM calls Math.random() directly (not injectable), so parity is only deterministic
// while the runs never execute the RNG opcode. Count TS calls and fail the run if any happen.
let randomCalls = 0;
const countingRandom = () => {
  randomCalls++;
  return Math.random();
};

function newEngine() {
  return new E.Wa2Engine(assets, { store, system: new E.SystemDataImpl(), clock: () => 0, random: countingRandom });
}

function runner(engine, seed = 0, recordAutoAdvanced = false) {
  let step = 0;
  return new E.HeadlessRunner(
    engine,
    16,
    (opts) => {
      const k = step++;
      return opts.length === 0 ? 0 : (k + seed) % opts.length;
    },
    recordAutoAdvanced,
  );
}

/** Text-free fingerprint of the WA2 install: SHA-256 over sorted `relative/path:size` entries. */
function assetFingerprint(root) {
  const entries = [];
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(path.join(dir, d.name), r);
      else if (d.isFile()) entries.push(`${r.toLowerCase()}:${fs.statSync(path.join(dir, d.name)).size}`);
    }
  };
  walk(root, '');
  entries.sort();
  return createHash('sha256').update(entries.join('\n')).digest('hex');
}
const fingerprint = assetFingerprint(resourceDir);

function traceText(label, ok, lines, engine, r) {
  const out = [];
  const emit = (o) => out.push(JSON.stringify(o));
  emit({ rec: 'meta', label, started: ok, lines });
  for (const t of r.trace) emit({ rec: 'line', ...t, sprites: [...t.sprites] });
  for (const e of r.events) emit({ rec: 'event', ...e });
  for (const c of r.choicesSeen) emit({ rec: 'choices', options: c });
  emit({ rec: 'scenes', visited: [...r.scenesVisited] });
  emit({ rec: 'system', json: engine.system.toJson() });
  emit({ rec: 'save', json: E.saveDataToJson({ ...engine.save(null), timestamp: 0 }) });
  const unknownOps = {};
  for (const k of [...engine.vm.unknownOps.keys()].sort()) unknownOps[k] = engine.vm.unknownOps.get(k);
  const unhandledOps = {};
  for (const k of [...engine.unhandledOps.keys()].sort((a, b) => a - b)) unhandledOps[String(k)] = engine.unhandledOps.get(k);
  emit({
    rec: 'stats',
    statements: engine.vm.statementsExecuted,
    unknownOps,
    unhandledOps,
    missingAssets: [...engine.missingAssets],
    log: [...engine.logLines],
    nowMs: engine.nowMs,
    wait: engine.wait ? E.Wait.kind(engine.wait) : null,
    scene: engine.scene,
  });
  return out.join('\n') + '\n';
}

function writeFile(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

const tsDir = path.join(outDir, 'ts');
fs.rmSync(tsDir, { recursive: true, force: true });
const t1 = Date.now();
for (const scene of store.sceneNames) {
  const engine = newEngine();
  const r = runner(engine);
  const ok = engine.start(scene);
  const lines = ok ? r.run(2147483647, 2_000_000, scene) : 0;
  writeFile(path.join(tsDir, 'scenes', `${scene}.ndjson`), traceText(scene, ok, lines, engine, r));
}
for (const start of ['1001', '2001']) {
  for (let seed = 0; seed < 3; seed++) {
    const engine = newEngine();
    const r = runner(engine, seed);
    const ok = engine.start(start);
    const lines = ok ? r.run(4000, 4_000_000) : 0;
    writeFile(path.join(tsDir, 'story', `${start}_seed${seed}.ndjson`), traceText(start, ok, lines, engine, r));
  }
}
{
  // Skip-mode story run: skipMode 'ALL' from 1001, recording every auto-advanced message.
  const engine = newEngine();
  engine.skipMode = 'ALL';
  const r = runner(engine, 0, true);
  const ok = engine.start('1001');
  const lines = ok ? r.run(4000, 4_000_000) : 0;
  writeFile(path.join(tsDir, 'story', '1001_skipAll.ndjson'), traceText('1001', ok, lines, engine, r));
}
for (let slot = 1; slot <= 24; slot++) {
  const engine = newEngine();
  const r = runner(engine);
  const ok = engine.startReplay(slot);
  const lines = ok ? r.run(3000, 3_000_000) : 0;
  writeFile(path.join(tsDir, 'replay', `slot_${String(slot).padStart(2, '0')}.ndjson`), traceText(`replay${slot}`, ok, lines, engine, r));
}
console.log(`[parity] TS traces written in ${Date.now() - t1} ms`);

function stepAfterLoad(saveText, label) {
  const engine = newEngine();
  const r = runner(engine);
  engine.load(E.saveDataFromJson(saveText));
  const lines = r.run(50, 2_000_000);
  return { text: traceText(label, true, lines, engine, r), engine };
}

// ------------------------------------------------------------------------------------- compare
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}

function normalizeLine(line) {
  const o = JSON.parse(line);
  if ((o.rec === 'system' || o.rec === 'save') && typeof o.json === 'string') o.json = canon(JSON.parse(o.json));
  return JSON.stringify(canon(o));
}

function normalize(text) {
  return text.split('\n').filter(Boolean).map(normalizeLine);
}

function sha(lines) {
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

function summarize(text) {
  const lines = normalize(text);
  const recs = lines.map((l) => JSON.parse(l));
  const pick = (kind) => lines.filter((_, i) => recs[i].rec === kind);
  const stats = recs.find((r) => r.rec === 'stats');
  const meta = recs.find((r) => r.rec === 'meta');
  const rawSave = text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.rec === 'save')?.json ?? '';
  return {
    lineCount: meta.lines,
    statementCount: stats.statements,
    unknownOpCount: Object.values(stats.unknownOps).reduce((a, b) => a + b, 0),
    unhandledOpCount: Object.values(stats.unhandledOps).reduce((a, b) => a + b, 0),
    traceSha256: sha(lines),
    linesSha256: sha(pick('line')),
    eventsSha256: sha(pick('event')),
    systemSha256: sha(pick('system')),
    saveSha256: sha(pick('save')),
    rawSave,
    lines,
  };
}

function firstDiff(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) {
      const ra = a[i] ? JSON.parse(a[i]).rec : 'EOF';
      const rb = b[i] ? JSON.parse(b[i]).rec : 'EOF';
      return `record #${i} (kotlin=${ra}, ts=${rb})`;
    }
  }
  return null;
}

const kDir = path.join(outDir, 'kotlin');
const haveKotlin = fs.existsSync(path.join(kDir, 'scenes.json'));
const report = { scenes: { total: 0, identical: 0, diffs: [] }, story: { total: 0, identical: 0, diffs: [] }, replay: { total: 0, identical: 0, diffs: [] }, crossload: { total: 0, identical: 0, diffs: [] } };
const sceneRows = [];
let rawSaveExact = 0;
let rawSaveTotal = 0;
let totalUnknown = 0;
let totalUnhandled = 0;

function compareGroup(group, rel, label) {
  const tsText = fs.readFileSync(path.join(tsDir, rel), 'utf8');
  const ts = summarize(tsText);
  totalUnknown += ts.unknownOpCount;
  totalUnhandled += ts.unhandledOpCount;
  const g = report[group];
  g.total++;
  if (haveKotlin) {
    const kPath = path.join(kDir, rel);
    if (!fs.existsSync(kPath)) {
      g.diffs.push(`${label}: missing kotlin golden`);
      return ts;
    }
    const k = summarize(fs.readFileSync(kPath, 'utf8'));
    rawSaveTotal++;
    if (k.rawSave === ts.rawSave) rawSaveExact++;
    if (k.traceSha256 === ts.traceSha256) g.identical++;
    else g.diffs.push(`${label}: ${firstDiff(k.lines, ts.lines)}`);
  }
  return ts;
}

if (haveKotlin) {
  const kScenes = JSON.parse(fs.readFileSync(path.join(kDir, 'scenes.json'), 'utf8'));
  if (JSON.stringify(kScenes) !== JSON.stringify([...store.sceneNames])) report.scenes.diffs.push('scene list differs');
}
for (const scene of store.sceneNames) {
  const ts = compareGroup('scenes', path.join('scenes', `${scene}.ndjson`), scene);
  sceneRows.push({
    scene,
    lineCount: ts.lineCount,
    statementCount: ts.statementCount,
    unknownOpCount: ts.unknownOpCount,
    traceSha256: ts.traceSha256,
    eventsSha256: ts.eventsSha256,
    systemSha256: ts.systemSha256,
  });
}
const storyRows = [];
for (const start of ['1001', '2001']) {
  for (let seed = 0; seed < 3; seed++) {
    const rel = path.join('story', `${start}_seed${seed}.ndjson`);
    const ts = compareGroup('story', rel, `${start}/seed${seed}`);
    storyRows.push({ run: `${start}_seed${seed}`, lineCount: ts.lineCount, traceSha256: ts.traceSha256 });
  }
}
{
  const ts = compareGroup('story', path.join('story', '1001_skipAll.ndjson'), '1001/skipAll');
  storyRows.push({ run: '1001_skipAll', lineCount: ts.lineCount, traceSha256: ts.traceSha256 });
}
const replayRows = [];
for (let slot = 1; slot <= 24; slot++) {
  const rel = path.join('replay', `slot_${String(slot).padStart(2, '0')}.ndjson`);
  const ts = compareGroup('replay', rel, `slot${slot}`);
  replayRows.push({ slot, lineCount: ts.lineCount, traceSha256: ts.traceSha256 });
}

// ------------------------------------------------------------------------- bidirectional crossload
/** Converts a canonical Android SaveData JSON into the legacy iOS (`core/engine.cc`) shape. */
function toIosShape(text) {
  const s = JSON.parse(text);
  const val = (v) => {
    switch (v.type) {
      case 'i':
        return { k: 'i', v: v.v };
      case 'f':
        return { k: 'f', v: v.v };
      case 't':
        return { k: 't', v: v.token };
      case 's':
        return { k: 's', s: v.s };
      case 'g':
        return { k: 'g', v: v.index };
      case 'la':
        return { k: 'la', v: v.index };
      default:
        return { k: 'lr', v: v.index, e: v.elem };
    }
  };
  const vm = s.vm;
  const locals = [];
  for (const [a, m] of Object.entries(vm.locals)) for (const [e, v] of Object.entries(m)) locals.push({ a: Number(a), e: Number(e), v: val(v) });
  const ended = vm.wait?.type?.endsWith('.Ended') === true;
  const iosVm = { script: vm.script, pc: vm.pc, callStack: vm.callStack, switchStack: vm.switchStack.map((f) => f.end), globals: vm.globals.map(val), locals, ended };
  const stage = { ...s.stage };
  for (const k of ['bg', 'spriteLut', 'cg', 'lut', 'spriteEffectLut']) if (stage[k] === null) stage[k] = '';
  if (stage.weather === null) stage.weather = -1;
  stage.layers = stage.layers.map((l) => ({ ...l, params: Object.entries(l.params).map(([k, v]) => [Number(k), v]) }));
  const audio = { ...s.audio, loops: Object.entries(s.audio.loops).map(([ch, p]) => ({ ch: Number(ch), name: p.first, vol: p.second })) };
  return JSON.stringify({ ...s, vm: iosVm, stage, audio, thumbnail: s.thumbnail ?? '' });
}

const tsSavesDir = path.join(outDir, 'ts-saves');
if (!flag('--no-crossload') && haveKotlin) {
  fs.rmSync(tsSavesDir, { recursive: true, force: true });
  fs.mkdirSync(tsSavesDir, { recursive: true });
  const kSaves = fs.readdirSync(path.join(kDir, 'saves')).filter((f) => f.endsWith('.json')).sort();
  for (const f of kSaves) {
    const name = f.slice(0, -5);
    const saveText = fs.readFileSync(path.join(kDir, 'saves', f), 'utf8');
    // Kotlin save -> TS load + 50 lines (compare with Kotlin load + 50 lines).
    const { text, engine } = stepAfterLoad(saveText, name);
    writeFile(path.join(tsDir, 'saves', `${name}.after.ndjson`), text);
    compareGroup('crossload', path.join('saves', `${name}.after.ndjson`), `kotlin->ts ${name}`);
    // TS save -> (Kotlin load + 50 lines) and the legacy iOS shape of the same save.
    const tsSave = E.saveDataToJson({ ...engine.save(null), timestamp: 0 });
    writeFile(path.join(tsSavesDir, `${name}_ts.json`), tsSave);
    writeFile(path.join(tsSavesDir, `${name}_ios.json`), toIosShape(tsSave));
    for (const suffix of ['ts', 'ios']) {
      const label = `${name}_${suffix}`;
      const r2 = stepAfterLoad(fs.readFileSync(path.join(tsSavesDir, `${label}.json`), 'utf8'), label);
      writeFile(path.join(tsDir, 'crossload', `${label}.after.ndjson`), r2.text);
    }
  }
  if (!hasCore) {
    console.log('[parity] crossload: SKIP (legacy core/ removed; see docs/capacitor/PARITY.md)');
  } else {
    run('./gradlew', ['--offline', ':core:test', '--tests', 'com.wa2port.core.parity.ParityTraceDumper', '--rerun-tasks', '-q'], {
      WA2_ROOT: resourceDir,
      WA2_PARITY_OUT: outDir,
      WA2_PARITY_MODE: 'crossload',
    });
    for (const f of fs.readdirSync(path.join(tsDir, 'crossload')).sort()) {
      compareGroup('crossload', path.join('crossload', f), `ts->kotlin ${f.replace('.after.ndjson', '')}`);
    }
  }
}

// ------------------------------------------------------------------------------------- manifest
const manifest = {
  schema: 2,
  generator: 'scripts/golden-parity.mjs',
  note: 'Hash-only parity manifest (SHA-256 of normalized NDJSON traces). Contains no game text.',
  assetFingerprint: fingerprint,
  sceneCount: sceneRows.length,
  totals: {
    lines: sceneRows.reduce((a, r) => a + r.lineCount, 0),
    statements: sceneRows.reduce((a, r) => a + r.statementCount, 0),
    unknownOps: sceneRows.reduce((a, r) => a + r.unknownOpCount, 0),
  },
  scenes: sceneRows,
  story: storyRows,
  replay: replayRows,
};

let manifestMismatch = [];
let manifestChecked = 0;
let manifestSkipped = null;
if (fs.existsSync(manifestPath) && !flag('--write-manifest')) {
  const committed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (committed.assetFingerprint && committed.assetFingerprint !== fingerprint) {
    // Hashes include per-install details (missing assets, engine log), so another asset set is
    // not comparable: report and skip instead of failing.
    manifestSkipped = `asset fingerprint ${fingerprint.slice(0, 12)} != manifest ${String(committed.assetFingerprint).slice(0, 12)}`;
  } else {
    const check = (group, rows, keyOf) => {
      const committedRows = committed[group] ?? [];
      const byKey = new Map(committedRows.map((r) => [String(keyOf(r)), r]));
      for (const r of rows) {
        manifestChecked++;
        const c = byKey.get(String(keyOf(r)));
        if (!c || c.traceSha256 !== r.traceSha256) manifestMismatch.push(`${group}:${keyOf(r)}`);
      }
      if (committedRows.length !== rows.length) manifestMismatch.push(`${group} count ${committedRows.length} != ${rows.length}`);
    };
    check('scenes', sceneRows, (r) => r.scene);
    check('story', storyRows, (r) => r.run);
    check('replay', replayRows, (r) => r.slot);
  }
}

const allIdentical = haveKotlin && ['scenes', 'story', 'replay', 'crossload'].every((g) => report[g].diffs.length === 0);
if (flag('--write-manifest')) {
  if (!allIdentical || rawSaveExact !== rawSaveTotal || totalUnknown > 0 || totalUnhandled > 0 || randomCalls > 0) {
    console.error('[parity] refusing to write manifest: Kotlin goldens missing, diffs present, or a pass criterion failed');
  } else {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`[parity] wrote ${path.relative(repo, manifestPath)}`);
  }
}

const summary = {
  kotlinGoldens: haveKotlin,
  scenes: `${report.scenes.identical}/${report.scenes.total}`,
  story: `${report.story.identical}/${report.story.total}`,
  replay: `${report.replay.identical}/${report.replay.total}`,
  crossload: `${report.crossload.identical}/${report.crossload.total}`,
  rawSaveJsonByteExact: `${rawSaveExact}/${rawSaveTotal}`,
  unknownOps: totalUnknown,
  unhandledOps: totalUnhandled,
  randomCalls,
  manifestChecked,
  manifestMismatches: manifestMismatch.length,
  manifestSkipped,
  totals: manifest.totals,
};
writeFile(path.join(outDir, 'report.json'), JSON.stringify({ summary, report }, null, 2));
console.log('[parity] summary', JSON.stringify(summary));
for (const g of Object.keys(report)) for (const d of report[g].diffs.slice(0, 10)) console.log(`[parity] DIFF ${g}: ${d}`);
if (manifestMismatch.length) console.log(`[parity] manifest mismatches: ${manifestMismatch.slice(0, 10).join(', ')}`);
await assets.close();
if (manifestSkipped) console.log(`[parity] manifest check skipped: ${manifestSkipped}`);
const failed =
  (haveKotlin && !allIdentical) ||
  (haveKotlin && rawSaveExact !== rawSaveTotal) ||
  manifestMismatch.length > 0 ||
  totalUnknown > 0 ||
  totalUnhandled > 0 ||
  randomCalls > 0;
process.exit(failed ? 1 : 0);
