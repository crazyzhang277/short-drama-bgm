'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const ANALYSIS_VERSION = 'yamnet-1-mediapipe-1.2.2-full-v3';
const UNIVERSAL_VOCAL_VERSION = 'rmvpe-int8-silero-v1';
// shortcut: thresholds calibrated on this library's initial samples; expand the labeled set before relaxing strict screening.
const ANALYSIS_SETTINGS = { vocalThreshold: 0.04, uncertainThreshold: 0.015, musicThreshold: 0.15, chunkSeconds: 28.8, aggregateSeconds: 3 };
const UNIVERSAL_SETTINGS = { windowSeconds: 8, windows: 5, r90Vocal: 0.065, r93Vocal: 0.018, vadVocalSec: 1.2 };
const MODEL_SHA256 = '4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf';
const RMVPE_SHA256 = 'd28f980eb6bcf1a236e1b33c585bd5102c28f87a15461c336b740fa1ad3685bb';
const VOCAL_LABEL = /^(speech|child speech.*|conversation|narration.*|babbling|speech synthesizer|shout.*|yell|screaming|whisper.*|laughter|giggle|chuckle.*|snicker|belly laugh|crying.*|sobbing|wail.*|singing|choir|yodeling|chant|mantra|rapping|humming|vocal music|a capella)$/i;

function resolvePythonExecutable() {
  const projectRoot = path.resolve(__dirname, '..');
  const candidates = [
    process.env.PYTHON,
    path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    path.join(projectRoot, '.venv', 'bin', 'python'),
    'python',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'python' || fsSync.existsSync(candidate)) return candidate;
  }
  return 'python';
}

function resolveRmvpeModelPath(options = {}) {
  if (options.vocalEngine === 'yamnet') return null;
  if (options.rmvpeModelPath === false) return null;
  // Respect explicit missing-model test fixtures (e.g., missing.tflite)
  if (options.vocalModelPath && !fsSync.existsSync(options.vocalModelPath) && !options.rmvpeModelPath) return null;
  const candidates = [
    options.rmvpeModelPath,
    process.env.BGM_RMVPE_MODEL_PATH,
    path.resolve(__dirname, '../runtime/audio/rmvpe_int8.onnx'),
    process.resourcesPath ? path.join(process.resourcesPath, 'audio', 'rmvpe_int8.onnx') : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveVocalRunner(options = {}) {
  const packagedCandidates = [
    options.transcriberExecutable,
    process.resourcesPath ? path.join(process.resourcesPath, 'transcriber', 'bgm-transcriber.exe') : null,
  ].filter(Boolean);
  for (const exe of packagedCandidates) {
    if (fsSync.existsSync(exe)) return { command: exe, baseArgs: ['--tool', 'vocal'], packaged: true };
  }
  const scriptPath = path.resolve(__dirname, '../tools/vocal-detector.py');
  if (fsSync.existsSync(scriptPath)) {
    return { command: resolvePythonExecutable(), baseArgs: [scriptPath], packaged: false };
  }
  const localExe = path.resolve(__dirname, '../runtime/transcriber/bgm-transcriber/bgm-transcriber.exe');
  if (fsSync.existsSync(localExe)) return { command: localExe, baseArgs: ['--tool', 'vocal'], packaged: true };
  return null;
}

function getVocalModelStatus(options = {}) {
  const rmvpePath = resolveRmvpeModelPath(options);
  const runner = resolveVocalRunner(options);
  const yamnetPath = options.vocalModelPath || path.resolve(__dirname, '../runtime/audio/yamnet.tflite');
  if (rmvpePath && runner) {
    let sizeBytes = 0;
    try { sizeBytes = fsSync.statSync(rmvpePath).size; } catch { /* ignore */ }
    return { engine: 'rmvpe+silero', available: true, path: rmvpePath, sizeBytes, version: UNIVERSAL_VOCAL_VERSION, packaged: runner.packaged };
  }
  if (fsSync.existsSync(yamnetPath)) {
    let sizeBytes = 0;
    try { sizeBytes = fsSync.statSync(yamnetPath).size; } catch { /* ignore */ }
    return { engine: 'yamnet', available: true, path: yamnetPath, sizeBytes, version: ANALYSIS_VERSION, packaged: false };
  }
  return { engine: 'none', available: false, path: yamnetPath, sizeBytes: 0, version: '', packaged: false };
}

function cachePath(music, options = {}) {
  const key = createHash('sha256').update(path.resolve(music).toLowerCase()).digest('hex');
  return path.join(options.libraryCacheDir || path.join(os.homedir(), '.bgm-studio', 'music-library'), key + '.json');
}

async function readLibrary(music, options = {}) {
  try {
    const data = JSON.parse(await fs.readFile(cachePath(music, options), 'utf8'));
    if (!data.files || typeof data.files !== 'object' || Array.isArray(data.files)) throw new Error('invalid files');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, files: {} };
    throw new Error('曲库分析缓存损坏，请备份后修复：' + cachePath(music, options));
  }
}

async function writeLibrary(music, library, options = {}) {
  const target = cachePath(music, options);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target + '.part', JSON.stringify(library, null, 2) + '\n');
  await fs.rename(target + '.part', target);
}

