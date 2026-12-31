'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const {
  checkMusicLibrary,
  clearCache,
  clearWebAiPlans,
  diagnostics,
  episodeDetail,
  exportWebAiPrompt,
  getCacheInfo,
  getInfo,
  getSharedModelsStatus,
  getWebAiPlans,
  importWebAiPlan,
  inspectBatch,
  resolveImport,
  reviewMusicTrack,
  startBatch,
  stopBatch,
  stopLibraryAnalysis,
  stopWebAiExport,
} = require('./batch-service');

const PACKAGE_JSON = require('../../package.json');

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function resolveRuntime(env = process.env) {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const resDir = String(env.BGM_RESOURCES_DIR || '').trim();
  const packaged = env.BGM_PACKAGED === '1' || Boolean(resDir);

  if (packaged) {
    process.env.HF_HUB_OFFLINE = '1';
    process.env.TRANSFORMERS_OFFLINE = '1';
  }

  const transcriberExecutable = firstExisting([
    resDir ? path.join(resDir, 'transcriber', 'bgm-transcriber.exe') : '',
    path.join(repoRoot, 'runtime', 'transcriber', 'bgm-transcriber', 'bgm-transcriber.exe'),
  ]);
  const modelPath = firstExisting([
    resDir ? path.join(resDir, 'model', 'small') : '',
    path.join(repoRoot, 'runtime', 'model', 'small'),
  ]) || env.FASTER_WHISPER_MODEL || 'small';
  const ffmpeg = firstExisting([
    resDir ? path.join(resDir, 'ffmpeg', 'ffmpeg.exe') : '',
    path.join(repoRoot, 'runtime', 'ffmpeg', 'ffmpeg.exe'),
  ]) || env.FFMPEG || 'ffmpeg';
  const ffprobe = firstExisting([
    resDir ? path.join(resDir, 'ffmpeg', 'ffprobe.exe') : '',
    path.join(repoRoot, 'runtime', 'ffmpeg', 'ffprobe.exe'),
  ]) || env.FFPROBE || 'ffprobe';
  const rmvpeModelPath = firstExisting([
    resDir ? path.join(resDir, 'audio', 'rmvpe_int8.onnx') : '',
    path.join(repoRoot, 'runtime', 'audio', 'rmvpe_int8.onnx'),
  ]);
  const vocalModelPath = firstExisting([
    resDir ? path.join(resDir, 'audio', 'yamnet.tflite') : '',
    path.join(repoRoot, 'runtime', 'audio', 'yamnet.tflite'),
  ]);
  const semanticModelDir = firstExisting([
    resDir ? path.join(resDir, 'model', 'semantic') : '',
    path.join(repoRoot, 'runtime', 'model', 'semantic'),
  ]);

  const runtime = {
    ffmpeg,
    ffprobe,
    modelPath,
    vocalModelPath: vocalModelPath || path.join(repoRoot, 'runtime', 'audio', 'yamnet.tflite'),
    rmvpeModelPath: rmvpeModelPath || path.join(repoRoot, 'runtime', 'audio', 'rmvpe_int8.onnx'),
    semanticModelDir: semanticModelDir || path.join(repoRoot, 'runtime', 'model', 'semantic'),
    libraryCacheDir: env.BGM_LIBRARY_CACHE_DIR || path.join(os.homedir(), '.bgm-studio', 'music-library'),
    packaged,
  };
  if (transcriberExecutable) runtime.transcriberExecutable = transcriberExecutable;
  return runtime;
}

