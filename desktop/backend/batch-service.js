'use strict';

const fs = require('node:fs/promises');
const { constants: fsConstants, createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { AUDIO_EXTENSIONS, DEFAULT_TRANSITION_FADE_SECONDS, VIDEO_EXTENSIONS, inspectMusicCatalog, normalizeOutputVideoPattern, resolveOutputVideoStem, runBatch, runTranscriber, scanMusic, scanVideos } = require('../../src/mvp');
const { filterLibrary, getVocalModelStatus, readLibrary, writeLibrary, reviewTrack } = require('../../src/music-library');
const { getSemanticModelStatus } = require('../../src/semantic-matcher');
const { SCENE_DETECTOR_VERSION, isTrueSceneTransition, detectMultiModalScenes } = require('../../src/scene-detector');
const { buildWebAiPrompt, parseWebAiPlan, loadStoryPlans, saveStoryPlans, SUBCAT_TO_LEGACY_MOOD } = require('../../src/story-planner');

const DEFAULTS = {
  videos: '',
  music: '',
  output: path.join(os.homedir(), 'Documents', '自动配 BGM Studio', 'output'),
  modelPath: process.env.FASTER_WHISPER_MODEL || 'small',
  language: process.env.FASTER_WHISPER_LANGUAGE || 'auto',
  freezeTail: '0:00',
  transitionFadeEnabled: true,
  transitionFadeDuration: DEFAULT_TRANSITION_FADE_SECONDS,
  skipCompleted: true,
  minTracksPerEpisode: 1,
  scenePriority: true,
  strictInstrumental: true,
  useSemanticModel: true,
  adaptiveLoudness: true,
  smartCueIn: true,
  planningMode: 'auto',
  preflightEnabled: true,
  autoDuck: true,
  bgmVolumeDb: 0,
  outputVideoPattern: '{name}',
  maxTracksPerEpisode: 3,
  outputAudio: true,
  outputVideo: true,
  outputTimeline: true,
  outputTranscript: true,
  ffmpeg: process.env.FFMPEG || 'ffmpeg',
  ffprobe: process.env.FFPROBE || 'ffprobe',
};

let activeRun = null;
let libraryRun = null;
let webAiRun = null;
let lastRun = null;
const runLogs = [];
const toolChecks = new Map();
const durationCache = new Map();
const sceneCache = new Map();
const inFlightScenes = new Map();
const execFileAsync = promisify(execFile);

async function readCachedScenes(outputDir, episode, expectedFp) {
  if (!outputDir || !isSafeEpisodeStem(episode)) return null;
  const raw = await readJson(path.join(outputDir, '.bgm-cache', `${episode}_scenes.json`), null);
  if (!raw || raw.sceneDetectorVersion !== SCENE_DETECTOR_VERSION || !Array.isArray(raw.cuts)) return null;
  if (expectedFp && raw.videoFingerprint !== expectedFp) return null;
  return raw.cuts;
}

async function writeCachedScenes(outputDir, episode, fp, duration, cuts, frames = []) {
  if (!outputDir || !isSafeEpisodeStem(episode) || !fp || !Array.isArray(cuts)) return;
  try {
    const cacheDir = path.join(path.resolve(outputDir), '.bgm-cache');
    await fs.mkdir(cacheDir, { recursive: true });
    const targetPath = path.join(cacheDir, `${episode}_scenes.json`);
    const tmpPath = `${targetPath}.part`;
    const visualProfile = frames.map((f) => ({
      time: f.time,
      luma: Number((f.luma || 0).toFixed(1)),
      warmth: Number((f.warmth || 0).toFixed(1)),
    }));
    await fs.writeFile(
      tmpPath,
      JSON.stringify({ sceneDetectorVersion: SCENE_DETECTOR_VERSION, videoFingerprint: fp, duration: Number(duration) || 0, cuts, visualProfile }, null, 2) + '\n',
      'utf8',
    );
    await fs.rename(tmpPath, targetPath);
  } catch { /* internal preview cache is best-effort */ }
}

async function videoFingerprint(videoPath) {
  if (!videoPath) return '';
  try {
    const stat = await fs.stat(videoPath);
    if (!stat.isFile()) return '';
    return `${path.resolve(videoPath).toLowerCase()}|${stat.size}|${stat.mtimeMs}`;
  } catch {
    return '';
  }
}

async function resolveVideosRoot(videosInput) {
  const target = cleanPath(videosInput);
  if (!target) return '';
  try {
    const stat = await fs.stat(target);
    const dir = stat.isFile() ? path.dirname(path.resolve(target)) : path.resolve(target);
    return dir.toLowerCase();
  } catch {
    return '';
  }
}

async function syncHiddenCacheForVideosRoot(outputDir, videosInput) {
  if (!outputDir) return;
  const currentRoot = await resolveVideosRoot(videosInput);
  if (!currentRoot) return;
  const cacheDir = path.join(path.resolve(outputDir), '.bgm-cache');
  if (!(await exists(cacheDir))) return;
  const indexPath = path.join(cacheDir, 'index.json');
  const indexData = await readJson(indexPath, null);
  if (indexData?.videosRoot && indexData.videosRoot !== currentRoot) {
    // Switched to a different video folder: wipe stale .bgm-cache/ and stale .story-plans.json
    // (never touch user videos/audio/.mvp-state.json)
    await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
    await fs.unlink(path.join(path.resolve(outputDir), '.story-plans.json')).catch(() => {});
  }
}

async function updateHiddenCacheIndex(outputDir, videosInput, episode, fp) {
  if (!outputDir || !episode || !fp) return;
  const cacheDir = path.join(path.resolve(outputDir), '.bgm-cache');
  await fs.mkdir(cacheDir, { recursive: true });
  const indexPath = path.join(cacheDir, 'index.json');
  const indexData = (await readJson(indexPath, null)) || { videosRoot: '', episodes: {} };
  if (!indexData.episodes || typeof indexData.episodes !== 'object') indexData.episodes = {};
  const root = await resolveVideosRoot(videosInput);
  if (root) indexData.videosRoot = root;
  indexData.episodes[episode] = fp;
  await fs.writeFile(indexPath, JSON.stringify(indexData, null, 2) + '\n', 'utf8');
}

async function getCacheInfo(input = {}) {
  const output = cleanPath(input.output);
  if (!output) return { bytes: 0, files: 0, path: '' };
  const cacheDir = path.join(path.resolve(output), '.bgm-cache');
  if (!(await exists(cacheDir))) return { bytes: 0, files: 0, path: cacheDir };
  let bytes = 0;
  let files = 0;
  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const st = await fs.stat(path.join(cacheDir, entry.name)).catch(() => null);
      if (st) { bytes += st.size; files += 1; }
    }
  } catch { /* ignore */ }
  return { bytes, files, path: cacheDir };
}

async function clearCache(input = {}) {
  const output = cleanPath(input.output);
  durationCache.clear();
  sceneCache.clear();
  if (output) {
    const cacheDir = path.join(path.resolve(output), '.bgm-cache');
    await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
  }
  return { cleared: true, bytes: 0, files: 0 };
}