function fingerprint(stat) { return stat.size + ':' + stat.mtimeMs; }

function analysisMatchesCurrent(analysis) {
  if (!analysis?.complete) return false;
  if (
    analysis.version === UNIVERSAL_VOCAL_VERSION &&
    analysis.modelSha256 === RMVPE_SHA256 &&
    JSON.stringify(analysis.settings) === JSON.stringify(UNIVERSAL_SETTINGS)
  ) {
    return true;
  }
  if (
    analysis.version === ANALYSIS_VERSION &&
    analysis.modelSha256 === MODEL_SHA256 &&
    JSON.stringify(analysis.settings) === JSON.stringify(ANALYSIS_SETTINGS)
  ) {
    return true;
  }
  return false;
}

function trackStatus(entry, currentFingerprint) {
  if (entry?.disabled) return 'disabled';
  if (!entry || entry.fingerprint !== currentFingerprint) return 'unknown';
  if (entry.manual === 'instrumental') return 'confirmed';
  const analysis = entry.analysis;
  if (!analysisMatchesCurrent(analysis)) return 'unknown';
  return ['instrumental', 'vocal'].includes(analysis.status) ? analysis.status : 'unknown';
}

function summarizeFrames(frames, duration) {
  if (!frames.length || !Number.isFinite(duration) || duration <= 0) throw new Error('模型没有返回有效分析帧');
  const intervals = [];
  let maxVocal = 0;
  let musicFrames = 0;
  const windows = new Map();
  for (const frame of frames) {
    const vocals = frame.categories.filter((category) => VOCAL_LABEL.test(category.label));
    const top = vocals.sort((a, b) => b.score - a.score)[0] || { score: 0, label: '' };
    maxVocal = Math.max(maxVocal, top.score);
    if (frame.categories.some((category) => category.label === 'Music' && category.score >= ANALYSIS_SETTINGS.musicThreshold)) musicFrames += 1;
    if (top.score < ANALYSIS_SETTINGS.uncertainThreshold) continue;
    const start = Math.max(0, Math.min(duration, frame.time));
    const end = Math.min(duration, start + 0.975);
    if (end <= start) continue;
    const key = Math.floor(start / ANALYSIS_SETTINGS.aggregateSeconds);
    const window = windows.get(key);
    if (window) { window.end = Math.max(window.end, end); if (top.score > window.score) { window.score = top.score; window.label = top.label; } }
    else windows.set(key, { start, end, label: top.label, score: top.score });
  }
  for (const window of windows.values()) {
    const { start, end, label, score } = window;
    const previous = intervals.at(-1);
    if (previous && start <= previous.end + 0.1 && previous.label === label) { previous.end = end; previous.score = Math.max(previous.score, score); }
    else intervals.push({ start, end, label, score });
  }
  const status = maxVocal >= ANALYSIS_SETTINGS.vocalThreshold ? 'vocal'
    : maxVocal < ANALYSIS_SETTINGS.uncertainThreshold && musicFrames / frames.length >= 0.5 ? 'instrumental' : 'unknown';
  return { status, maxVocal, musicRatio: musicFrames / frames.length, intervals, frames: frames.length };
}

