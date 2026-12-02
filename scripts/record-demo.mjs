#!/usr/bin/env node
/* global process, console, setTimeout, fetch, window, document, localStorage */
/**
 * Records the README demo, reproducibly: builds the app into a temporary directory, serves it on
 * port 4188, drives it with Playwright while recording a video, and turns the video into
 * docs/media/demo.gif. It also saves docs/media/screenshot.png (light) and screenshot-dark.png.
 *
 *   npm run demo:record
 *
 * packages/app/dist and port 4173 are left alone, so the Playwright e2e suite can run at the same
 * time. The build (dist-demo), the video and the frames all live in one work directory under the
 * OS temp dir, which is removed when the script ends, fails or is interrupted (Ctrl+C, Ctrl+Break,
 * SIGTERM), so nothing is left behind in the repository or on the port.
 *
 * The video is decoded into PNG frames by ffmpeg (the build Playwright bundles, or FFMPEG_PATH,
 * or ffmpeg on PATH) and scripts/gif.mjs encodes the GIF: no dithering, only the pixels that
 * change get redrawn, and the result is the same on every machine. With --ffmpeg-gif a full
 * ffmpeg (FFMPEG_PATH or PATH; Playwright's has no GIF muxer) encodes it instead, with a palette
 * pass; its dithering makes the file about three times larger. Either way the GIF is re-encoded
 * smaller when it comes out above 4 MB.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GifBuilder, decodePng } from './gif.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(root, 'packages', 'app');
/** The build goes in <work dir>/dist-demo, never in packages/app. */
const OUT_DIR = 'dist-demo';
const media = path.join(root, 'docs', 'media');
const example = path.join(root, 'examples', 'aws-three-tier.mmd');

const PORT = 4188;
const URL = `http://localhost:${PORT}/`;
const SIZE = { width: 1280, height: 800 };
/** Long enough for viewers to read what changed in the editor. */
const PAUSE = 600;
const GIF_LIMIT = 4 * 1024 * 1024;
/**
 * For scripts/gif.mjs: how different a pixel must be from the one on screen to be redrawn
 * (GIF_TOLERANCE in the environment overrides it). Keep it small: light group backgrounds differ
 * from white by only a few levels, and with a larger value they linger as ghosts after a pan.
 */
const GIF_TOLERANCE = Number(process.env.GIF_TOLERANCE ?? 2);
/** `--keep` leaves the work directory (video, frames) in place and prints where it is. */
const KEEP = process.argv.includes('--keep');
/** `--ffmpeg-gif` encodes with ffmpeg's palettegen/paletteuse instead of scripts/gif.mjs. */
const FFMPEG_GIF = process.argv.includes('--ffmpeg-gif');
/** Tried in order until the GIF fits under GIF_LIMIT. */
const GIF_QUALITY = [
  { fps: 12, width: 960 },
  { fps: 10, width: 800 },
  { fps: 8, width: 720 },
];

/** The node the demo drags, and the label it retypes: both in examples/aws-three-tier.mmd. */
const DRAGGED = 'internet';
const DRAG_PX = 120;
const OLD_LABEL = 'Redis cache';
const NEW_LABEL = 'Redis cluster';

const require = createRequire(import.meta.url);
const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');

