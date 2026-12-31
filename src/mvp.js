'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { filterLibrary, readLibrary, writeLibrary, getVocalModelStatus, ANALYSIS_VERSION, ANALYSIS_SETTINGS, MODEL_SHA256, UNIVERSAL_VOCAL_VERSION, RMVPE_SHA256 } = require('./music-library');
const { scanMusicRecursive, loadCatalogMetadata, findMoodFolder, findCompatibleFolders, scoreTrackCandidate, isOptInSpecialFolder } = require('./music-catalog');
const { SCENE_DETECTOR_VERSION, isTrueSceneTransition, parseSceneCandidates, summarizeVisualRange, detectMultiModalScenes } = require('./scene-detector');
const { sanitizeTextForCues, extractAudioProsody, summarizeProsodyRange, classifySceneBlock, loadStoryPlans, SUBCAT_TO_LEGACY_MOOD } = require('./story-planner');
const { getSharedSemanticClient, closeSharedSemanticClient, SUBCATEGORY_PROTOTYPES } = require('./semantic-matcher');
const { safeRename, measureDialogueLoudness, computeAdaptiveBgmLufs, mergeDuckIntervals, buildProMultiTrackFilter, buildSafeFinalMixFilter } = require('./audio-mixer');

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus']);
const DEFAULT_MOOD = '默认';
const STATE_VERSION = 14;
const PLANNING_VERSION = 'multimodal-semantic-v7';

const MOOD_RULES = [
  { mood: '紧张', words: ['危险', '追杀', '逃跑', '快跑', '小心', '冲突', '打架', '绑架', '枪', '杀', '来不及', '怎么办', '救命', '别过来', 'danger', 'chase', 'run away', 'hurry', 'hurry up', 'careful', 'kidnap', 'kidnapped', 'gun', 'kill', 'killed', 'fight', 'fighting', "we're running out of time", 'what do we do', "don't come", "i'm scared", "i'm afraid", 'please help', 'help me', 'get out of here', 'we have to go', "they're coming", "we're trapped"] },
  { mood: '愤怒', words: ['愤怒', '怒火', '压迫', '反派', '威胁', '逼迫', '仇恨', '报复', '受够了', '别逼我', '无法原谅', '你竟敢', '怎么敢', 'angry', 'rage', 'threat', 'threaten', 'pressure', 'revenge', 'hate', 'bully', 'bullying', 'slap', 'slapped', 'humiliate', 'cruel', 'cruelty', 'hit me', 'told us to get out', "i've had enough", 'unforgivable', 'how dare', "how could you", 'you betrayed me', 'you lied to me', 'leave me alone', 'you have no right', "it's your fault", "i can't believe you"] },
  { mood: '悬疑', words: ['秘密', '线索', '调查', '监控', '真相', '发现', '证据', '怀疑', '凶手', '跟踪', 'secret', 'clue', 'investigate', 'investigation', 'monitor', 'truth', 'evidence', 'suspect', 'killer', 'follow', 'rumor', 'rumour', "something's wrong", 'what happened', 'who did this', "what's going on", "it doesn't make sense", 'bad feeling', 'we need to find out'] },
  { mood: '爽感', words: ['打脸', '反击', '报复', '赢了', '闭嘴', '滚', '道歉', '胜利', '反转', 'fight back', 'hit back', 'shut up', 'get out', 'apologize', 'apology', 'winner', 'victory', 'stand up', 'dare', 'we did it', 'we won', 'i won', 'finally', 'you lose', 'in your face', 'you got what you deserved', "that's what you get"] },
  { mood: '欢快', words: ['开心', '高兴', '欢乐', '轻松', '活泼', '笑', '庆祝', '太好了', '好开心', '笑死', 'happy', 'cheerful', 'fun', 'laugh', 'laughing', 'celebrate', 'celebration', 'smile', "that's great", 'so happy', "i'm so happy", 'this is amazing', 'great news', "we're safe", 'we made it', 'good news', "can't stop laughing"] },
  { mood: '浪漫', words: ['爱', '喜欢', '恋爱', '浪漫', '心动', '告白', '吻', '婚礼', '想和你', '只爱你', '心里只有', 'love', 'loves', 'romance', 'romantic', 'kiss', 'wedding', 'marry', 'married', 'wife', 'husband', 'i love you', 'i want to be with', 'you are mine', 'you mean everything to me', 'you are my world', 'will you marry me'] },
  { mood: '励志', words: ['梦想', '努力', '坚持', '成长', '成功', '希望', '加油', '不能放弃', '一定要', '相信自己', 'dream', 'work hard', 'keep going', 'growth', 'success', 'successful', 'hope', 'courage', 'support', "won't give up", 'i can do', 'i can do this', 'we can do this', 'keep fighting', 'believe in yourself', 'you can do it', "we'll get through this"] },
  { mood: '伤感', words: ['伤心', '难过', '哭', '眼泪', '离开', '失去', '对不起', '遗憾', '心痛', '不想离开', '再也见不到', '无法挽回', 'sad', 'sadness', 'sorry', 'cry', 'crying', 'tears', 'leave', 'left', 'lost', 'loss', 'regret', 'heartbroken', 'pain', 'stay for a couple of days', 'find a place', "can't let go", 'never see again', "it's over", 'goodbye', 'i lost you', 'you left me', "i can't go on", 'nothing will ever be the same', 'i wish you were here'] },
  { mood: '温情', words: ['谢谢', '家人', '妈妈', '爸爸', '拥抱', '爱你', '温柔', '陪着', '回家', '有我在', '我陪你', '别怕', '辛苦了', 'thank', 'thanks', 'family', 'mother', 'mom', 'father', 'dad', 'grandpa', 'grandmother', 'hug', 'gentle', 'stay with', 'go home', 'care', 'will you still come', 'we will', 'neither of you is going anywhere', 'not making us leave', 'stuck with me', 'real home', 'eat up', "nobody's holding back", "i'm here", 'you are not alone', "i'm here for you", 'i forgive you', "it's okay", 'take care', "i'm proud of you", "we're family"] },
  { mood: '忧郁', words: ['阴暗', '神秘', '诡异', '沉重', '孤独', 'dark', 'strange', 'lonely', 'heavy', 'gloomy', 'mysterious', 'mystery', 'nothing matters', "what's the point", "i'm all alone", 'no one cares', "it's too late", 'i feel empty'] },
];

function usage() {
  return `用法:\n  node src/cli.js --videos <视频文件或目录> --music <BGM目录> --output <输出目录> [选项]\n\n选项:\n  --transcripts <目录>  读取与视频同名的 JSON 字幕时间段\n  --transcribe           调用 tools/transcribe.py + faster-whisper（需另行安装 Python/依赖）\n  --mood <标签>          覆盖自动情绪判断，必须匹配 BGM 子目录\n  --allow-unverified-music  允许未确认曲目（默认严格纯音乐，首次分析请用桌面版）\n  --no-auto-duck         关闭默认开启的对白压低\n  --duck-db <-10>        对白时 BGM 增益，默认 -10\n  --bgm-volume-db <0>    配乐整体音量微调（dB，-24 到 +6），关闭自动压低时同样生效\n  --output-video-pattern <模板>  输出视频命名模板（默认 {name}，不加 _final）\n  --freeze-tail <秒:帧>  片尾定格时长，定格期间不铺 BGM，默认 0:00\n  --fade-in <秒>         首部淡入，默认 2\n  --fade-out <秒>        尾部淡出，默认 2\n  --overwrite            明确允许覆盖已有输出\n  --ffmpeg <路径>        指定 ffmpeg 可执行文件\n  --ffprobe <路径>       指定 ffprobe 可执行文件\n  --help                 显示帮助\n\n输出文件: <自定义名>.<原视频扩展名>（默认与原视频同名，原画面 + 原音 + BGM）、_bgm.wav、_timeline.csv、_transcript.json。\nBGM 目录约定:\n  BGM/悬疑/*.mp3   BGM/紧张/*.wav   BGM/默认/*.mp3\n  也支持直接放在 BGM/ 根目录，根目录曲目视为“默认”。`;
}

function parseArgs(argv) {
  const options = {
    videos: null,
    music: null,
    output: null,
    transcripts: null,
    transcribe: false,
    mood: null,
    autoDuck: true,
    strictInstrumental: true,
    duckDb: -10,
    bgmVolumeDb: 0,
    outputVideoPattern: '{name}',
    freezeTail: '0:00',
    fadeIn: 2,
    fadeOut: 2,
    overwrite: false,
    ffmpeg: process.env.FFMPEG || 'ffmpeg',
    ffprobe: process.env.FFPROBE || 'ffprobe',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--allow-unverified-music') { options.strictInstrumental = false; continue; }
    if (arg === '--no-auto-duck') { options.autoDuck = false; continue; }
    if (arg === '--transcribe' || arg === '--overwrite' || arg === '--auto-duck') {
      options[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`无法识别参数: ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 缺少值`);
    if (!Object.hasOwn(options, key)) throw new Error(`无法识别参数: ${arg}`);
    if (['duckDb', 'bgmVolumeDb', 'fadeIn', 'fadeOut'].includes(key)) {
      options[key] = Number(value);
      if (!Number.isFinite(options[key]) || (options[key] < 0 && !['duckDb', 'bgmVolumeDb'].includes(key))) {
        throw new Error(`${arg} 必须是有效数字`);
      }
    } else {
      options[key] = value;
    }
  }

  for (const key of ['videos', 'music', 'output']) {
    if (!options[key]) throw new Error(`缺少必填参数 --${key}`);
  }
  if (options.duckDb > 0) throw new Error('--duck-db 应为 0 或负数');
  if (options.bgmVolumeDb < -24 || options.bgmVolumeDb > 6) throw new Error('--bgm-volume-db 应在 -24 到 +6 之间');
  if (!/^\d+:\d+$/.test(options.freezeTail)) throw new Error('--freeze-tail 格式应为 秒:帧，例如 2:15');
  return options;
}

function normalizeOutputVideoPattern(pattern) {
  const raw = String(pattern ?? '').trim();
  return raw || '{name}';
}

function resolveOutputVideoStem(episode, pattern) {
  const normalized = normalizeOutputVideoPattern(pattern);
  const expanded = normalized.includes('{name}')
    ? normalized.replaceAll('{name}', episode)
    : episode + normalized;
  const sanitized = expanded
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!sanitized || sanitized === '.' || sanitized === '..') return episode;
  return sanitized;
}

function naturalCompare(a, b) {
  return new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare(a, b);
}

function normalizeMood(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function normalizePath(value) {
  return path.resolve(value);
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function ensureDirectory(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function listTopLevelFiles(inputPath, extensions) {
  const stat = await fs.stat(inputPath);
  if (stat.isFile()) {
    if (!extensions.has(path.extname(inputPath).toLowerCase())) {
      throw new Error(`不支持的文件类型: ${inputPath}`);
    }
    return [normalizePath(inputPath)];
  }
  const entries = await fs.readdir(inputPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => path.join(inputPath, entry.name))
    .sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));
}

async function scanVideos(inputPath) {
  const files = await listTopLevelFiles(inputPath, VIDEO_EXTENSIONS);
  if (!files.length) throw new Error(`没有找到支持的视频文件: ${inputPath}`);
  return files;
}

async function scanMusic(musicDir) {
  return scanMusicRecursive(musicDir);
}
async function runProcess(command, args, { cwd, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => reject(Object.assign(error, { command, args })));
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      const error = new Error(`${command} 退出码 ${code}: ${stderr.trim() || stdout.trim()}`);
      error.code = code;
      error.command = command;
      error.args = args;
      reject(error);
    });
  });
}

async function probeMedia(filePath, ffprobe, signal) {
  const { stdout } = await runProcess(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=codec_type,codec_name,sample_rate,channels,avg_frame_rate,r_frame_rate',
    '-of', 'json',
    path.resolve(filePath),
  ], { signal });
  let info;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw new Error('ffprobe 返回了无效 JSON: ' + filePath);
  }
  const duration = Number(info.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取有效时长: ' + filePath);
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const frameRate = [video?.avg_frame_rate, video?.r_frame_rate].map((value) => {
    const [numerator, denominator = '1'] = String(value || '').split('/').map(Number);
    const rate = numerator / denominator;
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }).find(Boolean) || null;
  return {
    duration,
    frameRate,
    streams,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
    hasVideo: streams.some((stream) => stream.codec_type === 'video'),
  };
}
async function inspectMusicCatalog(groups, ffprobe, ffmpeg, signal, state, allowEmpty = false) {
  const files = [...groups.values()].flatMap((tracks) => tracks);
  const checked = new Map();
  let cursor = 0;
  let skipped = 0;
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    while (cursor < files.length) {
      const file = files[cursor++];
      const filePath = normalizePath(file);
      let entry;
      try {
        const stat = await fs.stat(file);
        const fingerprint = 'sample5s-v2:' + stat.size + ':' + stat.mtimeMs;
        entry = state.musicCatalog[filePath]?.fingerprint === fingerprint ? state.musicCatalog[filePath] : null;
        if (!entry) {
          entry = { fingerprint, playable: false, duration: null, reason: '' };
          try {
            const info = await probeMedia(file, ffprobe, signal);
            entry.duration = info.duration;
            if (info.hasAudio) {
              // shortcut: sample the middle five seconds for silence; use full-track analysis if quiet intros/outros need separate validation.
              const sampleDuration = Math.min(5, info.duration);
              const sampleStart = Math.max(0, (info.duration - sampleDuration) / 2);
              const { stderr } = await runProcess(ffmpeg, [
                '-hide_banner', '-nostats', '-ss', formatNumber(sampleStart), '-i', file,
                '-t', formatNumber(sampleDuration), '-af', 'volumedetect', '-f', 'null', '-',
              ], { signal });
              const mean = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
              const peak = stderr.match(/max_volume:\s*(-?[\d.]+)\s*dB/);
              entry.playable = Boolean(mean && peak && Number.isFinite(Number(mean[1])) && Number(mean[1]) > -70 && Number.isFinite(Number(peak[1])));
              entry.reason = entry.playable ? '' : '近似静音';
            } else {
              entry.reason = '没有音频流';
            }
          } catch (error) {
            if (signal?.aborted || error.code === 'ENOENT') throw error;
            entry.reason = '无法解码或读取';
          }
          state.musicCatalog[filePath] = entry;
        }
      } catch (error) {
        if (signal?.aborted || (error.code === 'ENOENT' && error.command)) throw error;
        entry = { playable: false, duration: null, reason: '文件无法读取' };
      }
      checked.set(file, entry);
      if (!entry.playable) skipped += 1;
    }
  }));
  const usableGroups = new Map([...groups].flatMap(([mood, tracks]) => {
    const usable = tracks.filter((file) => checked.get(file)?.playable);
    return usable.length ? [[mood, usable]] : [];
  }));
  if (!usableGroups.size && !allowEmpty) throw new Error('背景音乐目录中没有可用的非静音音轨，已检查 ' + files.length + ' 首并跳过 ' + skipped + ' 首');
  return { groups: usableGroups, checked: files.length, skipped, files: [...checked].map(([file, entry]) => ({ file, ...entry })) };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function freezeTailDuration(value, frameRate) {
  const match = /^(\d+):(\d+)$/.exec(String(value || '0:00').trim());
  if (!match) throw new Error('片尾定格时长格式应为 秒:帧，例如 2:15');
  const seconds = Number(match[1]);
  const frames = Number(match[2]);
  if (!frames) return seconds;
  if (!frameRate) throw new Error('视频帧率不可读，无法按帧设置片尾定格时长');
  if (frames >= Math.ceil(frameRate)) throw new Error(`片尾帧数必须小于视频帧率（约 ${Math.ceil(frameRate)} 帧/秒）`);
  return seconds + frames / frameRate;
}