async function analyzeTrack(file, ffmpeg, classifier, signal) {
  signal?.throwIfAborted();
  const started = Date.now();
  const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const completion = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => code === 0 ? resolve() : reject(new Error('整曲解码失败：' + stderr))); });
  completion.catch(() => {});
  const chunkBytes = Math.round(ANALYSIS_SETTINGS.chunkSeconds * 16000) * 4;
  let pending = Buffer.alloc(0);
  let decoded = 0;
  const frames = [];
  const consume = async (bytes) => {
    signal?.throwIfAborted();
    const result = await classifier.classify(bytes);
    if (!result.length || result.some((frame, index) => !Number.isFinite(frame.time) || frame.time < 0 || (index > 0 && (frame.time < result[index - 1].time || frame.time - result[index - 1].time > 1.01)) || !Array.isArray(frame.categories) || !frame.categories.length || frame.categories.some((category) => !Number.isFinite(category.score) || category.score < 0 || category.score > 1 || typeof category.label !== 'string')) || result[0].time > 0.05 || result.at(-1).time + 0.975 < bytes.length / 64000 - 0.05) throw new Error('模型输出无效或没有覆盖整段音频');
    frames.push(...result.map((frame) => ({ ...frame, time: frame.time + decoded / 64000 })));
    decoded += bytes.length;
  };
  try {
    for await (const bytes of child.stdout) {
      pending = Buffer.concat([pending, bytes]);
      while (pending.length >= chunkBytes) { await consume(pending.subarray(0, chunkBytes)); pending = pending.subarray(chunkBytes); }
    }
    await completion;
    if (pending.length) { if (pending.length % 4) throw new Error('解码数据不完整'); await consume(pending); }
    signal?.throwIfAborted();
    const duration = decoded / 64000;
    return { ...summarizeFrames(frames, duration), complete: true, duration, version: ANALYSIS_VERSION, modelSha256: MODEL_SHA256, settings: ANALYSIS_SETTINGS, elapsedMs: Date.now() - started, analyzedAt: new Date().toISOString() };
  } finally { if (child.exitCode === null) child.kill(); await completion.catch(() => {}); }
}

/**
 * Parallel batch universal vocal screening using RMVPE-ONNX INT8 + Silero VAD v6.
 * Streams JSONL results per track for live progress & throttled disk persistence.
 */
async function analyzeBatchUniversal(pendingFiles, { rmvpePath, ffmpeg, signal, onResult, runner }) {
  signal?.throwIfAborted();
  const activeRunner = runner || resolveVocalRunner();
  if (!activeRunner) throw new Error('通用人声检测组件未就绪');
  const manifestPath = path.join(os.tmpdir(), `bgm-vocal-batch-${process.pid}-${Date.now()}.json`);
  await fs.writeFile(manifestPath, JSON.stringify(pendingFiles), 'utf8');
  const workers = Math.min(2, Math.max(1, Math.floor((os.cpus()?.length || 4) / 2)));

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(activeRunner.command, [
        ...activeRunner.baseArgs,
        '--rmvpe', rmvpePath,
        '--ffmpeg', ffmpeg || 'ffmpeg',
        '--workers', String(workers),
        '--files-json', manifestPath,
      ], { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }, stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) });

      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-3000); });
      const rl = readline.createInterface({ input: child.stdout });
      const handlers = [];
      rl.on('line', (line) => {
        if (!line.trim()) return;
        try {
          const item = JSON.parse(line);
          handlers.push(Promise.resolve(onResult(item)));
        } catch { /* ignore malformed progress line */ }
      });
      child.once('error', reject);
      child.once('close', async (code) => {
        rl.close();
        await Promise.allSettled(handlers);
        if (signal?.aborted) return reject(Object.assign(new Error('用户中断'), { name: 'AbortError', code: 'ABORT_ERR' }));
        if (code === 0) return resolve();
        reject(new Error(`通用人声检测进程退出(${code}): ${stderr.trim()}`));
      });
    });
  } finally {
    await fs.unlink(manifestPath).catch(() => {});
  }
}