const log = (msg) => console.log(`[demo] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Cleanup ----------

/**
 * What a run holds while it is going: the work directory (build, video, frames), the preview
 * server and the browser. The `finally` in main() and the signal handler both tear it down
 * through the same functions, which can run twice.
 */
const live = { work: null, preview: null, browser: null };

function stopPreview() {
  const preview = live.preview;
  live.preview = null;
  if (preview && preview.exitCode === null && !preview.killed) preview.kill();
}

/** Removes the build always and, unless --keep, the whole work directory. */
function removeWork() {
  const work = live.work;
  live.work = null;
  if (!work) return;
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
  rmSync(path.join(work, OUT_DIR), options);
  if (KEEP) log(`kept ${work}`);
  else rmSync(work, options);
}

let interrupted = false;

/** Ctrl+C and friends: closes the browser (it holds the video file), then cleans up and exits. */
async function interrupt(signal) {
  if (interrupted) return;
  interrupted = true;
  log(`${signal}: cleaning up`);
  try {
    await Promise.race([live.browser?.close(), sleep(5000)]);
  } catch {
    // it is going away either way (Playwright also kills it on exit)
  }
  stopPreview();
  removeWork();
  process.exit(130);
}

// ---------- Build and serve ----------

/** `playwright` when it is installed, else the copy `@playwright/test` ships. */
async function loadChromium() {
  for (const pkg of ['playwright', '@playwright/test']) {
    try {
      const mod = await import(pkg);
      if (mod.chromium) return mod.chromium;
    } catch {
      // try the next one
    }
  }
  throw new Error('Neither "playwright" nor "@playwright/test" is installed');
}

/** Runs the local vite binary (the one `npx vite ...` picks) and waits for it to finish. */
function vite(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [viteBin, ...args], { cwd: appDir, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`vite ${args.join(' ')} exited with ${code}`)),
    );
  });
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

/** Starts `vite preview` on the demo build and resolves once it answers on PORT. */
async function startPreview(build) {
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--outDir', build, '--port', String(PORT), '--strictPort'],
    { cwd: appDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  live.preview = child;
  let output = '';
  let exited = null;
  child.stdout.on('data', (d) => (output += stripAnsi(String(d))));
  child.stderr.on('data', (d) => (output += stripAnsi(String(d))));
  child.on('exit', (code) => (exited = code ?? 'signal'));

  const deadline = Date.now() + 60_000;
  let seenUrl = false;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`vite preview exited early (${exited}):\n${output}`);
    seenUrl ||= new RegExp(`https?://[^\\s]+:${PORT}/`).test(output);
    if (seenUrl) {
      try {
        const res = await fetch(URL);
        if (res.ok) return child;
      } catch {
        // not listening yet
      }
    }
    await sleep(200);
  }
  stopPreview();
  throw new Error(`vite preview did not come up on ${URL} within 60 s:\n${output}`);
}

// ---------- ffmpeg ----------

/** An environment variable the way playwright-core reads it: also from npm's config prefixes. */
const fromEnv = (env, name) =>
  env[name] ??
  env[`npm_config_${name.toLowerCase()}`] ??
  env[`npm_package_config_${name.toLowerCase()}`];

/**
 * Where Playwright keeps its browsers and ffmpeg, resolved the way playwright-core does:
 * PLAYWRIGHT_BROWSERS_PATH=0 means <playwright-core>/.local-browsers, a relative value is
 * taken from INIT_CWD (npm's) or the cwd, and the default is the platform's cache directory.
 */
export function playwrightCacheDir(env = process.env, platform = process.platform) {
  const value = fromEnv(env, 'PLAYWRIGHT_BROWSERS_PATH');
  if (value === '0') {
    const core = path.dirname(require.resolve('playwright-core/package.json'));
    return path.join(core, '.local-browsers');
  }
  if (value) return path.resolve(fromEnv(env, 'INIT_CWD') || process.cwd(), value);
  const home = os.homedir();
  const cache =
    platform === 'win32'
      ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Caches')
        : env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cache, 'ms-playwright');
}