async function probeVideoDurationCached(videoPath, ffprobe) {
  if (!videoPath) return null;
  let stat;
  try { stat = await fs.stat(videoPath); } catch { return null; }
  if (!stat.isFile()) return null;
  const key = `${path.resolve(videoPath).toLowerCase()}|${stat.size}|${stat.mtimeMs}`;
  if (durationCache.has(key)) return durationCache.get(key);
  try {
    const { stdout } = await execFileAsync(
      cleanPath(ffprobe) || DEFAULTS.ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
      { windowsHide: true, timeout: 4000, maxBuffer: 64 * 1024 }
    );
    const parsed = Number(String(stdout || '').trim());
    const duration = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    durationCache.set(key, duration);
    if (durationCache.size > 2000) durationCache.clear();
    return duration;
  } catch {
    durationCache.set(key, null);
    return null;
  }
}

async function mapPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

async function exists(filePath) {
  try { await fs.access(filePath); return true; } catch { return false; }
}

async function inspectPath(value, kind) {
  const target = cleanPath(value);
  if (!target) return { status: 'unset', label: '\u672a\u8bbe\u7f6e' };

  let stat;
  try { stat = await fs.stat(target); } catch (error) {
    if (kind !== 'output' || error.code !== 'ENOENT') return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
    let parent = path.dirname(path.resolve(target));
    while (true) {
      try {
        const parentStat = await fs.stat(parent);
        if (!parentStat.isDirectory()) return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
        await fs.access(parent, fsConstants.W_OK);
        return { status: 'available', label: '\u53ef\u521b\u5efa' };
      } catch (parentError) {
        if (parentError.code !== 'ENOENT') return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
        const next = path.dirname(parent);
        if (next === parent) return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
        parent = next;
      }
    }
  }

  if (kind === 'videos' ? !(stat.isDirectory() || (stat.isFile() && VIDEO_EXTENSIONS.has(path.extname(target).toLowerCase()))) : !stat.isDirectory()) {
    return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
  }
  try {
    await fs.access(target, kind === 'output' ? fsConstants.W_OK : fsConstants.R_OK);
    return { status: 'available', label: '\u53ef\u7528' };
  } catch {
    return { status: 'unavailable', label: '\u4e0d\u53ef\u8bbf\u95ee' };
  }
}

async function readJson(filePath, fallback = null) {
  if (!(await exists(filePath))) return fallback;
  try { return JSON.parse(await fs.readFile(filePath, 'utf8')); } catch { return fallback; }
}

function cleanPath(value) { return String(value || '').trim(); }
function asNumber(value, fallback) { const number = Number(value); return Number.isFinite(number) ? number : fallback; }
const AUDIO_EXT_ONLY = new Set(['.wav']);
const CSV_EXT_ONLY = new Set(['.csv']);
const JSON_EXT_ONLY = new Set(['.json']);

function isSafeEpisodeStem(value) {
  return typeof value === 'string' && value.length > 0 && !/[\\/:]/.test(value) && value !== '.' && value !== '..';
}

function isInsideDir(baseDir, targetPath) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(base, resolved);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function confineArtifactPath(output, candidate, fallbackName, allowedExtensions) {
  if (!output) return '';
  if (typeof candidate === 'string' && candidate && isInsideDir(output, candidate) && allowedExtensions.has(path.extname(candidate).toLowerCase())) {
    return path.resolve(candidate);
  }
  return path.join(output, fallbackName);
}

async function assertRunConfig(input, runtime = {}) {
  const minTracksInput = input?.minTracksPerEpisode;
  const maxTracksInput = input?.maxTracksPerEpisode;
  const rawTransitionFadeDuration = input?.transitionFadeDuration;
  const transitionFadeDuration = rawTransitionFadeDuration === undefined
    ? DEFAULTS.transitionFadeDuration
    : typeof rawTransitionFadeDuration === 'number' ? rawTransitionFadeDuration
      : typeof rawTransitionFadeDuration === 'string' && rawTransitionFadeDuration.trim() !== '' ? Number(rawTransitionFadeDuration) : NaN;
  const config = {
    videos: cleanPath(input?.videos), music: cleanPath(input?.music), output: cleanPath(input?.output),
    transcripts: cleanPath(input?.transcripts) || null, modelPath: cleanPath(runtime.modelPath) || cleanPath(input?.modelPath) || DEFAULTS.modelPath,
    language: cleanPath(input?.language) || 'auto', transcribe: Boolean(input?.transcribe), mood: cleanPath(input?.mood) || null, autoDuck: input?.autoDuck === undefined ? DEFAULTS.autoDuck : input.autoDuck,
    strictInstrumental: input?.strictInstrumental === undefined ? DEFAULTS.strictInstrumental : input.strictInstrumental,
    useSemanticModel: input?.useSemanticModel === undefined ? DEFAULTS.useSemanticModel : Boolean(input.useSemanticModel),
    adaptiveLoudness: input?.adaptiveLoudness === undefined ? DEFAULTS.adaptiveLoudness : Boolean(input.adaptiveLoudness),
    smartCueIn: input?.smartCueIn === undefined ? DEFAULTS.smartCueIn : Boolean(input.smartCueIn),
    planningMode: ['auto', 'auto-only', 'web-ai'].includes(input?.planningMode) ? input.planningMode : DEFAULTS.planningMode,
    preflightEnabled: input?.preflightEnabled === undefined ? DEFAULTS.preflightEnabled : input.preflightEnabled,
    scenePriority: input?.scenePriority === undefined ? DEFAULTS.scenePriority : input.scenePriority,
    duckDb: asNumber(input?.duckDb, -10), bgmVolumeDb: asNumber(input?.bgmVolumeDb, 0), fadeIn: Math.max(0, asNumber(input?.fadeIn, 2)), fadeOut: Math.max(0, asNumber(input?.fadeOut, 2)), freezeTail: cleanPath(input?.freezeTail) || '0:00',
    outputVideoPattern: normalizeOutputVideoPattern(input?.outputVideoPattern),
    transitionFadeEnabled: input?.transitionFadeEnabled === undefined ? DEFAULTS.transitionFadeEnabled : input.transitionFadeEnabled,
    transitionFadeDuration,
    skipCompleted: input?.skipCompleted === undefined ? DEFAULTS.skipCompleted : input.skipCompleted,
    minTracksPerEpisode: minTracksInput === undefined ? DEFAULTS.minTracksPerEpisode : String(minTracksInput).trim() ? Number(minTracksInput) : NaN,
    maxTracksPerEpisode: maxTracksInput === undefined ? DEFAULTS.maxTracksPerEpisode : String(maxTracksInput).trim() ? Number(maxTracksInput) : NaN,
    outputAudio: input?.outputAudio !== false, outputVideo: input?.outputVideo !== false,
    outputTimeline: input?.outputTimeline !== false, outputTranscript: input?.outputTranscript !== false,
    overwrite: Boolean(input?.overwrite), ffmpeg: cleanPath(runtime.ffmpeg) || cleanPath(input?.ffmpeg) || DEFAULTS.ffmpeg, ffprobe: cleanPath(runtime.ffprobe) || cleanPath(input?.ffprobe) || DEFAULTS.ffprobe,
    runMode: input?.runMode || 'all', episodeVideoPath: cleanPath(input?.episodeVideoPath),
  };
  for (const key of ['videos', 'music', 'output']) if (!config[key]) throw new Error(`请先选择${key === 'videos' ? '视频目录' : key === 'music' ? 'BGM 目录' : '输出目录'}`);
  if (!['all', 'unfinished', 'failed', 'episode'].includes(config.runMode)) throw new Error('不支持的批次恢复方式');
  if (config.runMode === 'episode' && !config.episodeVideoPath) throw new Error('请先选择需要重新生成的视频');
  if (config.duckDb > 0) throw new Error('对白 ducking 增益必须是 0 或负数');
  if (config.bgmVolumeDb < -24 || config.bgmVolumeDb > 6) throw new Error('配乐音量微调应在 -24 到 +6 dB 之间');
  if (typeof config.transitionFadeEnabled !== 'boolean') throw new Error('曲目衔接淡入淡出必须使用开关值');
  if (typeof config.scenePriority !== 'boolean') throw new Error('转场必换曲必须使用开关值');
  if (typeof config.skipCompleted !== 'boolean') throw new Error('跳过已完成必须使用开关值');
  if (typeof config.preflightEnabled !== 'boolean') throw new Error('开始前检测必须使用开关值');
  if (typeof config.strictInstrumental !== 'boolean' || typeof config.autoDuck !== 'boolean') throw new Error('人声筛选和对白压低必须使用开关值');
  if (!Number.isFinite(config.transitionFadeDuration) || config.transitionFadeDuration < 0) throw new Error('曲目衔接时长必须是非负数字');
  if (!Number.isSafeInteger(config.minTracksPerEpisode) || config.minTracksPerEpisode < 1) throw new Error('每集 BGM 下限必须是正整数');
  if (!Number.isSafeInteger(config.maxTracksPerEpisode) || config.maxTracksPerEpisode < 0) throw new Error('每集 BGM 上限必须是非负整数（0 表示不限制）');
  if (config.maxTracksPerEpisode > 0 && config.minTracksPerEpisode > config.maxTracksPerEpisode) throw new Error('每集 BGM 下限不能高于上限；转场必换仅在实际转场需要时允许超限');
  for (const key of ['outputAudio', 'outputVideo', 'outputTimeline', 'outputTranscript']) {
    if (input?.[key] !== undefined && typeof input[key] !== 'boolean') throw new Error('输出内容设置必须使用开关值');
  }
  if (![config.outputAudio, config.outputVideo, config.outputTimeline].some(Boolean) && !(config.outputTranscript && config.transcribe)) throw new Error('请至少选择一种输出内容；单独输出转录文本时需开启本地转录');
  if (!/^\d+:\d+$/.test(config.freezeTail)) throw new Error('片尾定格时长格式应为 秒:帧，例如 2:15');
  if (config.transcribe && !(await exists(config.modelPath))) throw new Error(`模型目录不存在：${config.modelPath}`);
  return config;
}