function createDispatcher(runtime, notify) {
  const version = process.env.BGM_APP_VERSION || PACKAGE_JSON.version;
  const uiRuntimeLabel = process.env.BGM_UI_RUNTIME || 'Avalonia (.NET 9)';

  const handlers = {
    ping: () => ({ pong: true, pid: process.pid, version }),
    'app:info': () => ({
      ...getInfo(runtime),
      version,
      uiRuntime: uiRuntimeLabel,
      bundledRuntime: Boolean(runtime.packaged || (runtime.transcriberExecutable && fs.existsSync(runtime.modelPath))),
    }),
    'batch:inspect': (params = {}) => inspectBatch({ ...params, ...runtime }),
    'models:status': (params = {}) => getSharedModelsStatus(params, runtime),
    'webai:export-prompt': (params = {}) =>
      exportWebAiPrompt(params, runtime, (progress) => notify('batch:event', { type: 'webai-progress', ...progress })),
    'webai:stop': () => stopWebAiExport(),
    'cache:info': (params = {}) => getCacheInfo(params),
    'cache:clear': (params = {}) => clearCache(params),
    'webai:import-plan': (params = {}) => importWebAiPlan(params),
    'webai:get-plans': (params = {}) => getWebAiPlans(params),
    'webai:clear-plans': (params = {}) => clearWebAiPlans(params),
    'music:check': (params = {}) =>
      checkMusicLibrary({ ...params, ...runtime }, (library) => notify('batch:event', { type: 'library-progress', library })),
    'music:review': (params = {}) => reviewMusicTrack({ ...params, ...runtime }),
    'music:stop': () => stopLibraryAnalysis(),
    'paths:import': (params = {}) => resolveImport(params),
    'diagnostics:preview': (params = {}) => diagnostics(params, runtime, { version, electron: uiRuntimeLabel }),
    'batch:start': (params = {}) => startBatch(params, (event) => notify('batch:event', event), runtime),
    'batch:stop': () => stopBatch(),
    'episode:detail': (params = {}) => episodeDetail(params, runtime),
    shutdown: () => {
      stopBatch();
      stopLibraryAnalysis();
      stopWebAiExport();
      return { ok: true };
    },
  };

  return async function dispatch(request) {
    const method = String(request?.method || '');
    const handler = handlers[method];
    if (!handler) {
      const err = new Error(`Unsupported RPC method: ${method}`);
      err.code = -32601;
      throw err;
    }
    return await handler(request.params || {});
  };
}

function startStdioBridge({ input = process.stdin, output = process.stdout, env = process.env, exitOnClose = true } = {}) {
  const writeFrame = (frame) => {
    try {
      output.write(JSON.stringify(frame) + '\n');
    } catch {
      /* parent pipe closed */
    }
  };
  const notify = (method, params) => writeFrame({ jsonrpc: '2.0', method, params });
  const runtime = resolveRuntime(env);
  const dispatch = createDispatcher(runtime, notify);

  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (error) {
      writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${error.message}` } });
      return;
    }
    const id = msg.id ?? null;
    try {
      const result = await dispatch(msg);
      if (id !== null) writeFrame({ jsonrpc: '2.0', id, result });
      if (msg.method === 'shutdown' && exitOnClose) {
        rl.close();
        setTimeout(() => process.exit(0), 20).unref();
      }
    } catch (error) {
      if (id !== null) {
        writeFrame({
          jsonrpc: '2.0',
          id,
          error: {
            code: Number.isInteger(error?.code) ? error.code : -32000,
            message: String(error?.message || error || 'Internal error'),
          },
        });
      }
    }
  });

  rl.on('close', () => {
    stopBatch();
    stopLibraryAnalysis();
    stopWebAiExport();
    if (exitOnClose) setTimeout(() => process.exit(0), 50).unref();
  });

  notify('ready', { pid: process.pid, version: env.BGM_APP_VERSION || PACKAGE_JSON.version });
  return { rl, runtime, dispatch };
}

if (require.main === module) {
  // Redirect console writes to stderr so stdout carries strictly newline-delimited JSON-RPC frames.
  const writeErr = (...args) => {
    try {
      process.stderr.write(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n');
    } catch { /* ignore */ }
  };
  console.log = writeErr;
  console.info = writeErr;
  console.warn = writeErr;
  startStdioBridge();
}

module.exports = { resolveRuntime, createDispatcher, startStdioBridge };