/** The ffmpeg builds Playwright downloaded, newest first (ffmpeg-win64.exe, ffmpeg-mac, ...). */
function bundledFfmpegs() {
  const cache = playwrightCacheDir();
  const preferred = {
    win32: 'ffmpeg-win64.exe',
    darwin: process.arch === 'arm64' ? 'ffmpeg-mac-arm64' : 'ffmpeg-mac',
    linux: process.arch === 'arm64' ? 'ffmpeg-linux-arm64' : 'ffmpeg-linux',
  }[process.platform];
  const list = (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const found = [];
  const builds = list(cache)
    .filter((d) => /^ffmpeg-\d+$/.test(d))
    .sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)));
  for (const build of builds) {
    const dir = path.join(cache, build);
    const files = list(dir).filter((f) => /^ffmpeg(-|\.|$)/.test(f) && !/\.(txt|md)$/i.test(f));
    const pick = files.includes(preferred) ? preferred : files[0];
    if (pick) found.push(path.join(dir, pick));
  }
  return found;
}

/**
 * Picks an ffmpeg: FFMPEG_PATH, then Playwright's, then ffmpeg on PATH. `gif` says whether it
 * has the GIF muxer (Playwright's minimal build only decodes the video and writes PNG frames).
 * With --ffmpeg-gif only a build that encodes GIF will do.
 */
function findFfmpeg() {
  const candidates = [process.env.FFMPEG_PATH, ...bundledFfmpegs(), 'ffmpeg'].filter(Boolean);
  for (const candidate of candidates) {
    const r = spawnSync(candidate, ['-hide_banner', '-muxers'], { encoding: 'utf8' });
    if (r.error || r.status !== 0) continue;
    const gif = /^\s*.?E.?\s+gif\s/m.test(r.stdout);
    if (gif || !FFMPEG_GIF) return { path: candidate, gif };
  }
  throw new Error(
    FFMPEG_GIF
      ? 'No ffmpeg with a GIF muxer found: set FFMPEG_PATH or put a full ffmpeg on PATH'
      : 'No ffmpeg found: set FFMPEG_PATH, put ffmpeg on PATH, or run "npx playwright install ffmpeg"',
  );
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0)
    throw new Error(`${path.basename(cmd)} exited with ${r.status}:\n${r.stderr}`);
  return r;
};

const hms = (m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);