async function modelInfo(modelPath) {
  const info = { path: modelPath, exists: false, sizeBytes: 0 };
  try {
    if (!(await fs.stat(modelPath)).isDirectory()) return info;
    await fs.access(modelPath, fsConstants.R_OK);
    const files = await fs.readdir(modelPath, { withFileTypes: true, recursive: true });
    const sizes = await Promise.all(files.filter((entry) => entry.isFile()).map(async (entry) => {
      const filePath = path.join(entry.parentPath || modelPath, entry.name);
      return (await fs.stat(filePath)).size;
    }));
    info.sizeBytes = sizes.reduce((total, size) => total + size, 0);
    info.exists = sizes.length > 0 && info.sizeBytes > 0;
  } catch { info.sizeBytes = 0; }
  return info;
}
function summaryByEpisode(summary) {
  const map = new Map();
  for (const item of summary?.results || []) map.set(item.episode, item);
  return map;
}

function stateEpisodes(state) { return state?.episodes && typeof state.episodes === 'object' ? state.episodes : {}; }

function resolveTrackCount(item) {
  const tc = item?.analysis?.trackCount ?? item?.trackCount;
  if (typeof tc === 'number' && Number.isFinite(tc)) return tc;
  if (tc && typeof tc === 'object') {
    if (Number.isFinite(tc.actual)) return tc.actual;
    if (Number.isFinite(tc.segments)) return tc.segments;
  }
  const tracks = Array.isArray(item?.tracks) ? item.tracks.filter(Boolean) : (item?.track ? [item.track] : []);
  return tracks.length > 0 ? new Set(tracks).size : null;
}