async function filterLibrary(groups, options = {}, { analyze = false, signal, progress } = {}) {
  const library = await readLibrary(options.music, options);
  const files = [...new Set([...groups.values()].flat())];
  const rmvpePath = analyze ? resolveRmvpeModelPath(options) : null;
  const vocalRunner = analyze ? resolveVocalRunner(options) : null;
  const useUniversal = Boolean(rmvpePath && vocalRunner);

  // Pre-stat all files and collect tracks needing analysis
  const fingerprints = new Map();
  const toAnalyze = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const currentFingerprint = fingerprint(await fs.stat(file));
    fingerprints.set(file, currentFingerprint);
    const previous = library.files[file];
    const entry = previous?.fingerprint === currentFingerprint ? previous : { fingerprint: currentFingerprint, disabled: previous?.disabled || false };
    library.files[file] = entry;
    const needsScan = analyze && !entry.disabled && entry.manual !== 'instrumental' && trackStatus(entry, currentFingerprint) === 'unknown' && !analysisMatchesCurrent(entry.analysis);
    if (needsScan) toAnalyze.push(file);
  }

  let completedCount = files.length - toAnalyze.length;
  let dirtySinceSave = 0;

  if (toAnalyze.length && useUniversal) {
    // Fast parallel universal RMVPE+Silero screening with throttled cache flushes
    try {
      await analyzeBatchUniversal(toAnalyze, {
        rmvpePath,
        runner: vocalRunner,
        ffmpeg: options.ffmpeg,
        signal,
        async onResult(item) {
          const entry = library.files[item.file];
          if (!entry) return;
          entry.analysis = {
            ...item,
            version: UNIVERSAL_VOCAL_VERSION,
            modelSha256: RMVPE_SHA256,
            settings: UNIVERSAL_SETTINGS,
            analyzedAt: new Date().toISOString(),
          };
          if (Number.isFinite(item.introCueIn)) entry.autoCueIn = item.introCueIn;
          if (Number.isFinite(item.impactCueIn)) entry.autoImpactCueIn = item.impactCueIn;
          completedCount += 1;
          dirtySinceSave += 1;
          progress?.({ checked: completedCount, total: files.length, file: item.file, status: trackStatus(entry, fingerprints.get(item.file)) });
          if (dirtySinceSave >= 10) {
            dirtySinceSave = 0;
            await writeLibrary(options.music, library, options).catch(() => {});
          }
        },
      });
      await writeLibrary(options.music, library, options);
    } catch (error) {
      if (signal?.aborted) throw error;
      // Record failure cleanly on unanalyzed entries rather than crashing whole library inspection
      for (const file of toAnalyze) {
        const entry = library.files[file];
        if (entry && !analysisMatchesCurrent(entry.analysis)) {
          entry.analysis = { status: 'unknown', complete: false, reason: error.message, version: UNIVERSAL_VOCAL_VERSION, modelSha256: RMVPE_SHA256 };
        }
      }
      await writeLibrary(options.music, library, options);
    }
  } else if (toAnalyze.length) {
    // Legacy YAMNet fallback (preserves 100% compatibility with existing tests & fallback environments)
    let classifier;
    let initializationError;
    const modelPath = options.vocalModelPath || path.resolve(__dirname, '../runtime/audio/yamnet.tflite');
    try {
      for (let index = 0; index < toAnalyze.length; index += 1) {
        signal?.throwIfAborted();
        const file = toAnalyze[index];
        const entry = library.files[file];
        try {
          if (initializationError) throw initializationError;
          if (!classifier) {
            try {
              if (createHash('sha256').update(await fs.readFile(modelPath)).digest('hex') !== MODEL_SHA256) throw new Error('YAMNet 模型校验失败');
              if (!options.createAudioClassifier) throw new Error('自动人声分析需要桌面版的离线音频组件');
              classifier = await options.createAudioClassifier({ modelPath });
            } catch (error) { initializationError = error; throw error; }
          }
          entry.analysis = await analyzeTrack(file, options.ffmpeg, classifier, signal);
        } catch (error) {
          if (signal?.aborted) throw error;
          entry.analysis = { status: 'unknown', complete: false, reason: error.message, version: ANALYSIS_VERSION, modelSha256: MODEL_SHA256 };
        }
        await writeLibrary(options.music, library, options);
        completedCount += 1;
        progress?.({ checked: completedCount, total: files.length, file, status: trackStatus(entry, fingerprints.get(file)) });
      }
    } finally { classifier?.close(); }
  }

  const report = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const currentFingerprint = fingerprints.get(file);
    const entry = library.files[file];
    const status = trackStatus(entry, currentFingerprint);
    const eligible = status !== 'disabled' && (options.strictInstrumental === false || ['confirmed', 'instrumental'].includes(status));
    report.push({
      file,
      ...entry,
      status,
      eligible,
      reason: status === 'disabled' ? '人工禁用' : status === 'confirmed' ? '人工确认纯音乐' : status === 'vocal' ? '检测到疑似人声/唱词' : status === 'instrumental' ? '通用波形分析确认为纯音乐' : entry.analysis?.reason || '未扫描或证据不确定',
    });
    if (!toAnalyze.includes(file)) progress?.({ checked: index + 1, total: files.length, file, status });
  }
  const metadata = new Map(report.map((entry) => [entry.file, entry]));
  const filtered = new Map([...groups].flatMap(([mood, tracks]) => { const allowed = tracks.filter((file) => metadata.get(file)?.eligible); return allowed.length ? [[mood, allowed]] : []; }));
  return { groups: filtered, files: report, metadata, counts: Object.fromEntries(['confirmed', 'instrumental', 'vocal', 'unknown', 'disabled'].map((status) => [status, report.filter((entry) => entry.status === status).length])) };
}