function normalizeTranscript(raw, duration) {
  const source = Array.isArray(raw) ? raw : raw?.segments;
  if (!Array.isArray(source)) throw new Error('字幕 JSON 必须是数组，或包含 segments 数组');
  return source
    .map((segment) => ({
      start: Number(segment.start),
      end: Number(segment.end),
      text: String(segment.text || '').trim(),
      words: Array.isArray(segment.words) ? segment.words : undefined,
    }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .map((segment) => {
      const normalized = { start: clamp(segment.start, 0, duration), end: clamp(segment.end, 0, duration), text: segment.text };
      const words = segment.words?.map((word) => ({ start: Number(word.start), end: Number(word.end), word: String(word.word ?? word.text ?? ''),
        ...(Number.isFinite(word.probability) ? { probability: word.probability } : {}) }));
      if (words?.length && words.every((word, index) => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start && word.start >= normalized.start && word.end <= normalized.end && (!index || word.start >= words[index - 1].start))) normalized.words = words;
      return normalized;
    })
    .filter((segment) => segment.end > segment.start)
    .sort((a, b) => a.start - b.start);
}

async function findTranscript(videoPath, transcriptDir, duration) {
  if (!transcriptDir) return null;
  const stem = path.parse(videoPath).name;
  const candidates = [
    path.join(transcriptDir, `${stem}.json`),
    path.join(transcriptDir, `${stem}.transcript.json`),
    path.join(transcriptDir, `${stem}_transcript.json`),
  ];
  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) continue;
    const raw = JSON.parse(await fs.readFile(candidate, 'utf8'));
    return { path: candidate, segments: normalizeTranscript(raw, duration), source: raw.provider || raw.source || 'sidecar', language: raw.language, languageProbability: raw.language_probability };
  }
  return null;
}

async function findCachedTranscript(outputDir, videoPath, sourceStat, duration, language) {
  const episode = path.parse(videoPath).name;
  const candidate = path.join(outputDir, '.bgm-cache', `${episode}_transcript.json`);
  if (!(await pathExists(candidate))) return null;
  try {
    const raw = JSON.parse(await fs.readFile(candidate, 'utf8'));
    const expectedFp = `${path.resolve(videoPath).toLowerCase()}|${sourceStat.size}|${sourceStat.mtimeMs}`;
    if (!raw || raw.videoFingerprint !== expectedFp) return null;
    if (!Array.isArray(raw.segments) || raw.segments.length === 0) return null;
    if (language && language !== 'auto' && raw.language && raw.language !== language) return null;
    return {
      path: candidate,
      segments: normalizeTranscript(raw, duration),
      source: raw.source || raw.provider || 'cache',
      language: raw.language,
      languageProbability: raw.language_probability,
    };
  } catch {
    return null;
  }
}

async function findCachedScenes(outputDir, videoPath, sourceStat, musicDuration) {
  const episode = path.parse(videoPath).name;
  const candidate = path.join(outputDir, '.bgm-cache', `${episode}_scenes.json`);
  if (!(await pathExists(candidate))) return null;
  try {
    const raw = JSON.parse(await fs.readFile(candidate, 'utf8'));
    const expectedFp = `${path.resolve(videoPath).toLowerCase()}|${sourceStat.size}|${sourceStat.mtimeMs}`;
    if (!raw || raw.sceneDetectorVersion !== SCENE_DETECTOR_VERSION) return null;
    if (raw.videoFingerprint !== expectedFp || !Array.isArray(raw.cuts)) return null;
    if (Number.isFinite(raw.duration) && raw.duration > 0 && musicDuration > 0 && Math.abs(raw.duration - musicDuration) > 1.5) return null;
    const frames = Array.isArray(raw.visualProfile) ? raw.visualProfile : [];
    return {
      cuts: raw.cuts,
      frames,
      silences: [],
      summarizeRange: (start, end) => summarizeVisualRange(frames, start, end),
      fromCache: true,
    };
  } catch {
    return null;
  }
}

async function runTranscriber(videoPath, outputPath, options) {
  const venvPython = path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
  const python = process.env.PYTHON || (await pathExists(venvPython) ? venvPython : 'python');
  const script = options.transcriberScript || path.resolve(__dirname, '..', 'tools', 'transcribe.py');
  if (options.transcriberExecutable && !(await pathExists(options.transcriberExecutable))) {
    throw new Error(`内置转录组件不存在：${options.transcriberExecutable}`);
  }
  const model = options.modelPath || process.env.FASTER_WHISPER_MODEL || 'small';
  const language = options.language || process.env.FASTER_WHISPER_LANGUAGE || 'auto';
  const args = ['--input', videoPath, '--output', outputPath, '--model', model, '--language', language, '--device', 'cpu', '--compute-type', 'int8'];
  await runProcess(options.transcriberExecutable || python, options.transcriberExecutable ? args : [script, ...args], { signal: options.signal });
  const raw = JSON.parse(await fs.readFile(outputPath, 'utf8'));
  const probe = await probeMedia(videoPath, options.ffprobe, options.signal);
  return { path: outputPath, segments: normalizeTranscript(raw, probe.duration), source: raw.provider || 'sidecar', language: raw.language, languageProbability: raw.language_probability };
}

function mergeIntervals(segments, duration, padding = 0.12) {
  const intervals = segments
    .map((segment) => ({ start: clamp(segment.start - padding, 0, duration), end: clamp(segment.end + padding, 0, duration) }))
    .filter((segment) => segment.end > segment.start)
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const interval of intervals) {
    const previous = merged[merged.length - 1];
    if (!previous || interval.start > previous.end) merged.push({ ...interval });
    else previous.end = Math.max(previous.end, interval.end);
  }
  return merged;
}