async function inspectBatch(input = {}) {
  const config = { ...DEFAULTS, ...input };
  if (typeof config.preflightEnabled !== 'boolean') throw new Error('开始前检测必须使用开关值');
  const output = cleanPath(config.output);
  const paths = config.preflightEnabled ? {
    videos: await inspectPath(config.videos, 'videos'),
    music: await inspectPath(config.music, 'music'),
    output: await inspectPath(output, 'output'),
  } : {};
  if (config.preflightEnabled && output && cleanPath(config.videos)) {
    await syncHiddenCacheForVideosRoot(output, config.videos);
  }
  const state = output ? await readJson(path.join(output, '.mvp-state.json'), { episodes: {} }) : { episodes: {} };
  const summary = output ? await readJson(path.join(output, 'run-summary.json'), null) : null;
  let videos = [];
  let warning = null;
  if (cleanPath(config.videos)) try { videos = await scanVideos(cleanPath(config.videos)); } catch (error) { warning = error.message; }
  const resultMap = summaryByEpisode(summary);
  const episodes = stateEpisodes(state);
  const known = new Map();
  for (const video of videos) known.set(path.resolve(video).toLowerCase(), { videoPath: video, episode: path.parse(video).name });
  for (const [videoPath] of Object.entries(episodes)) {
    const key = path.resolve(videoPath).toLowerCase();
    if (!known.has(key)) known.set(key, { videoPath, episode: path.parse(videoPath).name });
  }
  for (const item of summary?.results || []) {
    const key = String(item.episode || '');
    if (!isSafeEpisodeStem(key) || [...known.values()].some((entry) => entry.episode.toLowerCase() === key.toLowerCase())) continue;
    known.set(key.toLowerCase(), { videoPath: '', episode: key });
  }
  const rows = [...known.values()].sort((a, b) => a.episode.localeCompare(b.episode, 'zh-CN', { numeric: true })).map(({ videoPath, episode }) => {
    const key = videoPath ? path.resolve(videoPath) : Object.keys(episodes).find((candidate) => path.parse(candidate).name === episode);
    const item = { ...((key && episodes[key]) || resultMap.get(episode) || {}) };
    if (['processing', 'checking'].includes(item.status) && (!activeRun || path.resolve(activeRun.config?.output || '.') !== path.resolve(output || '.'))) {
      item.status = 'interrupted';
      item.error = '上次运行未完成，可点击“继续未完成”恢复；原始素材未修改。';
    }
    const sourceVideoPath = videoPath || key || '';
    const extension = path.extname(sourceVideoPath) || '.mp4';
    const safeEp = isSafeEpisodeStem(episode);
    return {
      episode,
      videoPath: sourceVideoPath,
      status: item.status || 'pending',
      duration: Number.isFinite(Number(item.duration)) ? Number(item.duration) : null,
      mood: item.mood || '',
      moods: (Array.isArray(item.moods) ? item.moods : []).filter(Boolean),
      trackCount: resolveTrackCount(item),
      tracks: (Array.isArray(item.tracks) ? item.tracks : (item.track ? [item.track] : [])).filter(Boolean),
      outputAudio: item.outputAudio !== false,
      outputVideo: item.outputVideo !== false,
      outputTimeline: item.outputTimeline !== false,
      outputTranscript: item.outputTranscript !== false,
      transcribe: item.transcribe === undefined ? Boolean(config.transcribe) : Boolean(item.transcribe),
      outputPath: item.outputAudio === false || !safeEp ? '' : confineArtifactPath(output, item.outputPath, `${episode}_bgm.wav`, AUDIO_EXT_ONLY),
      finalVideoPath: item.outputVideo === false || !safeEp ? '' : confineArtifactPath(output, item.finalVideoPath, `${resolveOutputVideoStem(episode, config.outputVideoPattern)}${extension.toLowerCase()}`, VIDEO_EXTENSIONS),
      timelinePath: item.outputTimeline === false || !safeEp ? '' : confineArtifactPath(output, item.timelinePath, `${episode}_timeline.csv`, CSV_EXT_ONLY),
      transcriptPath: item.outputTranscript === false || !safeEp ? '' : confineArtifactPath(output, item.transcriptPath, `${episode}_transcript.json`, JSON_EXT_ONLY),
      error: item.error || '',
      updatedAt: item.updatedAt || '',
    };
  });
  if (config.preflightEnabled) {
    const missingDur = rows.filter((row) => row.duration === null && row.videoPath);
    if (missingDur.length) {
      await mapPool(missingDur, 6, async (row) => {
        row.duration = await probeVideoDurationCached(row.videoPath, config.ffprobe);
      });
    }
  }
  let musicGroups = [];
  if (config.preflightEnabled && cleanPath(config.music)) try { const groups = await scanMusic(cleanPath(config.music)); musicGroups = [...groups.entries()].map(([mood, tracks]) => ({ mood, count: tracks.length })); } catch (error) { warning ||= error.message; }
  const model = config.preflightEnabled ? await modelInfo(cleanPath(config.modelPath) || DEFAULTS.modelPath) : null;
  const tools = config.preflightEnabled ? await inspectTools(config) : null;
  let validationError = '';
  if (config.preflightEnabled) try { await assertRunConfig(config); } catch (error) { validationError = error.message; }
  const { createAudioClassifier, ...publicConfig } = config;
  return { config: { ...publicConfig, output }, state, summary, rows, warning, validationError, active: Boolean(activeRun), run: runSnapshot(), model, musicGroups, paths, tools, inputVideoCount: videos.length, inputVideos: videos, reportPath: output && await exists(path.join(output, 'run-report.md')) ? path.join(output, 'run-report.md') : '', errorLogPath: output && await exists(path.join(output, 'run-errors.log')) ? path.join(output, 'run-errors.log') : '' };
}

async function inspectTools(config) {
  return Object.fromEntries(await Promise.all(['ffmpeg', 'ffprobe'].map(async (key) => {
    const command = cleanPath(config[key]) || DEFAULTS[key];
    if (!toolChecks.has(command)) toolChecks.set(command, execFileAsync(command, ['-version'], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 }).then(({ stdout }) => ({ available: true, version: stdout.match(/version\s+(\S+)/)?.[1] || '可用' }), () => ({ available: false, version: '' })));
    const result = await toolChecks.get(command);
    if (!result.available) toolChecks.delete(command);
    return [key, result];
  })));
}

async function checkMusicLibrary(input = {}, progress) {
  if (activeRun || libraryRun) throw new Error('已有批次或曲库分析正在运行');
  if (input.analyzeVocals && input.strictInstrumental === false) throw new Error('人声筛选已关闭，开启后可分析');
  const controller = new AbortController();
  libraryRun = controller;
  try { return await inspectLibrary(input, progress, controller.signal); }
  finally { libraryRun = null; }
}

async function inspectLibrary(input, progress, signal) {
  const config = {
    music: input?.music ?? DEFAULTS.music,
    strictInstrumental: input?.strictInstrumental ?? DEFAULTS.strictInstrumental,
    analyzeVocals: input?.analyzeVocals,
    ffmpeg: input?.ffmpeg ?? DEFAULTS.ffmpeg,
    ffprobe: input?.ffprobe ?? DEFAULTS.ffprobe,
    vocalModelPath: input?.vocalModelPath,
    rmvpeModelPath: input?.rmvpeModelPath,
    transcriberExecutable: input?.transcriberExecutable,
    createAudioClassifier: input?.createAudioClassifier,
    libraryCacheDir: input?.libraryCacheDir,
  };
  const music = cleanPath(config.music);
  if (!music || (await inspectPath(music, 'music')).status !== 'available') throw new Error('音乐目录不可读取，请重新选择；原始素材未修改。');
  let groups = new Map();
  try { groups = await scanMusic(music); } catch (error) { if (!error.message.startsWith('BGM 目录没有找到音频文件')) throw error; }
  const directories = (await fs.readdir(music, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const cached = await readLibrary(music, config);
  const healthState = { musicCatalog: cached.health || {} };
  const inspected = await inspectMusicCatalog(groups, config.ffprobe, config.ffmpeg, signal, healthState, true);
  const vocal = await filterLibrary(inspected.groups, { ...config, music }, { analyze: Boolean(input.analyzeVocals), signal, progress });
  const library = await readLibrary(music, config);
  library.health = healthState.musicCatalog;
  await writeLibrary(music, library, config);
  const hashes = new Map();
  const duplicates = [];
  for (const entry of inspected.files) {
    signal?.throwIfAborted();
    try {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(entry.file)) hash.update(chunk);
      const digest = hash.digest('hex');
      if (hashes.has(digest)) duplicates.push({ file: entry.file, original: hashes.get(digest) });
      else hashes.set(digest, entry.file);
    } catch { entry.playable = false; entry.reason = '文件无法读取'; }
  }
  const fileToMood = new Map();
  for (const [mood, tracks] of groups) {
    for (const file of tracks) fileToMood.set(file, mood);
  }
  const musicGroups = [...groups].map(([mood, tracks]) => ({ mood, count: tracks.length, usable: tracks.filter((file) => inspected.files.find((entry) => entry.file === file)?.playable && vocal.metadata.get(file)?.eligible).length }));
  const files = inspected.files.map((entry) => ({ ...vocal.metadata.get(entry.file), ...entry, mood: fileToMood.get(entry.file) || '', reason: entry.reason || vocal.metadata.get(entry.file)?.reason || '', eligible: Boolean(entry.playable && vocal.metadata.get(entry.file)?.eligible), fileUrl: pathToFileURL(entry.file).href, tooShort: Number.isFinite(entry.duration) && entry.duration < 2 }));
  const usedTopDirs = new Set([...groups.values()].flat().map((file) => path.relative(path.resolve(music), file).split(path.sep)[0]));
  return { total: inspected.checked, usable: files.filter((entry) => entry.eligible).length, playable: files.filter((entry) => entry.playable).length, counts: vocal.counts, strictInstrumental: config.strictInstrumental !== false, musicGroups, emptyDirectories: directories.filter((name) => !groups.has(name) && !usedTopDirs.has(name)), unavailableMoods: musicGroups.filter((group) => !group.usable).map((group) => group.mood), duplicates, files, checkedAt: new Date().toISOString() };
}

async function reviewMusicTrack(input = {}) {
  if (activeRun || libraryRun) throw new Error('请等待批次或曲库分析结束后再修改曲目');
  libraryRun = new AbortController();
  try {
  const options = {
    music: cleanPath(input.music),
    file: input.file,
    action: input.action,
    cueIn: input.cueIn,
    intensity: input.intensity,
    ffprobe: cleanPath(input.ffprobe) || DEFAULTS.ffprobe,
    vocalModelPath: input.vocalModelPath,
    createAudioClassifier: input.createAudioClassifier,
    libraryCacheDir: input.libraryCacheDir,
  };
  const music = options.music;
  const groups = await scanMusic(music);
  if (options.action === 'metadata') {
    if (![...groups.values()].flat().includes(path.resolve(String(options.file || '')))) throw new Error('曲目不属于当前曲库');
    const { stdout } = await execFileAsync(options.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path.resolve(String(options.file || ''))], { windowsHide: true });
    if (Number(options.cueIn) >= Number(JSON.parse(stdout).format?.duration)) throw new Error('音乐入点须小于曲目时长');
  }
  await reviewTrack(music, groups, options, options);
  const result = await filterLibrary(new Map([['reviewed', [path.resolve(options.file)]]]), options);
  return result.files[0];
  } finally { libraryRun = null; }
}