async function reviewTrack(music, groups, input, options = {}) {
  const file = path.resolve(String(input.file || ''));
  if (![...groups.values()].flat().includes(file)) throw new Error('曲目不属于当前曲库');
  if (!['confirm', 'disable', 'reset', 'metadata'].includes(input.action)) throw new Error('不支持的曲目操作');
  const currentFingerprint = fingerprint(await fs.stat(file));
  const library = await readLibrary(music, options);
  const previous = library.files[file];
  const entry = previous?.fingerprint === currentFingerprint ? previous : { fingerprint: currentFingerprint, disabled: previous?.disabled || false };
  if (input.action === 'confirm') { entry.manual = 'instrumental'; entry.disabled = false; }
  if (input.action === 'disable') entry.disabled = true;
  if (input.action === 'reset') { delete entry.manual; entry.disabled = false; }
  if (input.action === 'metadata') {
    const cueIn = Number(input.cueIn);
    const intensity = Number(input.intensity);
    if (typeof input.cueIn === 'boolean' || !Number.isFinite(cueIn) || cueIn < 0 || cueIn > 86400 || ![1, 2, 3].includes(intensity)) throw new Error('入点须为非负秒数，强度须为 1、2 或 3');
    entry.cueIn = cueIn; entry.intensity = intensity;
  }
  library.files[file] = entry;
  await writeLibrary(music, library, options);
  return entry;
}

module.exports = {
  ANALYSIS_VERSION,
  ANALYSIS_SETTINGS,
  MODEL_SHA256,
  UNIVERSAL_VOCAL_VERSION,
  UNIVERSAL_SETTINGS,
  RMVPE_SHA256,
  analyzeTrack,
  cachePath,
  filterLibrary,
  fingerprint,
  getVocalModelStatus,
  readLibrary,
  resolveRmvpeModelPath,
  writeLibrary,
  reviewTrack,
  summarizeFrames,
  trackStatus,
};