/** webm -> gif in one ffmpeg run with a two-pass palette; returns the size and duration. */
function encodeWithFfmpeg(ffmpeg, webm, gif, { fps, width }) {
  const vf = `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;
  const r = run(ffmpeg, [
    ...['-y', '-hide_banner', '-loglevel', 'error', '-stats'],
    ...['-i', webm, '-vf', vf, '-loop', '0', gif],
  ]);
  const times = [...r.stderr.matchAll(/time=(\d+):(\d+):(\d+\.?\d*)/g)];
  const duration = times.length ? hms(times[times.length - 1]) : NaN;
  return { size: statSync(gif).size, duration };
}

/**
 * webm -> PNG frames with ffmpeg (Playwright's decodes VP9 and writes PNG, nothing more) -> gif
 * with scripts/gif.mjs. Returns the size and duration.
 */
function encodeFromFrames(ffmpeg, webm, gif, { fps, width }, work) {
  const dir = path.join(work, `frames-${fps}-${width}`);
  mkdirSync(dir, { recursive: true });
  run(ffmpeg, [
    ...['-y', '-hide_banner', '-loglevel', 'error', '-i', webm],
    ...['-r', String(fps), '-vf', `scale=${width}:-1`, '-pix_fmt', 'rgb24'],
    ...['-f', 'image2', path.join(dir, 'f%06d.png')],
  ]);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.png'))
    .sort()
    .map((f) => path.join(dir, f));
  if (!files.length) throw new Error('ffmpeg produced no frames');
  const frame = (i) => decodePng(readFileSync(files[i]));
  const first = frame(0);
  const builder = new GifBuilder({
    width: first.width,
    height: first.height,
    tolerance: GIF_TOLERANCE,
  });
  // Every other frame is plenty for the palette: the UI's colors hardly change between frames.
  for (let i = 0; i < files.length; i += 2) builder.sample(frame(i).rgb);
  builder.finishPalette();
  // Integer delays (1/100 s) that still add up to the exact duration.
  const at = (i) => Math.round((i * 100) / fps);
  for (let i = 0; i < files.length; i++) builder.addFrame(frame(i).rgb, at(i + 1) - at(i));
  writeFileSync(gif, builder.finish());
  return { size: statSync(gif).size, duration: files.length / fps };
}

// ---------- Browser steps ----------

/** Runs in the page before the app: preferences, and a hook to the CodeMirror view. */
function pageSetup() {
  localStorage.setItem('opsdraw:language', 'en');
  // A 1280 px window is tight for four panes: the palette and inspector start as rails so the
  // code and the canvas get the room. Both are one click away, as in the real app.
  localStorage.setItem(
    'opsdraw:layout',
    JSON.stringify({ sizes: { editor: 400 }, collapsed: { palette: true, inspector: true } }),
  );
  /** The CodeMirror EditorView behind .cm-content, found the way e2e/app.spec.ts does. */
  window.__demoEditor = () => {
    const content = document.querySelector('.cm-content');
    return content?.cmTile?.root?.view ?? content?.cmView?.view ?? null;
  };
}

/** The whole editor text (CodeMirror only renders the lines in view). */
const editorDoc = (page) =>
  page.evaluate(
    () =>
      window.__demoEditor()?.state.doc.toString() ??
      [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
  );

/** Replaces the editor text, like a paste: the same steps as setEditorText in e2e/app.spec.ts. */
async function setEditorText(page, text) {
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(text);
}

const nodeCount = (page, n) =>
  page.waitForFunction((n) => document.querySelectorAll('.react-flow__node').length === n, n);

const posPattern = (id) => new RegExp(`%% @pos ${id} -?\\d+ -?\\d+`);

async function record(chromium, videoDir) {
  const text = await readFile(example, 'utf8');
  const nodes = text.split('\n').filter((l) => /^\s*(service|group|junction)\s/.test(l)).length;

  // Signals are handled here (see interrupt), not by Playwright's own handlers.
  const browser = await chromium.launch({
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  live.browser = browser;
  try {
    const context = await browser.newContext({
      viewport: SIZE,
      deviceScaleFactor: 1,
      colorScheme: 'light',
      recordVideo: { dir: videoDir, size: SIZE },
    });
    await context.addInitScript(pageSetup);
    const page = await context.newPage();
    const videoPath = page.video() ? await page.video().path() : null;

    log(`opening ${URL}`);
    await page.goto(URL);
    await page.locator('.react-flow__node').first().waitFor();
    await sleep(PAUSE);

    log('loading examples/aws-three-tier.mmd into the editor');
    await setEditorText(page, text);
    await nodeCount(page, nodes);
    // The canvas refits a freshly opened file on its own; typed text keeps the old view, so press
    // the fit-view control as a person would.
    await page.locator('.react-flow__controls-fitview').click();
    // Back to the top of the file, where the declarations are, for the screenshot.
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+Home');
    await sleep(PAUSE);
    await page.screenshot({ path: path.join(media, 'screenshot.png') });
    log('saved screenshot.png');
    // The %% @pos lines are at the end of the file: show them while the node moves.
    await page.keyboard.press('ControlOrMeta+End');

    log(`dragging "${DRAGGED}" ${DRAG_PX} px`);
    const before = (await editorDoc(page)).match(posPattern(DRAGGED))?.[0];
    if (!before) throw new Error(`No %% @pos line for "${DRAGGED}" in the editor`);
    const node = page.locator(`.react-flow__node[data-id="${DRAGGED}"]`);
    const box = await node.boundingBox();
    if (!box) throw new Error(`Node "${DRAGGED}" is not on the canvas`);
    await sleep(PAUSE);
    const x = box.x + box.width / 2;
    const y = box.y + 12;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + DRAG_PX, { steps: 24 });
    await page.mouse.up();
    await page.waitForFunction(
      ({ before, pattern }) => {
        const doc =
          window.__demoEditor()?.state.doc.toString() ??
          document.querySelector('.cm-content')?.textContent ??
          '';
        const line = doc.match(new RegExp(pattern))?.[0];
        return !!line && line !== before;
      },
      { before, pattern: posPattern(DRAGGED).source },
    );
    log(`  ${before}  ->  ${(await editorDoc(page)).match(posPattern(DRAGGED))?.[0]}`);
    await sleep(PAUSE);

    log(`retyping the label "${OLD_LABEL}" as "${NEW_LABEL}"`);
    await page.locator('.cm-content').click();
    const found = await page.evaluate((label) => {
      const view = window.__demoEditor();
      if (!view) return false;
      const at = view.state.doc.toString().indexOf(label);
      if (at < 0) return false;
      view.dispatch({ selection: { anchor: at, head: at + label.length }, scrollIntoView: true });
      view.focus();
      return true;
    }, OLD_LABEL);
    if (!found) throw new Error(`"${OLD_LABEL}" is not in the editor`);
    await page.keyboard.type(NEW_LABEL, { delay: 70 });
    await page.locator('.react-flow__node').filter({ hasText: NEW_LABEL }).first().waitFor();
    await sleep(PAUSE * 2);

    log('switching to the dark theme');
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await page.locator('html[data-theme="dark"]').waitFor();
    await sleep(PAUSE);
    await page.screenshot({ path: path.join(media, 'screenshot-dark.png') });
    log('saved screenshot-dark.png');
    await sleep(PAUSE * 2);

    await context.close(); // finishes writing the video
    return videoPath;
  } finally {
    live.browser = null;
    await browser.close();
  }
}

// ---------- Main ----------

async function main() {
  const chromium = await loadChromium();
  const ffmpeg = findFfmpeg();
  log(`ffmpeg: ${ffmpeg.path}`);
  log(`GIF encoder: ${FFMPEG_GIF ? 'ffmpeg palettegen/paletteuse' : 'scripts/gif.mjs'}`);

  await mkdir(media, { recursive: true });
  const work = mkdtempSync(path.join(os.tmpdir(), 'opsdraw-demo-'));
  live.work = work;
  log(`work directory: ${work}`);
  try {
    const build = path.join(work, OUT_DIR);
    log(`building the app into ${build}`);
    await vite(['build', '--outDir', build, '--emptyOutDir']);
    log(`serving it on ${URL}`);
    await startPreview(build);

    const webm = await record(chromium, work);
    if (!webm) throw new Error('Playwright recorded no video');

    const gif = path.join(media, 'demo.gif');
    for (const quality of GIF_QUALITY) {
      const { size, duration } = FFMPEG_GIF
        ? encodeWithFfmpeg(ffmpeg.path, webm, gif, quality)
        : encodeFromFrames(ffmpeg.path, webm, gif, quality, work);
      log(
        `demo.gif at ${quality.fps} fps, ${quality.width} px wide: ${(size / 1024).toFixed(0)} KB, ${duration.toFixed(1)} s`,
      );
      if (size <= GIF_LIMIT) break;
      log(`  over ${GIF_LIMIT / 1024 / 1024} MB, trying a smaller encode`);
    }
    for (const f of ['demo.gif', 'screenshot.png', 'screenshot-dark.png']) {
      log(`${f}: ${(statSync(path.join(media, f)).size / 1024).toFixed(0)} KB`);
    }
  } finally {
    stopPreview();
    removeWork();
  }
}

/** True when run as a script (`node scripts/record-demo.mjs`), not when imported for its helpers. */
const isMain = (() => {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  const self = fileURLToPath(import.meta.url);
  return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
})();

if (isMain) {
  // SIGBREAK is Ctrl+Break on Windows; SIGTERM and SIGHUP are for kill and a closed terminal.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(signal, () => void interrupt(signal));
  }
  main().catch((err) => {
    if (interrupted) return;
    console.error(err);
    process.exitCode = 1;
  });
}