function stopLibraryAnalysis() { libraryRun?.abort(); return { stopped: Boolean(libraryRun) }; }

async function resolveImport(input = {}) {
  const target = cleanPath(input.path);
  const key = input.key || '';
  if (!target || (key && !['videos', 'music', 'output', 'transcripts', 'modelPath'].includes(key))) throw new Error('拖入路径或用途无效');
  const stat = await fs.stat(target);
  const extension = path.extname(target).toLowerCase();
  if (key) {
    if (!stat.isDirectory() && !(key === 'videos' && stat.isFile() && VIDEO_EXTENSIONS.has(extension)) && !(key === 'music' && stat.isFile() && AUDIO_EXTENSIONS.has(extension))) throw new Error('请拖入对应目录；视频栏也接受单个视频，音乐栏也接受音频文件。');
    return { key, path: key === 'music' && stat.isFile() ? path.dirname(target) : target };
  }
  if (stat.isFile() && VIDEO_EXTENSIONS.has(extension)) return { key: 'videos', path: target };
  if (stat.isFile() && AUDIO_EXTENSIONS.has(extension)) return { key: 'music', path: path.dirname(target) };
  if (!stat.isDirectory()) throw new Error('请拖入视频、音频或目录，字幕和模型目录可拖到对应路径栏。');
  const entries = await fs.readdir(target, { withFileTypes: true });
  if (entries.some((entry) => entry.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))) return { key: 'videos', path: target };
  if (entries.some((entry) => entry.isFile() && entry.name === 'model.bin')) return { key: 'modelPath', path: target };
  try { await scanMusic(target); return { key: 'music', path: target }; } catch { /* An empty directory is a useful output target. */ }
  if (entries.some((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.json')) return { key: 'transcripts', path: target };
  return { key: 'output', path: target };
}

function errorCategory(message) {
  const text = String(message || '');
  return !text ? '无' : /覆盖|已存在/.test(text) ? '输出文件冲突' : /模型|转录/.test(text) ? '转录组件或模型不可用' : /ENOENT|ffmpeg|ffprobe/.test(text) ? '媒体文件或处理组件不可用' : /EACCES|EPERM|权限/.test(text) ? '文件访问权限不足' : /中断|停止/.test(text) ? '用户停止' : '处理失败，请在本机查看错误日志';
}

async function diagnostics(input = {}, runtime = {}, versions = {}) {
  const config = { ...DEFAULTS, ...input, ...runtime };
  const [tools, model] = await Promise.all([inspectTools(config), modelInfo(cleanPath(config.modelPath) || DEFAULTS.modelPath)]);
  const settings = Object.fromEntries(['transcribe', 'autoDuck', 'scenePriority', 'overwrite', 'skipCompleted', 'outputAudio', 'outputVideo', 'outputTimeline', 'outputTranscript'].map((key) => [key, Boolean(config[key])]));
  for (const key of ['duckDb', 'bgmVolumeDb', 'fadeIn', 'fadeOut', 'transitionFadeDuration', 'minTracksPerEpisode', 'maxTracksPerEpisode']) settings[key] = Number.isFinite(Number(config[key])) ? Number(config[key]) : '未设置';
  settings.outputVideoPattern = normalizeOutputVideoPattern(config.outputVideoPattern);
  settings.transitionFadeEnabled = config.transitionFadeEnabled !== false;
  settings.freezeTail = /^\d+:\d+$/.test(config.freezeTail) ? config.freezeTail : '无效或未设置';
  return JSON.stringify({ 软件版本: versions.version || require('../../package.json').version, Node: process.version, Electron: versions.electron || process.versions.electron || '未启动桌面运行时', 系统: process.platform, FFmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, 转录模型: { ready: model.exists, sizeBytes: model.sizeBytes }, 路径配置: Object.fromEntries(['videos', 'music', 'output', 'transcripts'].map((key) => [key, Boolean(cleanPath(config[key]))])), 配置摘要: settings, 最近错误: errorCategory([...runLogs].reverse().find((entry) => entry.level === 'error')?.message), 隐私: '已省略用户目录、素材文件名、转录内容和原始错误文本' }, null, 2);
}

function parseCsvLine(line) {
  const values = []; let value = ''; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') { if (quoted && line[i + 1] === '"') { value += '"'; i += 1; } else quoted = !quoted; }
    else if (char === ',' && !quoted) { values.push(value); value = ''; } else value += char;
  }
  values.push(value); return values;
}
function parseCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.length);
  if (!lines.length) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => Object.fromEntries(parseCsvLine(line).map((value, index) => [headers[index], value])));
}