const NEGATION_PATTERN = /(?:(?:不|没|未|别|无|不是|从不|从没)(?:再|会|想|要|觉得|那么|很|真的|感到|是|有){0,3}|(?:\bnever|\bnot|\bno|n't)(?:\s+[a-z]+){0,3})\s*$/i;
const WEAK_ENGLISH_CUES = new Set(['mom', 'mother', 'dad', 'father', 'family', 'wife', 'husband', 'love', 'loves', 'wedding', 'marry', 'married', 'happy', 'sad', 'sorry', 'thank', 'thanks', 'care', 'home', 'careful', 'danger', 'fight', 'fighting', 'monitor', 'follow', 'finally', 'hope', 'support', '爱', '喜欢', '婚礼', '妈妈', '爸爸', '家人', '小心']);
MOOD_RULES.find((rule) => rule.mood === '浪漫').words.push('我爱你', '我们一直相爱', '我们结婚吧', 'i love my husband', 'i love my wife');
MOOD_RULES.find((rule) => rule.mood === '愤怒').words.push('back off', 'made enough of a scene', 'take her side', 'take his side', "don't even trust me", 'stop going after', 'are you tracking me', 'stop making a scene', 'force an answer', 'spread lies');
for (const cue of ["i'm afraid", 'leave', 'left', 'cry', 'crying', 'tears', 'fun', 'grandmother', 'grandpa', 'dare', 'get out', 'apologize', 'apology', 'help me']) WEAK_ENGLISH_CUES.add(cue);

const STRONG_MOOD_CUES = {
  紧张: [/\b(?:call (?:911|the police|an ambulance)|(?:i'm|i am|we're|we are) (?:really |so |very )?scared|(?:i'm|i am) afraid(?!\s+(?:so|not|that|to)\b)|(?:we're|we are) trapped|help me(?=[!.?]|$)|what if (?:they|he|she) (?:take|takes|hurt|hurts|kill|kills)|who put you up to this)\b/g, /救命|快跑|别过来|我(?:真的|很|好)?害怕/g],
  愤怒: [/\b(?:how dare you|you have no right|(?:i've|i have) had enough|(?:don't|do not) (?:you )?dare|you (?:dared|dare) to|one more (?:step|word)|get out of my way)\b/g,
    /\b(?:forc(?:e|es|ed|ing)|bull(?:y|ies|ied|ying)|threaten(?:s|ed|ing)?|humiliat(?:e|es|ed|ing)|instigat(?:e|es|ed|ing))\s+(?:me|you|him|her|us|them)\b/g,
    /\b(?:(?:you (?:stole|took)|stealing) (?:my|our|the) (?:kids|babies|children)|(?:won't|will not|don't|do not) (?:let you )?(?:hurt|touch|harm) (?:me|you|him|her|them|us|(?:my|our|the) (?:kids|babies|children|girl|boy)))\b/g,
    /\b(?:without (?:my|your|her|his|their) (?:consent|permission)|who said you could)\b/g,
    /别逼我|你竟敢|不准(?:伤害|碰)|(?:别|不要)(?:伤害|碰)(?:我|她|他|孩子)|逼迫|威胁|欺负/g],
  悬疑: [/\b(?:what are you hiding|what's to hide|what is there to hide|trying to pull|tell me the truth|who did this|something is wrong|something's wrong)\b/g, /隐瞒真相|到底是谁|事情不对劲/g],
  爽感: [/\b(?:we won|i won|we did it|you lose|in your face|you got what you deserved)\b/g, /我们赢了|我赢了|终于赢了|大仇得报/g],
  欢快: [/\b(?:(?:i'm|i am|we're|we are) (?:so |really |very )?happy|great news|good news|can't stop laughing)\b/g, /太好了|好开心|开心极了/g],
  浪漫: [/\b(?:i love you|i want to be with you|you mean everything to me|will you marry me)\b/g, /我爱你|我们一直相爱|我们结婚吧/g],
  励志: [/\b(?:i won't give up|we won't give up|believe in yourself|you can do it)\b/g, /不能放弃|相信自己|我不会放弃/g],
  伤感: [/\b(?:(?:i'm|i am) (?:heartbroken|devastated)|i miss you|i lost you|you left me|why (?:the |your )?tears|never see you again)\b/g, /心碎了|再也见不到|我好想你/g],
  温情: [/\b(?:(?:mommy|daddy)'s here|(?:i'm|i am) here(?: for you)?|you are not alone|(?:don't|do not) be (?:afraid|scared)|i'm proud of you)\b/g, /有我在|我陪你|别害怕|别怕|辛苦了/g],
};

const CONTEXT_MOOD_CUES = {
  紧张: [
    /\b(?:contractions? (?:are |is )?(?:too )?frequent|(?:premature|patient|babies|baby).{0,35}in distress|(?:deliver|operate) immediately|(?:get|bring) (?:a |the )?(?:gurney|stretcher)|(?:must|please|have to) save (?:her|him|them|the baby)|(?:my |her |his )?stomach hurts(?: so much)?|(?:i'm|i am) begging you)\b/g,
    /\b(?:what if .{0,25}(?:take|hurt|kill)|(?:can|could|will) .{0,20}take (?:the |my |our )?(?:kids|children)|(?:get|call) the doctor right away)\b/g,
    /\b(?:it hurts[.!]|my stomach.{0,25}(?:babies|children|hurt)|(?:i |we )?(?:must|have to|need to) save (?:her|him|them)|(?:kids|babies|children) (?:are |is )?not safe)\b/g,
    /宫缩|胎儿.{0,6}危险|立即(?:手术|分娩)|救救(?:我|他|她|孩子)|快叫医生|疼得厉害/g,
  ],
  愤怒: [
    /\b(?:i warned you|(?:has|have|had) the nerve|(?:can't|cannot|won't) let (?:them|her|him|you) spread lies|spread(?:ing)? lies|false (?:content|accusations)|(?:you|he|she|they) .{0,20}(?:sent someone to steal|tried to take|took|stole|dragged) (?:my |our |the |two of the )?(?:kids|children|babies|newborns)|take (?:my|our) children)\b/g,
    /\b(?:harass(?:ing)? (?:me|you|us|her|him)|settle this score|(?:you|she|he) (?:still )?(?:don't|doesn't|didn't) (?:get it|respect)|you (?:were|are) wrong|what gives (?:you|her|him|them) the right|(?:you |she |he )?(?:never agreed|already refused)|cease and desist|without consent|force (?:your|my|her|his) hand)\b/g,
    /\b(?:you (?:don't|do not) get to (?:make|decide)|stay (?:away|out of it)|turn against|taking her side|what (?:the hell|nonsense)|you (?:only|just) want (?:the |my |our )?(?:boys|money)|(?:you |she |he )?(?:won't|will not|can't|cannot) (?:let .{0,10})?(?:hurt|touch|take) (?:me|you|him|her|them|us|(?:my|our|the) (?:kids|babies|children))|(?:i |we )?(?:can't|cannot|won't|will not) (?:help you |let .{0,15})?(?:hurt|take) (?:me|you|him|her|them|us|(?:my|our|the) (?:kids|babies|children))|forced .{0,20}(?:out|divorce)|don't disappoint me again)\b/g,
    /你凭什么|你没资格|没经过.{0,5}同意|我警告你|造谣|抢走.{0,5}孩子|不许再来|别来骚扰|你(?:根本|还是)?不明白|你(?:只|就)要.{0,3}男孩/g,
  ],
  悬疑: [
    /\b(?:paternity test|birth certificates?|(?:test|dna) results|(?:get|take) a sample|alleged father|(?:who|what) sent it|what's (?:his|her|their) (?:deal|plan)|what kind of (?:note|gift)|(?:open|unbox) it|find out in public|special note|must open it themselves|(?:children|kids) (?:aren't|are not) here yet|(?:where are|where're) (?:the|my|our) (?:children|kids)|(?:don't|do not) tell .{0,30}(?:yet|family))\b/g,
    /亲子鉴定|检测结果|出生证明|幕后|到底怎么回事|打开看看|孩子.{0,4}还没来|暂时别告诉/g,
  ],
  爽感: [/\b(?:call (?:him|her|them) out publicly|(?:i'll|i will) respond in public|make (?:him|her|them) pay|you'll pay for this)\b/g, /当众揭穿|公开回应|让你付出代价/g],
  欢快: [/\b(?:we're|we are|i'm|i am) going to be (?:so |very |really )?happy\b/g, /双喜临门|开开心心/g],
  伤感: [
    /\b(?:(?:we're|we are|i'm|i am) divorced|(?:you|he|she) used to comfort me|nothing (?:more )?to say|treasure things.{0,12}not people|(?:i'm|i am|so) miserable|been (?:through|treated) so (?:much|unfairly)|(?:gave|give) birth.{0,20}(?:by yourself|alone)|(?:he|she) always promised.{0,25}(?:here|with me)|(?:he's|she's|he is|she is) not here|(?:i'm|i am) done waiting)\b/g,
    /\b(?:doesn't erase the past|(?:you |he |she )?still blame me|past blaming|save the rest of your words for|carry everything on your own)\b/g,
    /我们离婚了|再也没什么好说|你以前.{0,4}安慰|我好委屈|受了.{0,4}委屈|独自.{0,5}生下|答应过.{0,5}陪我|我不等了/g,
  ],
  温情: [
    /\b(?:in (?:very )?good hands|(?:babies|baby|children|kids|triplets) (?:are |is |all |so |very |doing )*(?:stable|healthy|safe|wonderfully)|(?:they're|they are|all) (?:safe|stable)|strong heartbeats|(?:grandma|grandpa) loves you|(?:hold|holding) my grand(?:son|daughter)|safe and sound|that's (?:all )?behind you now|feeling any better|(?:don't|do not) carry it all by yourself|(?:i |we )?(?:have|got) (?:them|you).{0,15}that's enough)\b/g,
    /孩子.{0,6}(?:平安|健康|稳定)|心跳很好|奶奶爱你|爷爷爱你|都过去了|别一个人扛|有你们就够了/g,
  ],
};
for (const [mood, patterns] of Object.entries(CONTEXT_MOOD_CUES)) STRONG_MOOD_CUES[mood].push(...patterns);

function moodWordHits(text, rule) {
  const searchableText = sanitizeTextForCues(text).toLowerCase();
  return rule.words.filter((word) => {
    const keyword = word.toLowerCase();
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+');
    const pattern = new RegExp(/^[a-z]/.test(keyword) ? `(?<![a-z'])${escaped}(?![a-z'])` : escaped, 'g');
    return [...searchableText.matchAll(pattern)].some((match) => {
      const prefix = searchableText.slice(Math.max(0, match.index - 48), match.index).split(/[.,!?;。！？；，\n]/).at(-1);
      if (rule.mood === '悬疑' && /(?:when|if)\s*$/.test(prefix) && /something(?:'s| is) wrong/.test(match[0])) return false;
      if (rule.mood === '温情' && /(?:as long as|if|hope|wish|whether|want.{0,18}to be)\s*(?:the\s+)?$/.test(prefix) && /safe|stable|healthy/.test(match[0])) return false;
      return !NEGATION_PATTERN.test(prefix);
    });
  });
}

function moodCandidates(text) {
  const normalized = String(text || '').toLowerCase().replace(/[’‘]/g, "'");
  return MOOD_RULES.map((rule) => {
    const phrases = moodWordHits(normalized, { mood: rule.mood, words: [...new Set((STRONG_MOOD_CUES[rule.mood] || []).flatMap((pattern) => [...normalized.matchAll(pattern)].map((match) => match[0])))] });
    const usableHits = [...new Set([...moodWordHits(normalized, rule).filter((hit) => !WEAK_ENGLISH_CUES.has(hit)), ...phrases])];
    const phraseHits = usableHits.filter((hit) => hit.length >= 3 || hit.includes(' ')).length;
    return { mood: rule.mood, hits: usableHits, strong: phrases.length > 0, score: usableHits.length + phraseHits * 0.25 + phrases.length * 2 };
  }).filter((result) => result.score > 0).sort((a, b) => b.score - a.score || b.hits.length - a.hits.length);
}

function inferMood(transcript, groups, override) {
  if (override) {
    const folder = findMoodFolder(override, groups);
    if (!folder) throw new Error(`找不到指定情绪目录“${override}”，已有目录: ${[...groups.keys()].join(', ')}`);
    return { mood: folder, detectedMood: override, reason: `人工覆盖: ${override}` };
  }

  const text = (transcript?.segments || []).map((segment) => segment.text).join(' ');
  const hits = moodCandidates(text);
  if (hits.length) {
    const target = findMoodFolder(hits[0].mood, groups);
    const mood = target || findMoodFolder(DEFAULT_MOOD, groups);
    return { mood, detectedMood: hits[0].mood, review: !target, reason: `对白情绪线索: ${hits[0].hits.join('、')}${target ? '' : `；识别为${hits[0].mood}，目标目录无可用曲目，${mood ? '回退到' + mood : '留白'}`}` };
  }
  const fallback = findMoodFolder(DEFAULT_MOOD, groups);
  return { mood: fallback, detectedMood: '平静', moodSource: 'neutral-bed', review: true, reason: '配乐建议: 平静；对白未提供明确情绪线索，采用低强度叙事铺底（低置信度），待试听' };
}

function chooseTrack(groups, mood, trackUses, episodeTracks, metadata = new Map(), changeTrack = false, previousTrack = null, context = {}) {
  const compatibleFolders = context.allowCompatible ? findCompatibleFolders(mood, groups) : [];
  const primaryPool = (groups.get(mood) || []).filter((track) => track !== previousTrack);
  const compatPool = compatibleFolders.slice(1).flatMap((folder) => groups.get(folder) || []).filter((track) => track !== previousTrack);
  const defaultFolder = findMoodFolder(DEFAULT_MOOD, groups);
  const defaultPool = (groups.get(defaultFolder) || []).filter((track) => track !== previousTrack);
  const preferred = primaryPool.length ? primaryPool : compatPool.length ? compatPool : defaultPool;
  const unused = preferred.filter((track) => !episodeTracks.has(track));
  const neutral = changeTrack ? (compatPool.length ? compatPool : defaultPool) : [];
  const unusedNeutral = neutral.filter((track) => !episodeTracks.has(track));
  const candidates = unused.length ? unused : unusedNeutral.length ? unusedNeutral : preferred.length ? preferred : neutral;
  if (!candidates.length) return null;

  const targetIntensity = context.targetIntensity || (/紧张|愤怒|冲突|爽感|02a|02b|03a|03b|04/.test(mood) ? 3 : /浪漫|欢快|励志|05|08|01b|06a/.test(mood) ? 2 : 1);
  const useMultiFactor = Boolean(context.catalogProfiles?.size || context.semanticTrackScores?.size || context.visualTone);
  if (useMultiFactor) {
    return [...candidates].sort((a, b) => {
      const scoreDiff = scoreTrackCandidate(b, { ...context, mood, targetIntensity, metadata, trackUses }) -
        scoreTrackCandidate(a, { ...context, mood, targetIntensity, metadata, trackUses });
      return scoreDiff || naturalCompare(path.basename(a), path.basename(b));
    })[0];
  }
  return [...candidates].sort((a, b) => {
    const intensityDifference = Math.abs((metadata.get(a)?.intensity || 2) - targetIntensity) - Math.abs((metadata.get(b)?.intensity || 2) - targetIntensity);
    const useDiff = (trackUses.get(a) || 0) - (trackUses.get(b) || 0);
    return intensityDifference || useDiff || naturalCompare(path.basename(a), path.basename(b));
  })[0];
}

const DEFAULT_TRANSITION_FADE_SECONDS = 1;

function classifyMoodText(text) {
  const result = moodCandidates(text)[0];
  if (result) return { mood: result.mood, hits: result.hits, strong: result.strong, score: result.score };
  return { mood: null, hits: [] };
}

function splitTranscriptSegment(segment) {
  if (!segment.words?.length) return [{ ...segment, timingSource: 'segment' }];
  const clauses = [];
  let words = [];
  const flush = () => {
    if (words.length) clauses.push({ start: words[0].start, end: words.at(-1).end, text: words.map((word) => word.word).join('').trim(), words, timingSource: 'word' });
    words = [];
  };
  for (const word of segment.words) {
    if (/^(?:but|however|yet|though|although|instead)\b|^(?:但是|可是|不过|然而)/i.test(word.word.trim())) flush();
    words.push(word);
    if (/[。！？!?；;.]\s*$/.test(word.word)) flush();
  }
  flush();
  return clauses;
}

function pickSectionMood(moodRuns, start, end, fallbackMood) {
  const scores = new Map();
  for (const run of moodRuns) {
    const overlap = Math.max(0, Math.min(end, run.end) - Math.max(start, run.start));
    if (!overlap) continue;
    const score = (run.hitCount || run.segmentCount) * (1 + overlap);
    scores.set(run.mood, (scores.get(run.mood) || 0) + score);
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || fallbackMood;
}

const MIN_MOOD_RUN_SECONDS = 3;
const MIN_MOOD_RUN_HITS = 2;

function collectMoodRuns(classified, sceneCuts = []) {
  const runs = [];
  for (const item of classified.filter((segment) => segment.mood).sort((a, b) => a.start - b.start)) {
    const current = runs.at(-1);
    if (current?.mood === item.mood && item.start - current.end <= 12 && !sceneCuts.some((cut) => cut.time >= current.end && cut.time <= item.start)) {
      current.end = Math.max(current.end, item.end);
      current.hitCount += item.hits.length;
      current.segmentCount += 1;
      current.evidenceSeconds += Math.max(0, item.end - item.start);
      current.strong ||= item.strong;
    } else {
      runs.push({ mood: item.mood, start: item.start, end: item.end, hitCount: item.hits.length, segmentCount: 1, evidenceSeconds: item.end - item.start, strong: item.strong });
    }
  }

  return runs.filter((run) => run.strong || run.evidenceSeconds >= MIN_MOOD_RUN_SECONDS && (run.segmentCount >= 2 || run.hitCount >= MIN_MOOD_RUN_HITS || run.evidenceSeconds >= 6));
}

function sectionReason(classified, start, end, options, detectedMood, moodSource, contextHits = []) {
  if (options.mood) return '人工覆盖: ' + options.mood;
  if (moodSource === 'neutral-bed') return '配乐建议: 平静；本段缺少明确情绪线索，采用低强度叙事铺底（低置信度），待试听';
  const words = [...new Set(classified
    .filter((item) => item.mood === detectedMood && Math.min(end, item.end) > Math.max(start, item.start))
    .flatMap((item) => item.hits).concat(contextHits))].slice(0, 4);
  return `配乐建议: ${detectedMood}；${moodSource === 'scene-context' ? '同场景对白上下文（中置信度）' : '本段对白线索'}${words.length ? ': ' + words.join('、') : '，待复核'}`;
}

function buildMusicPlan({ duration, transcript, groups, options, trackUses, sceneCuts = [] }) {
  const scenePriority = options.scenePriority !== false;
  const requestedSegmentLimit = Number(options.maxTracksPerEpisode ?? 3);
  const configuredSegmentLimit = Number.isSafeInteger(requestedSegmentLimit) && requestedSegmentLimit >= 0 ? requestedSegmentLimit : 3;
  const requestedMinimum = Number(options.minTracksPerEpisode ?? 1);
  if (!Number.isSafeInteger(requestedMinimum) || requestedMinimum < 1 || configuredSegmentLimit && requestedMinimum > configuredSegmentLimit) throw new Error('每集 BGM 下限必须为正整数，且不能高于生效的上限');
  const maxSegments = configuredSegmentLimit || Infinity;
  let minimumTarget = Math.min(requestedMinimum, Math.max(1, Math.floor(duration / 6)));
  const episodeTracks = new Set();
  const baseMood = inferMood(transcript, groups, options.mood);
  const rawSegments = transcript?.segments || [];
  const isRequiredCut = (cut) => isTrueSceneTransition(cut);
  const strongCuts = sceneCuts.filter(isRequiredCut);
  const classified = rawSegments.flatMap(splitTranscriptSegment).map((segment) => options.mood
    ? { ...segment, mood: baseMood.detectedMood, hits: [] }
    : { ...segment, ...classifyMoodText(segment.text) });
  // Rejoin ASR fragments only when one cue spans adjacent clauses, without borrowing a neighbour's complete statement.
  for (let index = 0; !options.mood && index < classified.length - 1; index += 1) {
    const first = classified[index];
    const second = classified[index + 1];
    if (second.start - first.end > 1.5 || second.end - first.start > 12 || strongCuts.some(cut => cut.time > first.start && cut.time <= second.start)) continue;
    const joined = moodCandidates(first.text + ' ' + second.text).find(candidate => candidate.strong && candidate.hits.some(hit =>
      !moodCandidates(first.text).some(local => local.hits.includes(hit)) && !moodCandidates(second.text).some(local => local.hits.includes(hit))));
    if (joined) for (const item of [first, second]) if (!item.mood) Object.assign(item, { mood: joined.mood, hits: joined.hits, strong: true, score: joined.score });
  }
  const moodRuns = collectMoodRuns(classified, strongCuts);
  const candidates = [];
  for (let index = 1; index < moodRuns.length; index += 1) {
    const previous = moodRuns[index - 1];
    const current = moodRuns[index];
    if (previous.mood === current.mood) continue;
    const gapStart = Math.min(previous.end, current.start);
    const gapEnd = current.start;
    const scene = sceneCuts.filter((cut) => cut.time >= gapStart - 0.2 && cut.time <= gapEnd + 0.2 && (!scenePriority || Math.abs(cut.time - current.start) <= 1.5))
      .sort((a, b) => Math.abs(a.time - current.start) - Math.abs(b.time - current.start))[0];
    const pause = gapEnd - gapStart >= 0.3;
    candidates.push({
      boundary: clamp(scene?.time ?? (pause ? gapEnd - Math.min(0.2, (gapEnd - gapStart) / 2) : current.start), 0, duration),
      window: [gapStart, gapEnd], sceneTime: scene?.time,
      nextMood: current.mood,
      reason: scene ? '持续对白情绪转折与镜头候选重合' : pause ? '持续对白情绪转折，落在对白停顿' : '持续对白情绪转折，落在句段边界',
      score: current.hitCount * 2 + Math.min(current.evidenceSeconds, 12) / 3 + Number(Boolean(current.strong)),
    });
  }
  for (let index = 0; index < moodRuns.length; index += 1) {
    const run = moodRuns[index];
    const sceneStart = Math.max(0, ...strongCuts.filter(cut => cut.time <= run.start).map(cut => cut.time));
    const leadDialogue = rawSegments.some(segment => segment.start < run.start && segment.end <= run.start && segment.end >= Math.max(sceneStart, run.start - 12));
    if (run.strong && !leadDialogue && run.start > (moodRuns[index - 1]?.end || 0) + 12) candidates.push({ boundary: run.start - 0.2, nextMood: run.mood,
      reason: '明确情绪证据与前段间隔较长，按局部对白进入，待试听', score: run.hitCount });
    const expiry = run.end + 12;
    if (run.strong && run.evidenceSeconds < 3 && expiry < duration && (!moodRuns[index + 1] || moodRuns[index + 1].start > expiry) &&
      !rawSegments.some(segment => segment.start >= run.end && segment.start < expiry)) {
      candidates.push({ boundary: expiry, neutralReset: true, reason: '独立短句后长时间无后续对白，转为低强度叙事铺底，待试听', score: 0.25 });
    }
  }
  if (scenePriority) for (const cut of sceneCuts) {
    if (!isRequiredCut(cut)) continue;
    candidates.push({ boundary: cut.time, sceneTime: cut.time, sceneChange: true, changeTrack: true,
      reason: `转场必换曲：检测到场景变化${cut.transitionEvidence ? '（' + cut.transitionEvidence + '）' : ''}，更换曲目`, score: Math.max(cut.score / 10, (cut.novelty || 0) * 10) });
  }
  if (!options.mood) for (let index = 1; index < rawSegments.length; index += 1) {
    const pauseStart = rawSegments[index - 1].end;
    const pauseEnd = rawSegments[index].start;
    if (pauseEnd - pauseStart < 2.5) continue;
    const scene = sceneCuts.filter(cut => cut.time >= pauseStart && cut.time <= pauseEnd + 0.2)
      .sort((a, b) => Math.abs(a.time - pauseEnd) - Math.abs(b.time - pauseEnd))[0];
    const preceding = moodRuns.find(run => run.hitCount >= 2 && run.end <= pauseEnd && pauseEnd - run.end <= 12);
    if (!scene || !preceding || moodRuns.some(run => run.start < pauseEnd && run.end > pauseEnd)) continue;
    candidates.push({ boundary: scene.time, window: [pauseStart, pauseEnd], sceneTime: scene.time, neutralReset: true,
      reason: '持续情绪后的镜头变化与较长停顿重合，重新判断本场景配乐方向，待试听', score: 2 });
  }
  const minimumSegmentDuration = Math.min(12, duration);
  const boundaries = [];
  const canSplit = (time, spacing, allowShortTail = true) => {
    const points = [0, ...boundaries.map((item) => item.boundary), duration].sort((a, b) => a - b);
    const index = points.findIndex((end) => end > time);
    if (index < 1 || time - points[index - 1] < spacing || points[index] - time < (allowShortTail && index === points.length - 1 ? Math.min(6, spacing) : spacing)) return false;
    const split = [...points, time].sort((a, b) => a - b);
    return split.slice(1).reduce((sum, end, i) => sum + Math.max(1, Math.floor((end - split[i] + 0.000001) / 6)), 0) >= minimumTarget;
  };
  if (scenePriority) {
    for (const candidate of candidates.filter((item) => item.sceneChange).sort((a, b) => a.boundary - b.boundary)) {
      if (candidate.boundary <= 0 || candidate.boundary >= duration) continue;
      const existing = boundaries.find((item) => Math.abs(item.boundary - candidate.boundary) < 0.25);
      if (existing) {
        if (candidate.sceneChange) Object.assign(existing, { boundary: candidate.boundary, sceneTime: candidate.sceneTime, sceneChange: true });
        existing.nextMood ||= candidate.nextMood;
        existing.neutralReset ||= candidate.neutralReset;
        existing.reason = [...new Set([existing.reason, candidate.reason])].join('；');
      } else boundaries.push({ ...candidate, required: true, changeTrack: true });
    }
  }
  for (const candidate of candidates.filter((item) => !item.sceneChange).sort((a, b) => b.score - a.score || a.boundary - b.boundary)) {
    const existing = boundaries.find((item) => Math.abs(item.boundary - candidate.boundary) < 0.25);
    if (existing) { existing.nextMood ||= candidate.nextMood; existing.reason += '；' + candidate.reason; continue; }
    if (boundaries.length >= maxSegments - 1) continue;
    if (canSplit(candidate.boundary, minimumSegmentDuration)) boundaries.push(candidate);
  }
  const requiredPoints = [0, ...boundaries.map((item) => item.boundary), duration].sort((a, b) => a - b);
  minimumTarget = Math.min(requestedMinimum, requiredPoints.slice(1).reduce((sum, end, index) =>
    sum + Math.max(1, Math.floor((end - requiredPoints[index] + 0.000001) / 6)), 0));
  const minimumCandidates = sceneCuts.map((cut) => ({ boundary: cut.time, sceneTime: cut.time, score: cut.score,
    changeTrack: true, reason: '满足每集 BGM 下限，优先在镜头变化处换曲，待试听' }));
  for (let index = 1; index < rawSegments.length; index += 1) {
    const start = rawSegments[index - 1].end;
    const end = rawSegments[index].start;
    if (end - start >= 0.3) minimumCandidates.push({ boundary: (start + end) / 2, score: end - start,
      changeTrack: true, reason: '满足每集 BGM 下限，在对白停顿处换曲，待试听' });
  }
  minimumCandidates.sort((a, b) => Number(Boolean(b.sceneTime)) - Number(Boolean(a.sceneTime)) || b.score - a.score);
  for (const spacing of [12, 6]) for (const candidate of minimumCandidates) {
    if (boundaries.length >= minimumTarget - 1) break;
    if (canSplit(candidate.boundary, spacing, false)) boundaries.push(candidate);
  }
  while (boundaries.length < minimumTarget - 1) {
    const points = [0, ...boundaries.map((item) => item.boundary), duration].sort((a, b) => a - b);
    const [start, end] = points.slice(1).map((end, index) => [points[index], end]).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
    const capacity = Math.floor((end - start + 0.000001) / 6);
    if (capacity < 2) break;
    boundaries.push({ boundary: start + (end - start) * Math.floor(capacity / 2) / capacity, changeTrack: true,
      reason: '满足每集 BGM 下限：无合适转场或停顿，按可用时长补足换曲，待试听' });
  }
  boundaries.sort((a, b) => a.boundary - b.boundary);
  for (const boundary of boundaries.slice(0, minimumTarget - 1)) boundary.changeTrack = true;
  const points = [0, ...boundaries.map((item) => item.boundary), duration];
  const ranges = points.slice(1).map((end, index) => [points[index], end]);
  const sections = [];
  for (const [start, end] of ranges) {
    const previous = sections.at(-1);
    const transition = boundaries.find((item) => Math.abs(item.boundary - start) < 0.001);
    const local = classified.filter(item => Math.min(item.end, end) > Math.max(item.start, start));
    const sceneStart = Math.max(0, ...strongCuts.filter(cut => cut.time <= start).map(cut => cut.time), ...boundaries.filter(item => item.neutralReset && item.boundary <= start).map(item => item.boundary));
    const sceneEnd = Math.min(duration, ...strongCuts.filter(cut => cut.time > start).map(cut => cut.time), ...boundaries.filter(item => item.neutralReset && item.boundary > start).map(item => item.boundary));
    const contextual = classified.filter(item => item.end > sceneStart && item.start < sceneEnd && item.end > start - 24 && item.start < start + 24);
    const context = moodCandidates(contextual.map(item => item.text).join(' '))[0];
    const localMood = pickSectionMood(moodRuns, start, end, null);
    const joined = moodCandidates(local.map(item => item.text).join(' '))[0];
    const contextualMood = contextual.length > 1 ? context?.mood : null;
    const transitionRun = moodRuns.find(run => run.mood === transition?.nextMood && run.start >= start - 0.5 && run.start < start + 2);
    const briefTransition = transitionRun && transitionRun.evidenceSeconds < 3 && transitionRun.hitCount < 2;
    const localDominates = !transition?.nextMood || localMood === transition.nextMood || briefTransition && moodRuns.some(run => run.mood === localMood && run.hitCount >= 2 && Math.min(run.end, end) - Math.max(run.start, start) >= 3);
    const mood = options.mood ? baseMood.detectedMood : (localDominates ? localMood : null) || transition?.nextMood || (joined?.strong ? joined.mood : null) || contextualMood || '平静';
    const moodSource = options.mood ? 'manual' : localMood || joined?.strong && joined.mood === mood ? 'dialogue' : contextualMood === mood ? 'scene-context' : 'neutral-bed';
    const contextHits = moodSource === 'scene-context' ? context.hits : joined?.mood === mood ? joined.hits : [];
    if (previous && previous.mood === mood && !transition?.changeTrack) { previous.end = end; continue; }
    sections.push({ start, end, mood, moodSource, contextHits, transition });
  }
  const segments = [];
  const hasFineCatalog = [...groups.keys()].some((name) => /^\d{2}[a-z]_/.test(name));
  const semanticSections = options.semanticContext?.sections || null;
  for (let secIndex = 0; secIndex < sections.length; secIndex += 1) {
    const section = sections[secIndex];
    let { start, end, mood: detectedMood, moodSource, contextHits, transition } = section;
    let targetIntensity = null;
    let plotKeywords = '';
    const visualTone = options.semanticContext?.summarizeRange?.(start, end)?.visualTone || null;
    const speechRatio = options.semanticContext?.prosodyForRange?.(start, end)?.speechRatio ?? 0.5;
    let semanticTrackScores = null;
    let semanticOverrideReason = '';

    if (!options.mood && semanticSections?.[secIndex]) {
      const sem = semanticSections[secIndex];
      semanticTrackScores = sem.trackScores || null;
      plotKeywords = sem.text || '';
      if (sem.decision && (moodSource === 'neutral-bed' || hasFineCatalog || sem.decision.confidence === 'high')) {
        detectedMood = sem.decision.detectedMood;
        moodSource = sem.decision.moodSource;
        targetIntensity = sem.decision.intensity;
        contextHits = sem.decision.hits?.length ? sem.decision.hits : contextHits;
        if (sem.decision.semanticScore !== null) {
          semanticOverrideReason = `语义+多模态匹配(${sem.decision.semanticScore.toFixed(2)})`;
        }
      }
    }

    const targetMood = findMoodFolder(detectedMood, groups);
    const mood = targetMood || findMoodFolder(DEFAULT_MOOD, groups);
    const previous = segments.at(-1);
    const track = chooseTrack(
      groups,
      mood,
      trackUses,
      episodeTracks,
      options.trackMetadata,
      transition?.changeTrack || episodeTracks.size < requestedMinimum,
      transition?.required ? previous?.track : null,
      {
        allowCompatible: hasFineCatalog,
        targetIntensity,
        speechRatio,
        visualTone,
        plotKeywords,
        semanticTrackScores,
        catalogProfiles: options.catalogProfiles,
        recentTracks: options.recentTracks,
      },
    );
    if (transition?.required && (!track || track === previous?.track)) throw new Error(`${formatNumber(start)} 秒处必须换曲，但没有另一首匹配情绪或兼容中性的合格曲目；请补充或确认曲目后重试。`);
    const metadata = options.trackMetadata?.get(track);
    const musicMood = track ? [...groups].find(([, tracks]) => tracks.includes(track))?.[0] : null;
    const compatibleFallback = track && !(groups.get(mood) || []).includes(track);
    const evidence = moodRuns.filter((run) => run.mood === detectedMood && Math.min(end, run.end) > Math.max(start, run.start));
    const review = Boolean(transition?.changeTrack) || !targetMood || (!evidence.length && !['semantic', 'semantic+dialogue', 'web-ai'].includes(moodSource)) || compatibleFallback || !track;
    const reason = [
      start > 0 ? boundaries.find((item) => Math.abs(item.boundary - start) < 0.001)?.reason : '',
      sectionReason(classified, start, end, options, detectedMood, moodSource, contextHits),
      semanticOverrideReason,
      detectedMood && !targetMood ? `建议为${detectedMood}，目标目录无可用曲目，${mood ? '回退到' + mood : '留白'}` : '',
      compatibleFallback ? '目标情绪曲目不足，使用兼容曲目' : '',
      !track ? '无匹配音乐，留白待检查' : review ? '自动配乐建议与切点待试听复核' : '',
    ].filter(Boolean).join('；');
    if (previous && previous.track === track && previous.detectedMood === detectedMood) { previous.end = end; previous.reason += '；后续相近需求继续原曲'; previous.review ||= review; continue; }
    if (track) { episodeTracks.add(track); trackUses.set(track, (trackUses.get(track) || 0) + 1); }
    const effectiveIntensity = metadata?.intensity || targetIntensity || null;
    const autoCue = effectiveIntensity === 3 ? (metadata?.autoImpactCueIn || metadata?.autoCueIn || 0) : (metadata?.autoCueIn || 0);
    const cueIn = Number.isFinite(metadata?.cueIn) && metadata.cueIn > 0 ? metadata.cueIn : (options.smartCueIn !== false ? autoCue : 0);
    const cliffhangerTail = Boolean(secIndex === sections.length - 1 && effectiveIntensity >= 3 && options.adaptiveLoudness !== false);
    segments.push({
      start, end, mood: musicMood || '中性留白', detectedMood, moodSource,
      moodConfidence: moodSource === 'neutral-bed' ? 'low' : moodSource === 'scene-context' ? 'medium' : moodSource === 'manual' ? 'manual' : 'high',
      moodFallback: !targetMood || compatibleFallback, track, reason, review,
      cueIn, intensity: effectiveIntensity, speechRatio, visualTone, cliffhangerTail,
      instrumentalStatus: metadata?.status || (track ? 'unknown' : 'silence'),
      vocalEvidence: metadata?.analysis?.intervals || [],
      transition: boundaries.find((item) => Math.abs(item.boundary - start) < 0.001) || null,
      timingSource: classified.some((item) => item.timingSource === 'word') ? 'word' : 'segment',
    });
  }
  const sceneCandidates = sceneCuts.map((cut) => {
    const segment = segments.find((item) => item.start > 0 && Math.abs(item.start - cut.time) < 0.25);
    return { ...cut, required: scenePriority && isRequiredCut(cut), used: Boolean(segment), reason: segment?.transition?.reason || '普通镜头候选或转场必换已关闭；未触发情绪换曲或数量补足' };
  });
  if (sceneCandidates.some((cut) => cut.required && !cut.used)) throw new Error('检测到转场却未能更换曲目，请检查转场计划后重试');
  const actualTracks = new Set(segments.map((segment) => segment.track).filter(Boolean)).size;
  const trackCount = { minimum: requestedMinimum, maximum: configuredSegmentLimit, actual: actualTracks, segments: segments.length, met: actualTracks >= requestedMinimum,
    exceededBy: configuredSegmentLimit ? Math.max(0, segments.length - configuredSegmentLimit) : 0 };
  trackCount.warning = trackCount.met ? '' : `未达到每集至少 ${requestedMinimum} 首：实际 ${actualTracks} 首；${minimumTarget < requestedMinimum ? '有效配乐时长不足或受必换点分段限制，补足片段至少保留 6 秒' : '当前情绪及兼容中性曲目不足，不使用不匹配或未通过筛选的曲目补数'}。`;
  if (trackCount.exceededBy) trackCount.warning += `转场必换优先：设置上限 ${configuredSegmentLimit} 段，实际 ${segments.length} 段，超出 ${trackCount.exceededBy} 段。`;
  return { baseMood, segments, sceneCandidates, trackCount, planningVersion: PLANNING_VERSION };
}

async function detectSceneCandidates(videoPath, duration, options, transcriptSegments = []) {
  return detectMultiModalScenes(videoPath, duration, options, transcriptSegments);
}

function clipIntervals(intervals, start, end) {
  return intervals
    .map((interval) => ({ start: Math.max(start, interval.start), end: Math.min(end, interval.end) }))
    .filter((interval) => interval.end > interval.start);
}

function buildDuckExpression(intervals, duckDb) {
  const duckVolume = formatNumber(Math.pow(10, duckDb / 20));
  return intervals.reduceRight((next, interval) => {
    const start = formatNumber(interval.start);
    const end = formatNumber(interval.end);
    const fade = Math.min(0.12, Math.max(0.001, (interval.end - interval.start) / 2));
    const downEnd = Math.min(interval.end, interval.start + fade);
    const upStart = Math.max(interval.start, interval.end - fade);
    const current = 'if(lt(t,' + formatNumber(downEnd) + '),1-(1-' + duckVolume + ')*(t-' + start + ')/' + formatNumber(fade) +
      ',if(lt(t,' + formatNumber(upStart) + '),' + duckVolume +
      ',if(lt(t,' + end + '),' + duckVolume + '+(1-' + duckVolume + ')*(t-' + formatNumber(upStart) + ')/' + formatNumber(fade) + ',1)))';
    return 'if(between(t,' + start + ',' + end + '),' + current + ',' + next + ')';
  }, '1');
}

function transitionFadeSeconds(options) {
  const requested = Number(options?.transitionFadeDuration);
  return Number.isFinite(requested) ? Math.max(0, requested) : DEFAULT_TRANSITION_FADE_SECONDS;
}

function buildMultiTrackFilter(segments, duration, options, intervals, hasDialogue = true, dialogueLufs = null) {
  return buildProMultiTrackFilter(segments, duration, options, intervals, hasDialogue, dialogueLufs);
}

function formatNumber(value) {
  return Number(value.toFixed(3)).toString();
}

function buildAudioFilter(duration, options, intervals) {
  const filters = [];
  const fadeIn = clamp(Number(options.fadeIn) || 0, 0, duration);
  const fadeOut = clamp(Number(options.fadeOut) || 0, 0, duration);
  if (fadeIn > 0) filters.push('afade=t=in:st=0:d=' + formatNumber(fadeIn));
  if (fadeOut > 0) filters.push('afade=t=out:st=' + formatNumber(Math.max(0, duration - fadeOut)) + ':d=' + formatNumber(fadeOut));
  const bgmVolumeDb = Number.isFinite(Number(options.bgmVolumeDb)) ? clamp(Number(options.bgmVolumeDb), -24, 6) : 0;
  if (bgmVolumeDb !== 0) filters.push('volume=' + formatNumber(bgmVolumeDb) + 'dB');
  if (options.autoDuck && intervals.length && options.duckDb < 0) {
    const duckVolume = formatNumber(Math.pow(10, options.duckDb / 20));
    const expressions = intervals.map(({ start, end }) => {
      const fade = Math.min(0.12, Math.max(0.001, (end - start) / 2));
      const downEnd = Math.min(end, start + fade);
      const upStart = Math.max(start, end - fade);
      return 'if(lt(t,' + formatNumber(downEnd) + '),1-(1-' + duckVolume + ')*(t-' + formatNumber(start) + ')/' + formatNumber(fade) +
        ',if(lt(t,' + formatNumber(upStart) + '),' + duckVolume +
        ',if(lt(t,' + formatNumber(end) + '),' + duckVolume + '+(1-' + duckVolume + ')*(t-' + formatNumber(upStart) + ')/' + formatNumber(fade) + ',1)))';
    });
    const expression = expressions.reduceRight((next, current, index) =>
      'if(between(t,' + formatNumber(intervals[index].start) + ',' + formatNumber(intervals[index].end) + '),' + current + ',' + next + ')', '1');
    filters.push("volume=volume='" + expression + "':eval=frame");
  }
  filters.push('alimiter=limit=0.891:level=0:latency=1');
  return filters.join(',');
}
function csvEscape(value) {
  const text = String(value ?? '');
  const safe = typeof value !== 'number' && !/^-?\d+(?:\.\d+)?$/.test(text) && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function timelineCsv({ episode, segments, options, intervals, freezeTailSeconds, trackCount }) {
  const crossfade = segments.length > 1 && options.transitionFadeEnabled !== false ? Math.min(transitionFadeSeconds(options), ...segments.map((segment) => (segment.end - segment.start) / 2)) : 0;
  const headers = ['episode', 'segment', 'start_sec', 'end_sec', 'bgm_file', 'mood', 'selection_reason', 'fade_in_sec', 'fade_out_sec', 'duck_db', 'duck_segments', 'freeze_tail', 'freeze_tail_sec', 'analysis_version', 'instrumental_status', 'cue_in_sec', 'intensity', 'needs_review', 'timing_source', 'transition_evidence', 'duck_attack_sec', 'duck_release_sec', 'music_loudness_lufs', 'vocal_evidence', 'scene_priority', 'minimum_tracks', 'actual_tracks', 'minimum_met', 'detected_mood', 'mood_fallback', 'maximum_segments', 'exceeded_by', 'track_count_warning', 'mood_source', 'mood_confidence'];
  const rows = segments.map((segment, index) => [
    episode,
    index + 1,
    formatNumber(segment.start),
    formatNumber(segment.end),
    segment.track ? path.relative(options.music, segment.track) : '',
    segment.mood,
    segment.reason,
    formatNumber(index === 0 ? clamp(Number(options.fadeIn) || 0, 0, segment.end - segment.start) : crossfade),
    formatNumber(index === segments.length - 1 ? clamp(Number(options.fadeOut) || 0, 0, segment.end - segment.start) : crossfade),
    formatNumber(options.autoDuck && segment.track && options.duckDb < 0 && clipIntervals(intervals, segment.start, segment.end).length ? options.duckDb : 0),
    JSON.stringify(options.autoDuck && segment.track && options.duckDb < 0 ? clipIntervals(intervals, segment.start, segment.end).map((interval) => ({
      start: Number(formatNumber(interval.start)),
      end: Number(formatNumber(interval.end)),
    })) : []),
    options.freezeTail || '0:00',
    formatNumber(freezeTailSeconds),
    PLANNING_VERSION,
    segment.instrumentalStatus,
    formatNumber(segment.cueIn || 0),
    segment.intensity || '',
    Boolean(segment.review),
    segment.timingSource,
    JSON.stringify(segment.transition),
    options.autoDuck && segment.track && options.duckDb < 0 && clipIntervals(intervals, segment.start, segment.end).length ? 0.12 : 0,
    options.autoDuck && segment.track && options.duckDb < 0 && clipIntervals(intervals, segment.start, segment.end).length ? 0.12 : 0,
    options.hasOriginalAudio ? -28 : -18,
    JSON.stringify(segment.vocalEvidence || []),
    options.scenePriority !== false,
    trackCount.minimum,
    trackCount.actual,
    trackCount.met,
    segment.detectedMood || '',
    segment.moodFallback,
    trackCount.maximum,
    trackCount.exceededBy,
    trackCount.warning,
    segment.moodSource,
    segment.moodConfidence,
  ]);
  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\n') + '\n';
}

async function readState(statePath) {
  if (!(await pathExists(statePath))) return { version: STATE_VERSION, episodes: {}, trackUses: {}, musicCatalog: {} };
  try {
    const state = JSON.parse(await fs.readFile(statePath, 'utf8'));
    return {
      version: STATE_VERSION,
      episodes: state.episodes && typeof state.episodes === 'object' ? state.episodes : {},
      trackUses: state.trackUses && typeof state.trackUses === 'object' ? state.trackUses : {},
      musicCatalog: state.musicCatalog && typeof state.musicCatalog === 'object' ? state.musicCatalog : {},
    };
  } catch {
    throw new Error(`状态文件损坏，请备份后删除再重跑: ${statePath}`);
  }
}

async function writeState(statePath, state) {
  const tempPath = `${statePath}.part`;
  await fs.writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await safeRename(tempPath, statePath);
}

function finalAudioFormat(videoPath) {
  const extension = path.extname(videoPath).toLowerCase();
  if (extension === '.webm') return ['libopus', '128k'];
  if (extension === '.avi') return ['libmp3lame', '192k'];
  return ['aac', '192k'];
}

function buildFinalMixFilter(hasOriginalAudio) {
  return buildSafeFinalMixFilter(hasOriginalAudio);
}

async function renderFinalVideo(videoPath, bgmPath, outputPath, probe, options) {
  const extension = path.extname(videoPath).toLowerCase();
  const [audioCodec, audioBitrate] = finalAudioFormat(videoPath);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', videoPath, '-i', bgmPath,
    '-filter_complex', buildFinalMixFilter(probe.hasAudio), '-map', '0:v:0', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', audioCodec, '-b:a', audioBitrate, '-ar', '48000', '-ac', '2',
    '-t', formatNumber(probe.duration)];
  if (['.mp4', '.m4v', '.mov'].includes(extension)) args.push('-movflags', '+faststart');
  args.push(outputPath);
  await runProcess(options.ffmpeg, args, { signal: options.signal });
}

async function finalVideoIsValid(outputPath, duration, ffprobe, ffmpeg, signal) {
  if (!(await pathExists(outputPath))) return false;
  try {
    const info = await probeMedia(outputPath, ffprobe, signal);
    if (!info.hasVideo || !info.hasAudio || Math.abs(info.duration - duration) > 0.2) return false;
    await runProcess(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', outputPath, '-f', 'null', '-'], { signal });
    return true;
  } catch {
    return false;
  }
}

async function outputIsValid(outputPath, duration, ffprobe, ffmpeg, signal, allowSilence = false) {
  if (!(await pathExists(outputPath))) return false;
  try {
    const info = await probeMedia(outputPath, ffprobe, signal);
    const audio = info.streams.find((stream) => stream.codec_type === 'audio');
    if (!audio || audio.codec_name !== 'pcm_s16le' || Number(audio.sample_rate) !== 48000 || Number(audio.channels) !== 2 || Math.abs(info.duration - duration) > 0.05) return false;
    const { stderr } = await runProcess(ffmpeg, ['-hide_banner', '-nostats', '-i', outputPath, '-af', 'volumedetect', '-f', 'null', '-'], { signal });
    const peak = stderr.match(/max_volume:\s*(-?[\d.]+)\s*dB/);
    const mean = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
    // shortcut: treat mean levels at or below -70 dB as silence; if ultra-quiet BGM is supported, make this configurable.
    return Boolean(peak && mean && Number.isFinite(Number(peak[1])) && Number.isFinite(Number(mean[1])) && Number(peak[1]) <= -0.9 && (allowSilence || Number(mean[1]) > -70));
  } catch {
    return false;
  }
}

async function removeIfExists(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function renderEpisode({ videoPath, outputDir, groups, state, options, catalogSignature, libraryUnavailableReason, onProcessing, onStage }) {
  const episode = path.parse(videoPath).name;
  const outputPath = path.join(outputDir, episode + '_bgm.wav');
  const timelinePath = path.join(outputDir, episode + '_timeline.csv');
  const videoExt = path.extname(videoPath).toLowerCase() || '.mp4';
  const outputVideoStem = resolveOutputVideoStem(episode, options.outputVideoPattern);
  const finalVideoPath = path.join(outputDir, outputVideoStem + videoExt);
  const tempFinalVideoPath = path.join(outputDir, outputVideoStem + '.part' + videoExt);
  const asrTranscriptPath = path.join(outputDir, episode + '_transcript.json');
  const tempTranscriptOutputPath = asrTranscriptPath + '.part';
  const stateKey = normalizePath(videoPath);
  const sourceStat = await fs.stat(videoPath);
  const existing = state.episodes[stateKey];
  const tempTranscriptPath = path.join(outputDir, '.tmp-' + episode + '-' + process.pid + '.transcript.json');
  const tempOutputPath = outputPath + '.part.wav';
  const tempTimelinePath = timelinePath + '.part';
  const selectedOutputs = {
    outputAudio: options.outputAudio !== false,
    outputVideo: options.outputVideo !== false,
    outputTimeline: options.outputTimeline !== false,
    outputTranscript: options.outputTranscript !== false,
  };
  const needsAudio = selectedOutputs.outputAudio || selectedOutputs.outputVideo;
  const timings = {};
  let activeStage;
  let stageStarted = Date.now();
  const stage = (name) => {
    const now = Date.now();
    if (activeStage) timings[activeStage] = (timings[activeStage] || 0) + now - stageStarted;
    activeStage = name; stageStarted = now;
    onStage?.(name);
  };



  try {
    stage('probing');
    const probe = await probeMedia(videoPath, options.ffprobe, options.signal);
    if (!probe.hasVideo) throw new Error('输入没有视频流: ' + videoPath);
    const freezeTailSeconds = freezeTailDuration(options.freezeTail, probe.frameRate);
    if (freezeTailSeconds >= probe.duration) throw new Error('片尾定格时长必须小于视频总时长');
    const musicDuration = probe.duration - freezeTailSeconds;
    const transcriptRequired = Boolean(options.transcribe && probe.hasAudio);
    const ownsAsrTranscript = existing?.transcriptPath === asrTranscriptPath;
    if (!options.overwrite && selectedOutputs.outputTranscript && transcriptRequired && await pathExists(asrTranscriptPath) && !ownsAsrTranscript) {
      throw new Error('转录输出已存在，拒绝覆盖非本程序创建的文件: ' + asrTranscriptPath);
    }

    const transcriptOutputValid = !selectedOutputs.outputTranscript || !transcriptRequired || (ownsAsrTranscript && await pathExists(asrTranscriptPath));
    if (options.skipCompleted !== false && existing?.status === 'completed' &&
      (!selectedOutputs.outputAudio || (existing.outputPath === outputPath && await outputIsValid(outputPath, musicDuration, options.ffprobe, options.ffmpeg, options.signal, Boolean(existing.analysis?.segments?.length && existing.analysis.segments.every((segment) => !segment.track))))) &&
      (!selectedOutputs.outputVideo || (existing.finalVideoPath === finalVideoPath && await finalVideoIsValid(finalVideoPath, probe.duration, options.ffprobe, options.ffmpeg, options.signal))) &&
      (!selectedOutputs.outputTimeline || (existing.timelinePath === timelinePath && await pathExists(timelinePath))) && transcriptOutputValid) {
      state.episodes[stateKey] = {
        ...existing, episode, status: 'completed', videoPath, ...selectedOutputs,
        outputPath: selectedOutputs.outputAudio ? outputPath : existing.outputPath || '',
        finalVideoPath: selectedOutputs.outputVideo ? finalVideoPath : existing.finalVideoPath || '',
        timelinePath: selectedOutputs.outputTimeline ? timelinePath : existing.timelinePath || '',
        transcriptPath: selectedOutputs.outputTranscript ? existing.transcriptPath || (transcriptRequired ? asrTranscriptPath : '') : existing.transcriptPath || '',
        transcribe: Boolean(options.transcribe),
      };
      await writeState(path.join(outputDir, '.mvp-state.json'), state);
      return {
        status: 'skipped', episode,
        analysisVersion: existing.analysisVersion || 'legacy',
        needsRegeneration: existing.analysisVersion !== PLANNING_VERSION,
        outputPath: selectedOutputs.outputAudio ? outputPath : '',
        finalVideoPath: selectedOutputs.outputVideo ? finalVideoPath : '',
        timelinePath: selectedOutputs.outputTimeline ? timelinePath : '',
        transcriptPath: selectedOutputs.outputTranscript && transcriptRequired ? asrTranscriptPath : undefined,
        ...selectedOutputs, duration: probe.duration,
      };
    }

    if (selectedOutputs.outputVideo && normalizePath(finalVideoPath).toLowerCase() === normalizePath(videoPath).toLowerCase()) {
      throw new Error('输出路径与原视频路径重合，已阻止覆盖；请更换输出目录，或在设置中修改输出视频命名模板（如 {name}_配乐）');
    }
    if (!groups.size) throw new Error(libraryUnavailableReason);
    const ownsOutput = existing?.outputPath === outputPath;
    const ownsTimeline = existing?.timelinePath === timelinePath;
    const ownsFinalVideo = existing?.finalVideoPath === finalVideoPath;
    const outputExists = selectedOutputs.outputAudio && await pathExists(outputPath);
    const timelineExists = selectedOutputs.outputTimeline && await pathExists(timelinePath);
    const finalVideoExists = selectedOutputs.outputVideo && await pathExists(finalVideoPath);
    if (!options.overwrite && (outputExists && !ownsOutput || timelineExists && !ownsTimeline || finalVideoExists && !ownsFinalVideo)) {
      throw new Error('输出已存在，若要覆盖请加 --overwrite: ' + episode);
    }

    onProcessing?.();
    const transcript = await findTranscript(videoPath, options.transcripts, probe.duration);
    const transcriptStat = transcript ? await fs.stat(transcript.path) : null;
    const transcriptionModel = options.transcribe ? (options.modelPath || process.env.FASTER_WHISPER_MODEL || 'small') : null;
    const transcriptionLanguage = options.transcribe ? (options.language || process.env.FASTER_WHISPER_LANGUAGE || 'auto') : null;
    const signature = createHash('sha256').update(JSON.stringify({
      version: STATE_VERSION,
      finalVideo: true,
      sourceSize: sourceStat.size,
      sourceMtimeMs: sourceStat.mtimeMs,
      catalogSignature,
      mood: options.mood,
      scenePriority: options.scenePriority !== false,
      minTracksPerEpisode: options.minTracksPerEpisode,
      transcribe: options.transcribe,
      transcriptionModel,
      transcriptionLanguage,
      transcript: transcriptStat && [transcript.path, transcriptStat.size, transcriptStat.mtimeMs],
      duckDb: options.duckDb,
      bgmVolumeDb: Number.isFinite(Number(options.bgmVolumeDb)) ? clamp(Number(options.bgmVolumeDb), -24, 6) : 0,
      autoDuck: options.autoDuck,
      freezeTail: options.freezeTail || '0:00',
      maxTracksPerEpisode: options.maxTracksPerEpisode > 0 ? options.maxTracksPerEpisode : undefined,
      fadeIn: options.fadeIn,
      fadeOut: options.fadeOut,
      transitionFadeEnabled: options.transitionFadeEnabled !== false,
      transitionFadeDuration: transitionFadeSeconds(options),
      strictInstrumental: options.strictInstrumental !== false,
      analysisVersion: ANALYSIS_VERSION,
      analysisSettings: ANALYSIS_SETTINGS,
      modelSha256: MODEL_SHA256,
      planningVersion: PLANNING_VERSION,
    })).digest('hex');

    state.episodes[stateKey] = {
      ...existing, episode, status: 'processing', error: '', signature, sourceSize: sourceStat.size, sourceMtimeMs: sourceStat.mtimeMs,
      videoPath, ...selectedOutputs,
      outputPath: selectedOutputs.outputAudio ? outputPath : existing?.outputPath || '',
      finalVideoPath: selectedOutputs.outputVideo ? finalVideoPath : existing?.finalVideoPath || '',
      timelinePath: selectedOutputs.outputTimeline ? timelinePath : existing?.timelinePath || '',
      transcriptPath: selectedOutputs.outputTranscript ? existing?.transcriptPath || (transcriptRequired ? asrTranscriptPath : '') : existing?.transcriptPath || '',
      transcribe: Boolean(options.transcribe), updatedAt: new Date().toISOString(),
    };
    await writeState(path.join(outputDir, '.mvp-state.json'), state);



    let activeTranscript = transcript;
    if (!activeTranscript && options.transcribe && probe.hasAudio) {
      activeTranscript = await findCachedTranscript(outputDir, videoPath, sourceStat, probe.duration, options.language);
      if (!activeTranscript) {
        stage('transcribing');
        activeTranscript = await runTranscriber(videoPath, tempTranscriptPath, options);
      }
    }

    stage('detecting-scenes');
    let sceneCuts = [];
    let sceneSummary = { summarizeRange: () => ({ avgLuma: 110, avgWarmth: 0, visualTone: 'neutral' }), silences: [] };
    let sceneError = '';
    const cachedScenes = await findCachedScenes(outputDir, videoPath, sourceStat, musicDuration);
    if (cachedScenes) {
      sceneCuts = cachedScenes.cuts;
      sceneSummary = cachedScenes;
    } else {
      try {
        const detected = await detectSceneCandidates(videoPath, musicDuration, { ...options, hasAudio: probe.hasAudio }, activeTranscript?.segments || []);
        sceneCuts = detected.cuts || [];
        sceneSummary = detected;
      }
      catch (error) { if (options.signal?.aborted) throw error; if (options.scenePriority !== false) throw new Error('转场必换曲已开启，但转场检测失败：' + error.message); sceneError = error.message; }
    }

    stage('planning');
    const [dialogueLoudness, prosodyCurve] = probe.hasAudio
      ? await Promise.all([
        measureDialogueLoudness(videoPath, options.ffmpeg, options.signal),
        extractAudioProsody(videoPath, options.ffmpeg, probe.duration, options.signal),
      ])
      : [null, []];
    const dialogueLufs = dialogueLoudness?.integratedLufs ?? null;

    // Lightweight Original BGM Guard: detect if non-speech gaps have high sustained energy
    let originalMusicSuspected = false;
    if (probe.hasAudio && prosodyCurve.length >= 6 && activeTranscript?.segments?.length) {
      const nonSpeech = prosodyCurve.filter((p) => !activeTranscript.segments.some((s) => p.sec >= s.start - 0.3 && p.sec <= s.end + 0.3));
      if (nonSpeech.length >= 4) {
        const loudGaps = nonSpeech.filter((p) => p.rms >= 0.06).length;
        originalMusicSuspected = loudGaps / nonSpeech.length >= 0.45;
      }
    }

    const intervals = options.adaptiveLoudness !== false
      ? mergeDuckIntervals(activeTranscript?.segments || [], probe.duration, { padding: 0.12, holdSeconds: 0.5 })
      : mergeIntervals(activeTranscript?.segments || [], probe.duration);

    const hasFineCatalog = [...groups.keys()].some((name) => /^\d{2}[a-z]_/.test(name));
    const prosodyForRange = (start, end) => summarizeProsodyRange(prosodyCurve, activeTranscript?.segments || [], start, end);
    const catalogTrackDescs = options.catalogProfiles?.size
      ? [...groups.values()].flat().map((file) => {
        const prof = options.catalogProfiles.get(path.resolve(file).toLowerCase());
        return prof ? { id: file, text: `${prof.cat2} ${prof.applicableScenes} ${prof.realFeel}` } : null;
      }).filter(Boolean)
      : [];

    // Page B Web-AI director plan override OR Page A shared MiniLM semantic + multimodal enrichment
    const webAiEpisodePlan = options.planningMode !== 'auto-only' ? options.storyPlans?.[episode] : null;
    let musicPlan;
    if (webAiEpisodePlan?.segments?.length) {
      // Build sections directly from validated Web-AI director plan, using shared MiniLM + multi-factor scorer to pick best tracks
      const episodeTracks = new Set();
      const trackUses = new Map(Object.entries(state.trackUses));
      let trackScoreList = [];
      if (options.useSemanticModel !== false && catalogTrackDescs.length) {
        try {
          const client = getSharedSemanticClient({ modelDir: options.semanticModelDir, transcriberExecutable: options.transcriberExecutable });
          if (client.isAvailable()) {
            const sem = await client.match({
              queries: webAiEpisodePlan.segments.map((s) => `${s.mood} ${s.plotSummary || s.reason}`),
              prototypes: {},
              tracks: catalogTrackDescs,
            });
            trackScoreList = sem.trackScores || [];
          }
        } catch { /* graceful fallback without semantic track rerank */ }
      }
      const segments = [];
      for (let i = 0; i < webAiEpisodePlan.segments.length; i += 1) {
        const item = webAiEpisodePlan.segments[i];
        const start = i === 0 ? 0 : clamp(item.start, 0, musicDuration);
        const end = i === webAiEpisodePlan.segments.length - 1 ? musicDuration : clamp(item.end, start, musicDuration);
        if (end <= start + 0.1) continue;
        const targetMood = findMoodFolder(item.mood, groups);
        const mood = targetMood || findMoodFolder(DEFAULT_MOOD, groups);
        const previous = segments.at(-1);
        const vis = sceneSummary.summarizeRange(start, end);
        const pros = prosodyForRange(start, end);
        const semScores = trackScoreList[i] ? new Map(Object.entries(trackScoreList[i])) : null;
        const track = chooseTrack(groups, mood, trackUses, episodeTracks, options.trackMetadata, true, previous?.track || null, {
          allowCompatible: hasFineCatalog,
          targetIntensity: item.intensity || 2,
          speechRatio: pros.speechRatio,
          visualTone: vis.visualTone,
          plotKeywords: item.plotSummary || item.reason || '',
          semanticTrackScores: semScores,
          catalogProfiles: options.catalogProfiles,
          recentTracks: options.recentTracks,
        });
        if (track) { episodeTracks.add(track); trackUses.set(track, (trackUses.get(track) || 0) + 1); }
        const metadata = options.trackMetadata?.get(track);
        const musicMood = track ? [...groups].find(([, tracks]) => tracks.includes(track))?.[0] : null;
        const autoCue = (item.intensity || 2) >= 3 ? (metadata?.autoImpactCueIn || metadata?.autoCueIn || 0) : (metadata?.autoCueIn || 0);
        const cueIn = Number.isFinite(metadata?.cueIn) && metadata.cueIn > 0 ? metadata.cueIn : (options.smartCueIn !== false ? autoCue : 0);
        segments.push({
          start, end, mood: musicMood || '中性留白', detectedMood: item.mood, moodSource: 'web-ai',
          moodConfidence: 'high', moodFallback: !targetMood, track,
          reason: `网页AI协同：${item.plotSummary || item.reason || item.mood}`,
          review: false, cueIn, intensity: item.intensity || 2, speechRatio: pros.speechRatio,
          visualTone: vis.visualTone, cliffhangerTail: Boolean(item.cliffhangerTail || (i === webAiEpisodePlan.segments.length - 1 && (item.intensity || 2) >= 3)),
          instrumentalStatus: metadata?.status || (track ? 'unknown' : 'silence'),
          vocalEvidence: metadata?.analysis?.intervals || [],
          transition: i > 0 ? { boundary: start, sceneChange: item.boundaryType === 'scene', reason: item.reason } : null,
          timingSource: activeTranscript?.segments?.some((s) => s.words?.length) ? 'word' : 'segment',
        });
      }
      const actualTracks = new Set(segments.map((s) => s.track).filter(Boolean)).size;
      musicPlan = {
        baseMood: { mood: segments[0]?.mood || DEFAULT_MOOD, detectedMood: segments[0]?.detectedMood || '平静', reason: '网页 AI 协同方案' },
        segments,
        sceneCandidates: sceneCuts.map((c) => ({ ...c, required: false, used: segments.some((s) => s.start > 0 && Math.abs(s.start - c.time) < 0.6), reason: '网页 AI 协同规划' })),
        trackCount: { minimum: Number(options.minTracksPerEpisode ?? 1), maximum: Number(options.maxTracksPerEpisode ?? 3), actual: actualTracks, segments: segments.length, met: true, exceededBy: 0, warning: '' },
        planningVersion: PLANNING_VERSION,
      };
    } else {
      // Page A: First get structural boundaries, then enrich every section with shared MiniLM + visual + prosody classification
      const prePlan = buildMusicPlan({
        duration: musicDuration,
        transcript: activeTranscript,
        groups,
        options,
        trackUses: new Map(Object.entries(state.trackUses)),
        sceneCuts,
      });

      let semanticContext = { summarizeRange: sceneSummary.summarizeRange, prosodyForRange, sections: [] };
      if (!options.mood && activeTranscript?.segments?.length) {
        const queries = prePlan.segments.map((seg) => {
          const lines = activeTranscript.segments
            .filter((s) => Math.min(s.end, seg.end) > Math.max(s.start, seg.start))
            .map((s) => s.text)
            .join(' ');
          return lines || '';
        });
        let moodScoreList = [];
        let trackScoreList = [];
        if (options.useSemanticModel !== false) {
          try {
            const client = getSharedSemanticClient({ modelDir: options.semanticModelDir, transcriberExecutable: options.transcriberExecutable });
            if (client.isAvailable()) {
              const sem = await client.match({
                queries,
                prototypes: SUBCATEGORY_PROTOTYPES,
                tracks: catalogTrackDescs,
              });
              moodScoreList = sem.moodScores || [];
              trackScoreList = sem.trackScores || [];
            }
          } catch { /* graceful offline fallback without semantic model */ }
        }
        semanticContext.sections = prePlan.segments.map((seg, idx) => {
          const vis = sceneSummary.summarizeRange(seg.start, seg.end);
          const pros = prosodyForRange(seg.start, seg.end);
          const text = queries[idx] || '';
          const decision = text
            ? classifySceneBlock({
              text,
              semanticMoodScores: moodScoreList[idx] || null,
              visualTone: vis.visualTone,
              prosody: pros,
              preferFineSubcats: hasFineCatalog,
            })
            : null;
          return { text, decision, trackScores: trackScoreList[idx] ? new Map(Object.entries(trackScoreList[idx])) : null };
        });
      }

      musicPlan = buildMusicPlan({
        duration: musicDuration,
        transcript: activeTranscript,
        groups,
        options: { ...options, semanticContext },
        trackUses: new Map(Object.entries(state.trackUses)),
        sceneCuts,
      });
    }

    const filter = buildMultiTrackFilter(musicPlan.segments, musicDuration, options, intervals, probe.hasAudio, dialogueLufs);

    await removeIfExists(tempOutputPath);
    await removeIfExists(tempFinalVideoPath);
    await removeIfExists(tempTimelinePath);
    if (needsAudio) {
      stage('rendering-audio');
      const ffmpegArgs = ['-hide_banner', '-loglevel', 'error', '-y'];
      for (const segment of musicPlan.segments) {
        if (segment.track) ffmpegArgs.push('-stream_loop', '-1', '-i', segment.track);
        else ffmpegArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      }
      ffmpegArgs.push(
        '-filter_complex', filter,
        '-map', '[aout]',
        '-t', formatNumber(musicDuration),
        '-vn', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
        tempOutputPath,
      );
      await runProcess(options.ffmpeg, ffmpegArgs, { signal: options.signal });
      if (!(await outputIsValid(tempOutputPath, musicDuration, options.ffprobe, options.ffmpeg, options.signal, musicPlan.segments.every((segment) => !segment.track)))) throw new Error('输出 WAV 校验失败');
    }
    if (selectedOutputs.outputVideo) {
      stage('rendering-video');
      await renderFinalVideo(videoPath, tempOutputPath, tempFinalVideoPath, probe, options);
      if (!(await finalVideoIsValid(tempFinalVideoPath, probe.duration, options.ffprobe, options.ffmpeg, options.signal))) throw new Error('最终成片校验失败');
    }
    stage('saving');
    const csvContent = '\uFEFF' + timelineCsv({ episode, segments: musicPlan.segments, options: { ...options, hasOriginalAudio: probe.hasAudio }, intervals, freezeTailSeconds, trackCount: musicPlan.trackCount });
    if (selectedOutputs.outputTimeline) {
      await fs.writeFile(tempTimelinePath, csvContent, 'utf8');
    }
    if (selectedOutputs.outputAudio) await safeRename(tempOutputPath, outputPath);
    if (selectedOutputs.outputVideo) await safeRename(tempFinalVideoPath, finalVideoPath);
    if (selectedOutputs.outputTimeline) await safeRename(tempTimelinePath, timelinePath);
    const savedTranscriptObj = (options.transcribe && activeTranscript) ? {
      source: activeTranscript.source,
      ...(activeTranscript.language ? { language: activeTranscript.language, language_probability: activeTranscript.languageProbability } : {}),
      segments: activeTranscript.segments,
    } : null;
    const saveTranscript = Boolean(selectedOutputs.outputTranscript && savedTranscriptObj);
    if (saveTranscript) {
      await fs.writeFile(tempTranscriptOutputPath, JSON.stringify(savedTranscriptObj, null, 2) + '\n', 'utf8');
      await safeRename(tempTranscriptOutputPath, asrTranscriptPath);
    }
    // Keep lightweight internal cache in hidden .bgm-cache/ with video fingerprint so in-app Timeline,
    // Script, and Web AI views stay accurate without polluting the output folder or mixing different dramas.
    try {
      const hiddenCacheDir = path.join(outputDir, '.bgm-cache');
      await fs.mkdir(hiddenCacheDir, { recursive: true });
      const fp = `${path.resolve(videoPath).toLowerCase()}|${sourceStat.size}|${sourceStat.mtimeMs}`;
      await fs.writeFile(path.join(hiddenCacheDir, `${episode}_timeline.csv`), csvContent, 'utf8');
      if (savedTranscriptObj) {
        await fs.writeFile(
          path.join(hiddenCacheDir, `${episode}_transcript.json`),
          JSON.stringify({ ...savedTranscriptObj, videoFingerprint: fp }, null, 2) + '\n',
          'utf8',
        );
      }
      if (!cachedScenes?.fromCache && !sceneError) {
        const visualProfile = (sceneSummary.frames || []).map((f) => ({
          time: f.time,
          luma: Number((f.luma || 0).toFixed(1)),
          warmth: Number((f.warmth || 0).toFixed(1)),
        }));
        await fs.writeFile(
          path.join(hiddenCacheDir, `${episode}_scenes.json`),
          JSON.stringify({ sceneDetectorVersion: SCENE_DETECTOR_VERSION, videoFingerprint: fp, duration: musicDuration, cuts: sceneCuts, visualProfile }, null, 2) + '\n',
          'utf8',
        );
      }
      const indexPath = path.join(hiddenCacheDir, 'index.json');
      let indexData = { videosRoot: '', episodes: {} };
      try { indexData = JSON.parse(await fs.readFile(indexPath, 'utf8')) || indexData; } catch { /* new index */ }
      if (!indexData.episodes || typeof indexData.episodes !== 'object') indexData.episodes = {};
      indexData.videosRoot = path.dirname(path.resolve(videoPath)).toLowerCase();
      indexData.episodes[episode] = fp;
      await fs.writeFile(indexPath, JSON.stringify(indexData, null, 2) + '\n', 'utf8');
    } catch { /* internal preview cache is best-effort */ }

    for (const segment of musicPlan.segments) if (segment.track) state.trackUses[segment.track] = (state.trackUses[segment.track] || 0) + 1;
    const moods = musicPlan.segments.map((segment) => `${segment.detectedMood}${segment.moodSource === 'neutral-bed' ? '（叙事铺底）' : segment.moodSource === 'scene-context' ? '（场景建议）' : segment.moodSource === 'web-ai' ? '（网页AI）' : segment.moodSource?.startsWith('semantic') ? '（语义匹配）' : ''}${segment.moodFallback ? '（替代曲库：' + segment.mood + '）' : ''}`);
    const tracks = musicPlan.segments.map((segment) => segment.track);
    const duckIntervals = options.autoDuck && options.duckDb < 0 ? musicPlan.segments.flatMap((segment) => segment.track ? clipIntervals(intervals, segment.start, segment.end) : []) : [];
    stage('completed');
    const analysis = { version: PLANNING_VERSION, vocalVersion: UNIVERSAL_VOCAL_VERSION, strictInstrumental: options.strictInstrumental !== false,
      sceneDetectorVersion: SCENE_DETECTOR_VERSION, sceneCutCount: musicPlan.sceneCandidates.filter(isTrueSceneTransition).length,
      wordTimestamps: Boolean(activeTranscript?.segments.some((segment) => segment.words?.length)), sceneCandidates: musicPlan.sceneCandidates, sceneError,
      segments: musicPlan.segments, timings, scenePriority: options.scenePriority !== false, trackCount: musicPlan.trackCount,
      needsReview: Boolean(sceneError || !musicPlan.trackCount.met || musicPlan.segments.some((segment) => segment.review) || originalMusicSuspected),
      ducking: { enabled: Boolean(duckIntervals.length), db: duckIntervals.length ? options.duckDb : 0, attackSeconds: duckIntervals.length ? (options.adaptiveLoudness !== false ? 0.08 : 0.12) : 0, releaseSeconds: duckIntervals.length ? (options.adaptiveLoudness !== false ? 0.42 : 0.12) : 0, intervals: duckIntervals },
      bgmVolumeDb: Number.isFinite(Number(options.bgmVolumeDb)) ? clamp(Number(options.bgmVolumeDb), -24, 6) : 0,
      dialogueLufs,
      originalAudioPreserved: probe.hasAudio, originalMusicChecked: Boolean(probe.hasAudio && prosodyCurve.length >= 6), originalMusicSuspected,
    };
    state.episodes[stateKey] = {
      ...state.episodes[stateKey], status: 'completed', signature, sourceSize: sourceStat.size, sourceMtimeMs: sourceStat.mtimeMs,
      episode, videoPath, ...selectedOutputs,
      outputPath: selectedOutputs.outputAudio ? outputPath : existing?.outputPath || '',
      finalVideoPath: selectedOutputs.outputVideo ? finalVideoPath : existing?.finalVideoPath || '',
      timelinePath: selectedOutputs.outputTimeline ? timelinePath : existing?.timelinePath || '',
      transcriptPath: saveTranscript ? asrTranscriptPath : existing?.transcriptPath || '',
      duration: probe.duration, mood: moods.join(' → '), moods, track: tracks[0], tracks,
      transcriptSource: activeTranscript?.source || 'none', transcribe: Boolean(options.transcribe), duckSegments: intervals.length, segments: musicPlan.segments.length,
      analysisVersion: PLANNING_VERSION, analysis,
      updatedAt: new Date().toISOString(),
    };
    await writeState(path.join(outputDir, '.mvp-state.json'), state);
    return {
      status: 'completed', episode,
      outputPath: selectedOutputs.outputAudio ? outputPath : '',
      finalVideoPath: selectedOutputs.outputVideo ? finalVideoPath : '',
      timelinePath: selectedOutputs.outputTimeline ? timelinePath : '',
      transcriptPath: saveTranscript ? asrTranscriptPath : undefined,
      ...selectedOutputs, duration: probe.duration, mood: moods.join(' → '), moods, tracks,
      analysisVersion: PLANNING_VERSION, analysis,
    };

  } catch (error) {
    await removeIfExists(tempOutputPath);
    await removeIfExists(tempFinalVideoPath);
    await removeIfExists(tempTimelinePath);
    const interrupted = options.signal?.aborted || error.name === 'AbortError' || error.code === 'ABORT_ERR';
    state.episodes[stateKey] = {
      ...state.episodes[stateKey], episode, videoPath, status: interrupted ? 'interrupted' : 'failed', sourceSize: sourceStat.size, sourceMtimeMs: sourceStat.mtimeMs,
      error: interrupted ? '用户中断' : error.message, updatedAt: new Date().toISOString(),
    };
    await writeState(path.join(outputDir, '.mvp-state.json'), state);
    throw error;
  } finally {
    await removeIfExists(tempOutputPath);
    await removeIfExists(tempTranscriptPath);
    await removeIfExists(tempTranscriptOutputPath);
  }
}
async function runBatch(options, logger = console) {
  if (!['all', 'unfinished', 'failed', 'episode'].includes(options.runMode || 'all')) throw new Error('不支持的批次恢复方式');
  const videosPath = normalizePath(options.videos);
  const musicPath = normalizePath(options.music);
  const outputPath = normalizePath(options.output);
  options.videos = videosPath;
  options.music = musicPath;
  options.output = outputPath;
  await ensureDirectory(outputPath);
  if (options.signal?.aborted) throw Object.assign(new Error('用户中断'), { name: 'AbortError', code: 'ABORT_ERR' });
  const allVideos = await scanVideos(videosPath);
  const statePath = path.join(outputPath, '.mvp-state.json');
  const state = await readState(statePath);
  let videos = allVideos;
  if (options.runMode === 'failed') videos = videos.filter((video) => state.episodes[normalizePath(video)]?.status === 'failed');
  if (options.runMode === 'episode') videos = videos.filter((video) => normalizePath(video) === normalizePath(options.episodeVideoPath || ''));
  if (!videos.length) throw new Error('没有符合条件的视频；请刷新队列并检查失败项或当前选集');
  if (options.runMode === 'unfinished') options.skipCompleted = true;
  if (['failed', 'episode'].includes(options.runMode)) options.skipCompleted = false;
  logger.progress?.({ stage: 'scanning', total: videos.length, videosPath, musicPath, outputPath });
  const scannedGroups = await scanMusic(musicPath);
  const { profiles: catalogProfiles } = await loadCatalogMetadata(musicPath);
  options.catalogProfiles = catalogProfiles;
  options.storyPlans = options.storyPlans || await loadStoryPlans(outputPath);
  const sources = new Set([...allVideos, ...[...scannedGroups.values()].flat()].map((file) => normalizePath(file).toLowerCase()));
  for (const video of videos) {
    const episode = path.parse(video).name;
    const outputVideoName = `${resolveOutputVideoStem(episode, options.outputVideoPattern)}${path.extname(video).toLowerCase() || '.mp4'}`;
    const targets = [options.outputAudio !== false && `${episode}_bgm.wav`, options.outputVideo !== false && outputVideoName].filter(Boolean);
    for (const target of targets) if (sources.has(path.join(outputPath, target).toLowerCase())) throw new Error('输出路径与输入素材重合，已阻止覆盖；请选择独立输出目录或修改输出视频命名模板（如 {name}_配乐）：' + target);
  }
  logger.progress?.({ stage: 'checking-library', total: videos.length });
  const cachedLibrary = await readLibrary(musicPath, options);
  state.musicCatalog = { ...cachedLibrary.health, ...state.musicCatalog };
  const inspected = await inspectMusicCatalog(scannedGroups, options.ffprobe, options.ffmpeg, options.signal, state);
  if (options.strictInstrumental !== false) logger.progress?.({ stage: 'analyzing-vocals', total: videos.length });
  const libraryStarted = Date.now();
  const library = await filterLibrary(inspected.groups, options, { analyze: options.strictInstrumental !== false, signal: options.signal,
    progress: options.strictInstrumental !== false ? (event) => logger.progress?.({ stage: 'analyzing-vocals', library: event, total: videos.length }) : undefined,
  });
  const libraryElapsedMs = Date.now() - libraryStarted;
  const savedLibrary = await readLibrary(musicPath, options);
  savedLibrary.health = state.musicCatalog;
  await writeLibrary(musicPath, savedLibrary, options);
  const groups = library.groups;
  options.trackMetadata = new Map(library.files.map((entry) => [entry.file, { ...entry, duration: inspected.files.find((file) => file.file === entry.file)?.duration }]));
  const libraryUnavailableReason = options.strictInstrumental !== false
    ? '曲库没有符合纯音乐筛选条件的曲目：' + JSON.stringify(library.counts) + '。请运行曲库分析或人工确认纯音乐；疑似人声、未扫描和失败曲目不会自动补入。' + (library.files.find((entry) => entry.analysis?.reason)?.analysis.reason || '')
    : '曲库没有可参与选曲的曲目。人声筛选已关闭，请检查曲目的人工禁用状态及音乐库健康。';
  await writeState(statePath, state);
  logger.progress?.({ stage: 'scanned', total: videos.length, videosPath, musicPath, outputPath });
  const seenNames = new Set();
  for (const video of allVideos) {
    const key = path.parse(video).name.toLowerCase();
    if (seenNames.has(key)) throw new Error('视频文件名重复，无法安全生成同名输出: ' + path.basename(video));
    seenNames.add(key);
  }
  const catalogRows = await Promise.all([...groups.values()].flat().map(async (file) => {
    const stat = await fs.stat(file);
    const metadata = options.trackMetadata.get(file);
    return [normalizePath(file), stat.size, stat.mtimeMs, metadata.status, metadata.cueIn || 0, metadata.intensity || null];
  }));
  const catalogSignature = createHash('sha256').update(JSON.stringify(catalogRows)).digest('hex');
  const results = [];
  logger.log('背景音乐检查完成：可用 ' + (inspected.checked - inspected.skipped) + ' 首，跳过无法解码或近似静音的 ' + inspected.skipped + ' 首');
  logger.log('视频 ' + videos.length + ' 集，BGM ' + [...groups.entries()].map(([mood, tracks]) => mood + ':' + tracks.length).join(' / '));

  const recentWindow = [];
  try {
  for (let index = 0; index < videos.length; index += 1) {
    if (options.signal?.aborted) break;
    const videoPath = videos[index];
    const progress = { index: index + 1, total: videos.length, episode: path.parse(videoPath).name, videoPath };
    options.recentTracks = new Set(recentWindow.flat());
    const checkingCompleted = options.skipCompleted !== false && state.episodes[normalizePath(videoPath)]?.status === 'completed';
    if (checkingCompleted) {
      logger.progress?.({ ...progress, status: 'checking' });
      logger.log('[' + (index + 1) + '/' + videos.length + '] 核验已完成产物：' + path.basename(videoPath));
    } else {
      logger.progress?.({ ...progress, status: 'processing' });
      logger.log('[' + (index + 1) + '/' + videos.length + '] ' + path.basename(videoPath));
    }
    try {
      const result = await renderEpisode({
        videoPath, outputDir: outputPath, groups, state, options, catalogSignature, libraryUnavailableReason,
        onStage(stage) { logger.progress?.({ ...progress, stage }); },
        onProcessing() {
          if (!checkingCompleted) return;
          logger.progress?.({ ...progress, status: 'processing' });
          logger.log('[' + (index + 1) + '/' + videos.length + '] ' + path.basename(videoPath));
        },
      });
      results.push(result);
      if (result.tracks?.length) {
        recentWindow.push(result.tracks.filter(Boolean));
        if (recentWindow.length > 3) recentWindow.shift();
      }
      logger.progress?.({ ...progress, ...result });
      logger.log('  ' + result.status + ': ' + result.outputPath);
      if (result.analysis?.trackCount?.warning) logger.log('  待检查: ' + result.analysis.trackCount.warning);
    } catch (error) {
      const interrupted = options.signal?.aborted || error.name === 'AbortError' || error.code === 'ABORT_ERR';
      const result = { status: interrupted ? 'interrupted' : 'failed', episode: path.parse(videoPath).name, error: interrupted ? '用户中断' : error.message };
      results.push(result);
      logger.progress?.({ ...progress, ...result });
      logger.error('  ' + (interrupted ? 'interrupted' : 'failed') + ': ' + result.error);
      if (interrupted) break;
    }
  }
  } finally {
    closeSharedSemanticClient();
  }
  const summary = {
    generatedAt: new Date().toISOString(),
    analysisVersion: PLANNING_VERSION,
    library: { ...library.counts, elapsedMs: libraryElapsedMs, strictInstrumental: options.strictInstrumental !== false, vocalVersion: getVocalModelStatus(options).version || ANALYSIS_VERSION },
    videos: videos.length,
    completed: results.filter((item) => item.status === 'completed').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
    failed: results.filter((item) => item.status === 'failed').length,
    interrupted: results.filter((item) => item.status === 'interrupted').length,
    stopped: Boolean(options.signal?.aborted),
    pending: videos.length - results.length,
    results,
  };
  await fs.writeFile(path.join(outputPath, 'run-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  await writeBatchReport(outputPath, summary, videos, state);
  logger.progress?.({ stage: 'finished', summary });
  return summary;
}

async function writeBatchReport(output, summary, videos, state) {
  const cell = (value) => String(value ?? '—').replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '\\|').replace(/`/g, "'");
  const labels = { completed: '完成', skipped: '跳过', failed: '失败', interrupted: '中断', pending: '未处理' };
  const byEpisode = new Map(summary.results.map((item) => [item.episode, item]));
  const rows = await Promise.all(videos.map(async (video) => {
    const episode = path.parse(video).name;
    const saved = state.episodes[normalizePath(video)] || {};
    const result = byEpisode.get(episode);
    const status = result?.status || 'pending';
    const candidates = ['outputPath', 'finalVideoPath', 'timelinePath', 'transcriptPath'].filter((key) => ({ outputPath: saved.outputAudio, finalVideoPath: saved.outputVideo, timelinePath: saved.outputTimeline, transcriptPath: saved.outputTranscript })[key] !== false).map((key) => saved[key]).filter(Boolean);
    const artifacts = (await Promise.all(candidates.map(async (file) => await pathExists(file) ? file : ''))).filter(Boolean);
    return `| ${cell(episode)} | ${labels[status]} | ${cell((saved.tracks || []).filter(Boolean).map((track) => path.basename(track)).join(' / ') || '留白')} | ${cell(saved.mood)} | ${cell(result?.error || (result?.needsRegeneration ? '旧策略产物：已保留，需要重新生成以应用新策略' : saved.analysis?.trackCount?.warning || ''))} | ${cell(artifacts.join(' / '))} |`;
  }));
  const errors = summary.results.filter((item) => ['failed', 'interrupted'].includes(item.status));
  const report = [`# 批次报告`, '', `生成时间：${summary.generatedAt}`, '', `共 ${summary.videos} 集；完成 ${summary.completed}，跳过 ${summary.skipped}，失败 ${summary.failed}，中断 ${summary.interrupted}，未处理 ${summary.pending}。`, '', `分析版本：${summary.analysisVersion}；曲库筛选：${JSON.stringify(summary.library)}。疑似人声数量不是人工确认的人声曲目数。`, '', '| 集数 | 状态 | 使用音乐 | 情绪变化 | 失败原因 / 待检查 | 输出文件 |', '| --- | --- | --- | --- | --- | --- |', ...rows, '', '失败后可使用“仅重试失败项”或“继续未完成”。原始视频和音乐未修改；交付前请试听对白、切点和压低效果。原片音轨被保留，其中是否已有音乐尚未全段听辨，可能与新 BGM 叠加。词级时间和镜头候选不代表剧情语义或逐帧精度。', ''].join('\n');
  await fs.writeFile(path.join(output, 'run-report.md'), report, 'utf8');
  await fs.writeFile(path.join(output, 'run-errors.log'), errors.map((item) => `[${item.episode}] ${item.error}`).join('\n') || '本次批次没有失败或中断。\n', 'utf8');
}
module.exports = {
  PLANNING_VERSION,
  AUDIO_EXTENSIONS,
  DEFAULT_TRANSITION_FADE_SECONDS,
  VIDEO_EXTENSIONS,
  buildAudioFilter,
  buildMusicPlan,
  buildMultiTrackFilter,
  csvEscape,
  findMoodFolder,
  freezeTailDuration,
  inferMood,
  inspectMusicCatalog,
  mergeIntervals,
  normalizeOutputVideoPattern,
  normalizeTranscript,
  parseSceneCandidates,
  parseArgs,
  resolveOutputVideoStem,
  runBatch,
  findCachedTranscript,
  findCachedScenes,
  runTranscriber,
  scanMusic,
  scanVideos,
  usage,
  writeBatchReport,
};