async function episodeDetail(input = {}, runtime = {}) {
  const output = cleanPath(input.output);
  const episode = cleanPath(input.episode);
  if (!output || !isSafeEpisodeStem(episode)) throw new Error('缺少输出目录或集数无效');
  const state = await readJson(path.join(output, '.mvp-state.json'), { episodes: {} });
  const stateEntry = Object.values(stateEpisodes(state)).find((item) => item.episode === episode)
    || Object.values(stateEpisodes(state)).find((item) => path.parse(item.outputPath || '').name === `${episode}_bgm`)
    || Object.values(stateEpisodes(state)).find((item) => path.parse(item.timelinePath || '').name === `${episode}_timeline`)
    || {};
  const outputPath = stateEntry.outputAudio === false ? '' : confineArtifactPath(output, stateEntry.outputPath, `${episode}_bgm.wav`, AUDIO_EXT_ONLY);
  const publicTimelinePath = stateEntry.outputTimeline === false ? '' : confineArtifactPath(output, stateEntry.timelinePath, `${episode}_timeline.csv`, CSV_EXT_ONLY);
  const publicTranscriptPath = stateEntry.outputTranscript === false ? '' : confineArtifactPath(output, stateEntry.transcriptPath, `${episode}_transcript.json`, JSON_EXT_ONLY);
  const hiddenCacheDir = path.join(output, '.bgm-cache');
  const cacheIndex = await readJson(path.join(hiddenCacheDir, 'index.json'), null);
  const sourceVideoPath = stateEntry.videoPath || cleanPath(input.videoPath);
  const currentFp = sourceVideoPath ? await videoFingerprint(sourceVideoPath) : '';
  const cachedFp = cacheIndex?.episodes?.[episode] || '';
  const cacheValid = !currentFp || !cachedFp || cachedFp === currentFp;
  const cachedTimelinePath = path.join(hiddenCacheDir, `${episode}_timeline.csv`);
  const cachedTranscriptPath = path.join(hiddenCacheDir, `${episode}_transcript.json`);
  const timelinePath = (publicTimelinePath && await exists(publicTimelinePath))
    ? publicTimelinePath
    : (cacheValid && await exists(cachedTimelinePath) ? cachedTimelinePath : '');
  const transcriptPath = (publicTranscriptPath && await exists(publicTranscriptPath))
    ? publicTranscriptPath
    : (cacheValid && await exists(cachedTranscriptPath) ? cachedTranscriptPath : '');
  const finalExt = path.extname(sourceVideoPath || '').toLowerCase() || '.mp4';
  const fallbackStem = resolveOutputVideoStem(episode, input?.outputVideoPattern);
  const finalVideoPath = stateEntry.outputVideo === false ? '' : confineArtifactPath(output, stateEntry.finalVideoPath, `${fallbackStem}${finalExt}`, VIDEO_EXTENSIONS);
  const finalVideoExists = await exists(finalVideoPath);
  const timeline = timelinePath ? parseCsv(await fs.readFile(timelinePath, 'utf8')) : [];
  const transcriptRaw = transcriptPath ? await readJson(transcriptPath, null) : null;
  const transcript = Array.isArray(transcriptRaw) ? transcriptRaw : transcriptRaw?.segments || [];
  const detailDuration = Number(stateEntry.duration) || (timeline.length ? Number(timeline[timeline.length - 1].end_sec) + (Number(timeline[0].freeze_tail_sec) || 0) : 0);
  const parsedTranscript = transcript.map((item) => ({ start: Number(item.start), end: Number(item.end), text: String(item.text || '').trim() }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start && item.text);

  let analysis = stateEntry.analysis || null;
  if (!analysis || analysis.sceneDetectorVersion !== SCENE_DETECTOR_VERSION) {
    let upgradedCuts = await readCachedScenes(output, episode, currentFp);
    const ffmpegBin = cleanPath(runtime?.ffmpeg) || cleanPath(input.ffmpeg);
    if (!upgradedCuts && analysis && currentFp && ffmpegBin) {
      const cacheKey = `v${SCENE_DETECTOR_VERSION}|${currentFp}`;
      if (sceneCache.has(cacheKey)) {
        upgradedCuts = sceneCache.get(cacheKey);
      } else {
        let pending = inFlightScenes.get(cacheKey);
        if (!pending) {
          pending = (async () => {
            const detected = await detectMultiModalScenes(sourceVideoPath, detailDuration || 120, { ffmpeg: ffmpegBin, hasAudio: true }, parsedTranscript);
            const cuts = detected.cuts || [];
            sceneCache.set(cacheKey, cuts);
            await writeCachedScenes(output, episode, currentFp, detailDuration || detected.frames?.at(-1)?.time || 0, cuts, detected.frames || []);
            return cuts;
          })().finally(() => inFlightScenes.delete(cacheKey));
          inFlightScenes.set(cacheKey, pending);
        }
        try { upgradedCuts = await pending; } catch { upgradedCuts = null; }
      }
    }
    if (Array.isArray(upgradedCuts)) {
      analysis = {
        ...(analysis || {}),
        sceneDetectorVersion: SCENE_DETECTOR_VERSION,
        sceneCandidates: upgradedCuts,
        sceneCutCount: upgradedCuts.filter(isTrueSceneTransition).length,
      };
    }
  }

  return {
    episode,
    status: stateEntry.status || 'pending',
    duration: detailDuration,
    freezeTail: timeline[0]?.freeze_tail || '0:00',
    freezeTailSeconds: Number(timeline[0]?.freeze_tail_sec) || 0,
    mood: stateEntry.mood || timeline.map((item) => item.mood).filter(Boolean).join(' → '),
    analysis,
    analysisVersion: stateEntry.analysisVersion || 'legacy',
    outputPath,
    finalVideoPath,
    finalVideoExists,
    finalVideoUrl: finalVideoExists ? pathToFileURL(finalVideoPath).href : '',
    timelinePath: await exists(timelinePath) ? timelinePath : '',
    transcriptPath: await exists(transcriptPath) ? transcriptPath : '',
    audioUrl: await exists(outputPath) ? pathToFileURL(outputPath).href : '',
    timeline: timeline.map((item, index) => ({
      ...item,
      segment: Number.isFinite(Number(item.segment)) ? Number(item.segment) : index + 1,
      start: Number.isFinite(Number(item.start_sec)) ? Number(item.start_sec) : 0,
      end: Number.isFinite(Number(item.end_sec)) ? Number(item.end_sec) : 0,
      mood: item.mood || '',
      track: item.track || item.bgm_file || '',
      reason: item.reason || item.selection_reason || '',
      duckSegments: (() => {
        try { return JSON.parse(item.duck_segments || '[]'); } catch { return []; }
      })(),
    })),
    transcript: parsedTranscript,
  };
}
async function startBatch(input, emit, runtime = {}) {
  if (activeRun || libraryRun) throw new Error('已有批次或曲库分析正在运行');
  const controller = new AbortController();
  const run = { controller, config: null };
  activeRun = run;
  let config;
  try { config = await assertRunConfig(input, runtime); } catch (error) { activeRun = null; throw error; }
  run.config = config;
  runLogs.length = 0;
  lastRun = { config, startedAt: Date.now(), currentIndex: 0, total: 0, currentEpisode: '', currentStage: 'scanning', settled: 0, counts: { completed: 0, skipped: 0, failed: 0, interrupted: 0 }, status: 'running', samples: 0, sampleMs: 0 };
  let episodeStartedAt = 0;
  const settled = new Set();
  const send = (event) => {
    const at = new Date().toISOString();
    if (event.type === 'progress') {
      if (event.total !== undefined) lastRun.total = event.total;
      if (event.index !== undefined) {
        if (lastRun.currentIndex !== event.index) episodeStartedAt = Date.now();
        Object.assign(lastRun, { currentIndex: event.index, currentEpisode: event.episode, videoPath: event.videoPath });
      }
      lastRun.currentStage = event.stage || event.status || lastRun.currentStage;
      if (Object.hasOwn(lastRun.counts, event.status) && !settled.has(event.videoPath)) {
        settled.add(event.videoPath);
        lastRun.counts[event.status] += 1;
        lastRun.settled += 1;
        if (event.status === 'completed') { lastRun.samples += 1; lastRun.sampleMs += Math.max(1, Date.now() - episodeStartedAt); }
      }
      lastRun.currentStartedAt = episodeStartedAt;
      lastRun.currentSettled = settled.has(event.videoPath);
    }
    if (['finished', 'stopped', 'error'].includes(event.type)) {
      if (activeRun === run) activeRun = null;
      lastRun.status = event.type;
      lastRun.currentStage = event.type;
      lastRun.finishedAt = Date.now();
      lastRun.summary = event.summary || null;
      lastRun.error = event.message || '';
    }
    if (event.type === 'log' || event.message || event.type === 'started') {
      runLogs.push({ at, level: event.level || (event.type === 'error' ? 'error' : 'info'), message: event.message || '批次已启动 · 可恢复运行' });
      if (runLogs.length > 100) runLogs.shift();
    }
    emit?.({ ...event, at, run: runSnapshot() });
  };
  send({ type: 'started', config });
  Promise.resolve().then(async () => {
    try {
      await runBatch({ ...config, ...runtime, signal: controller.signal }, {
        log(message) { send({ type: 'log', level: 'info', message: String(message) }); },
        error(message) { send({ type: 'log', level: 'error', message: String(message) }); },
        progress(payload) {
          if (payload.stage === 'finished') send({ type: controller.signal.aborted || payload.summary?.interrupted ? 'stopped' : 'finished', summary: payload.summary });
          else send({ type: 'progress', ...payload });
        },
      });
    } catch (error) {
      const message = controller.signal.aborted ? '用户已停止批次；原始素材未修改，可继续未完成。' : `${error.message}；原始素材未修改，请检查目录、组件或错误日志后重试。`;
      try { await fs.appendFile(path.join(config.output, 'run-errors.log'), `${new Date().toISOString()} ${message}\n`, 'utf8'); } catch { /* The output directory may itself be unavailable. */ }
      send({ type: controller.signal.aborted ? 'stopped' : 'error', message });
    } finally { if (activeRun === run) activeRun = null; }
  });
  return { started: true, run: runSnapshot() };
}
function runSnapshot() {
  if (!lastRun) return null;
  const remaining = Math.max(0, lastRun.total - lastRun.settled);
  const elapsed = !lastRun.currentSettled && lastRun.currentStartedAt ? Date.now() - lastRun.currentStartedAt : 0;
  return { ...lastRun, counts: { ...lastRun.counts }, estimatedRemainingMs: lastRun.samples ? Math.max(0, remaining * lastRun.sampleMs / lastRun.samples - elapsed) : null, estimatedAt: Date.now() };
}
function stopBatch() {
  if (!activeRun) return { stopped: false };
  activeRun.controller.abort();
  if (lastRun) lastRun.currentStage = 'stopping';
  return { stopped: true };
}
function getInfo(runtime = {}) {
  const defaults = { ...DEFAULTS };
  if (runtime.modelPath) {
    defaults.videos = '';
    defaults.music = '';
    defaults.output = path.join(os.homedir(), 'Documents', '自动配 BGM Studio', 'output');
  }
  for (const key of ['modelPath', 'ffmpeg', 'ffprobe']) if (runtime[key]) defaults[key] = runtime[key];
  return { defaults, bundledRuntime: Boolean(runtime.modelPath), running: Boolean(activeRun), run: runSnapshot(), logs: [...runLogs], node: process.version, electron: process.versions.electron || '' };
}

async function getSharedModelsStatus(input = {}, runtime = {}) {
  const whisper = await modelInfo(cleanPath(runtime.modelPath) || cleanPath(input.modelPath) || DEFAULTS.modelPath);
  const vocal = getVocalModelStatus({ rmvpeModelPath: runtime.rmvpeModelPath, vocalModelPath: runtime.vocalModelPath, transcriberExecutable: runtime.transcriberExecutable });
  const semantic = getSemanticModelStatus(runtime.semanticModelDir || cleanPath(input.semanticModelDir), { transcriberExecutable: runtime.transcriberExecutable });
  return { whisper, vocal, semantic };
}

function stopWebAiExport() {
  webAiRun?.abort();
  return { stopped: Boolean(webAiRun) };
}

async function exportWebAiPrompt(input = {}, runtime = {}, progress = null) {
  if (webAiRun) throw new Error('正在导出或提取台词，请稍候');
  const controller = new AbortController();
  webAiRun = controller;
  try {
    const videosPath = cleanPath(input.videos);
    const outputPath = cleanPath(input.output);
    const transcriptsDir = cleanPath(input.transcripts);
    const musicPath = cleanPath(input.music);
    if (!videosPath) throw new Error('请先选择视频目录');
    const allVideos = await scanVideos(videosPath);
    const wanted = Array.isArray(input.episodes) && input.episodes.length ? new Set(input.episodes.map(String)) : null;
    const selectedVideos = wanted ? allVideos.filter((v) => wanted.has(path.parse(v).name)) : allVideos;
    if (!selectedVideos.length) throw new Error('没有选中可导出的视频集数');

    if (outputPath) await syncHiddenCacheForVideosRoot(outputPath, videosPath);
    const state = outputPath ? await readJson(path.join(outputPath, '.mvp-state.json'), { episodes: {} }) : { episodes: {} };
    const episodesMap = stateEpisodes(state);
    let availableSubcategories = Object.keys(SUBCAT_TO_LEGACY_MOOD);
    if (musicPath) {
      try {
        const groups = await scanMusic(musicPath);
        const nonEmpty = [...groups.entries()].filter(([, tracks]) => tracks.length > 0).map(([k]) => k);
        const fine = nonEmpty.filter((k) => /^\d{2}[a-z]?_/.test(k));
        if (fine.length >= 2) availableSubcategories = fine;
        else {
          const custom = nonEmpty.filter((k) => k !== '默认');
          if (custom.length >= 2) availableSubcategories = custom;
        }
      } catch { /* fallback to default taxonomy */ }
    }

    const ffmpeg = cleanPath(runtime.ffmpeg) || cleanPath(input.ffmpeg) || DEFAULTS.ffmpeg;
    const ffprobe = cleanPath(runtime.ffprobe) || cleanPath(input.ffprobe) || DEFAULTS.ffprobe;
    const modelPath = cleanPath(runtime.modelPath) || cleanPath(input.modelPath) || DEFAULTS.modelPath;
    const language = cleanPath(input.language) || DEFAULTS.language;
    const shouldDetectScenes = input.detectScenesIfMissing === true;
    const shouldTranscribeMissing = input.transcribeMissing === true;
    if (shouldTranscribeMissing && !outputPath) throw new Error('请先选择输出目录，用于保存提取出的台词字幕');
    if (shouldTranscribeMissing) await fs.mkdir(outputPath, { recursive: true });

    const results = new Array(selectedVideos.length);
    const missingTranscripts = [];
    const transcribeErrors = [];
    let completed = 0;

    // Transcribe sequentially on CPU when requested so Whisper doesn't thrash cores; otherwise run fast concurrent pool.
    const concurrency = shouldTranscribeMissing ? 1 : (shouldDetectScenes ? 4 : 6);
    await mapPool(selectedVideos.map((video, index) => ({ video, index })), concurrency, async ({ video, index }) => {
      controller.signal.throwIfAborted();
      const episode = path.parse(video).name;
      const saved = episodesMap[path.resolve(video)] || Object.values(episodesMap).find((e) => e.episode === episode) || {};
      const currentFp = await videoFingerprint(video);
      let transcript = [];
      const trCandidates = [
        saved.transcriptPath,
        outputPath ? path.join(outputPath, `${episode}_transcript.json`) : '',
        outputPath ? path.join(outputPath, '.bgm-cache', `${episode}_transcript.json`) : '',
        transcriptsDir ? path.join(transcriptsDir, `${episode}.json`) : '',
        transcriptsDir ? path.join(transcriptsDir, `${episode}_transcript.json`) : '',
      ].filter(Boolean);
      const hiddenCachePrefix = outputPath ? path.resolve(outputPath, '.bgm-cache').toLowerCase() : '';
      for (const cand of trCandidates) {
        const raw = await readJson(cand, null);
        if (!raw) continue;
        // Reject stale hidden cache belonging to a different drama/video with the same episode name
        if (hiddenCachePrefix && path.resolve(cand).toLowerCase().startsWith(hiddenCachePrefix)) {
          if (!raw.videoFingerprint || (currentFp && raw.videoFingerprint !== currentFp)) continue;
        }
        transcript = Array.isArray(raw) ? raw : raw.segments || [];
        if (transcript.length) break;
      }

      if (!transcript.length && shouldTranscribeMissing) {
        progress?.({ phase: 'transcribe', completed, total: selectedVideos.length, episode });
        const cacheDir = path.join(outputPath, '.bgm-cache');
        await fs.mkdir(cacheDir, { recursive: true });
        const targetTranscriptPath = path.join(cacheDir, `${episode}_transcript.json`);
        const tmpTranscriptPath = `${targetTranscriptPath}.part`;
        try {
          const tr = await runTranscriber(video, tmpTranscriptPath, {
            modelPath,
            language,
            ffprobe,
            transcriberExecutable: runtime.transcriberExecutable,
            signal: controller.signal,
          });
          const payload = {
            source: tr.source || 'sidecar',
            ...(tr.language ? { language: tr.language, language_probability: tr.languageProbability } : {}),
            videoFingerprint: currentFp,
            segments: tr.segments || [],
          };
          await fs.writeFile(tmpTranscriptPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
          await fs.rename(tmpTranscriptPath, targetTranscriptPath);
          await updateHiddenCacheIndex(outputPath, videosPath, episode, currentFp);
          transcript = tr.segments || [];
        } catch (err) {
          await fs.unlink(tmpTranscriptPath).catch(() => {});
          if (controller.signal.aborted) throw err;
          const message = err?.message || String(err);
          transcribeErrors.push({ episode, error: message });
          progress?.({ phase: 'warn', completed, total: selectedVideos.length, episode, message });
        }
      }
      if (!transcript.length) missingTranscripts.push(episode);

      let duration = Number(saved.duration) || (transcript.length ? Number(transcript.at(-1).end) : 0);
      if (!duration) {
        duration = (await probeVideoDurationCached(video, ffprobe)) || 0;
      }

      let sceneCuts = [];
      let hasScenes = false;
      if (saved.analysis?.sceneDetectorVersion === SCENE_DETECTOR_VERSION && Array.isArray(saved.analysis.sceneCandidates)) {
        sceneCuts = saved.analysis.sceneCandidates;
        hasScenes = true;
      }
      if (!hasScenes && outputPath) {
        const cached = await readCachedScenes(outputPath, episode, currentFp);
        if (Array.isArray(cached)) {
          sceneCuts = cached;
          hasScenes = true;
        }
      }
      if (!hasScenes && shouldDetectScenes) {
        progress?.({ phase: 'scene', completed, total: selectedVideos.length, episode });
        const cacheKey = currentFp ? `v${SCENE_DETECTOR_VERSION}|${currentFp}` : '';
        if (cacheKey && sceneCache.has(cacheKey)) {
          sceneCuts = sceneCache.get(cacheKey);
        } else {
          try {
            const detected = await detectMultiModalScenes(video, duration || 120, { ffmpeg, hasAudio: true, signal: controller.signal }, transcript);
            sceneCuts = detected.cuts || [];
            if (!duration && detected.frames?.length) duration = detected.frames.at(-1).time;
            if (cacheKey) sceneCache.set(cacheKey, sceneCuts);
            if (outputPath && currentFp) {
              await writeCachedScenes(outputPath, episode, currentFp, duration || detected.frames?.at(-1)?.time || 0, sceneCuts, detected.frames || []);
              await updateHiddenCacheIndex(outputPath, videosPath, episode, currentFp);
            }
          } catch (err) {
            if (controller.signal.aborted) throw err;
          }
        }
      }

      results[index] = { episode, duration, transcript, sceneCuts };
      completed += 1;
      progress?.({ phase: shouldTranscribeMissing ? 'transcribe' : (shouldDetectScenes ? 'scene' : 'pack'), completed, total: selectedVideos.length, episode });
    });

    const episodes = results.filter(Boolean);
    const prompt = buildWebAiPrompt({ episodes, availableSubcategories });
    return { prompt, episodeCount: episodes.length, missingTranscripts, transcribeErrors };
  } finally {
    if (webAiRun === controller) webAiRun = null;
  }
}

async function importWebAiPlan(input = {}) {
  const outputPath = cleanPath(input.output);
  if (!outputPath) throw new Error('请先选择输出目录，用于保存网页 AI 配乐方案');
  const parsed = parseWebAiPlan(input.rawText);
  const plans = await saveStoryPlans(outputPath, parsed.episodes, { replace: input.replace !== false });
  return { ...parsed, plans };
}

async function getWebAiPlans(input = {}) {
  const outputPath = cleanPath(input.output);
  if (!outputPath) return { plans: {}, count: 0, formattedJson: '' };
  const plans = await loadStoryPlans(outputPath);
  const episodes = Object.values(plans);
  const formattedJson = episodes.length
    ? JSON.stringify({
        episodes: episodes.map((ep) => ({
          episode: ep.episode,
          segments: (ep.segments || []).map((s) => ({
            start: s.start,
            end: s.end,
            boundaryType: s.boundaryType || 'scene',
            mood: s.mood,
            intensity: s.intensity ?? 2,
            ...(s.plotSummary ? { plotSummary: s.plotSummary } : {}),
            ...(s.reason ? { reason: s.reason } : {}),
          })),
        })),
      }, null, 2)
    : '';
  return { plans, count: episodes.length, formattedJson };
}

async function clearWebAiPlans(input = {}) {
  const outputPath = cleanPath(input.output);
  if (!outputPath) return { cleared: true };
  await fs.unlink(path.join(path.resolve(outputPath), '.story-plans.json')).catch(() => {});
  return { cleared: true };
}

module.exports = { checkMusicLibrary, reviewMusicTrack, stopLibraryAnalysis, stopWebAiExport, getCacheInfo, clearCache, diagnostics, episodeDetail, getInfo, getSharedModelsStatus, exportWebAiPrompt, importWebAiPlan, getWebAiPlans, clearWebAiPlans, inspectBatch, resolveImport, startBatch, stopBatch };

