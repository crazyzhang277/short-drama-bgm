'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { findCachedTranscript, findCachedScenes } = require('../src/mvp');
const { SCENE_DETECTOR_VERSION } = require('../src/scene-detector');
const { checkMusicLibrary, clearCache, diagnostics, episodeDetail, exportWebAiPrompt, getCacheInfo, getInfo, inspectBatch, resolveImport, startBatch, stopBatch } = require('../desktop/backend/batch-service');

test('desktop batch service reads queue and links timeline/transcript artifacts', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-desktop-service-'));
  const videos = path.join(root, 'videos');
  const output = path.join(root, 'output');
  await Promise.all([fs.mkdir(videos), fs.mkdir(output)]);
  await fs.writeFile(path.join(videos, '第1集.mp4'), 'placeholder');
  await fs.writeFile(path.join(output, '第1集_timeline.csv'), '\uFEFFepisode,segment,start_sec,end_sec,bgm_file,mood,selection_reason,fade_in_sec,fade_out_sec,duck_db,duck_segments,freeze_tail,freeze_tail_sec\n第1集,1,0,12.5,"默认\\平稳,夜.mp3",默认,"片段对白关键词: 谢谢",2,2,-10,"[{""start"":1,""end"":2}]",2:15,2.6\n', 'utf8');
  await fs.writeFile(path.join(output, '第1集_transcript.json'), JSON.stringify({ segments: [{ start: 1, end: 2, text: '谢谢你' }] }), 'utf8');
  await fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({ episodes: {
    [path.resolve(path.join(videos, '第1集.mp4'))]: {
      status: 'completed', duration: 12.5, outputPath: path.join(output, '第1集_bgm.wav'), timelinePath: path.join(output, '第1集_timeline.csv'), transcriptPath: path.join(output, '第1集_transcript.json'), mood: '默认',
    },
  } }), 'utf8');

  const batch = await inspectBatch({ videos, output, music: '', createAudioClassifier() {} });
  assert.doesNotThrow(() => structuredClone(batch));
  assert.equal(batch.rows.length, 1);
  assert.equal(batch.rows[0].status, 'completed');
  const detail = await episodeDetail({ output, episode: '第1集' });
  assert.equal(detail.timeline.length, 1);
  assert.equal(detail.timeline[0].duckSegments[0].start, 1);
  assert.equal(detail.freezeTail, '2:15');
  assert.equal(detail.freezeTailSeconds, 2.6);
  assert.equal(detail.transcript[0].text, '谢谢你');
});


test('desktop preflight distinguishes unset, available, creatable, and invalid paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-desktop-preflight-'));
  const videos = path.join(root, 'single.mp4');
  const music = path.join(root, 'music');
  const output = path.join(root, 'new-output');
  const wrongType = path.join(root, 'not-a-directory.txt');
  await Promise.all([fs.mkdir(music), fs.writeFile(videos, 'placeholder'), fs.writeFile(wrongType, 'placeholder')]);

  const available = await inspectBatch({ videos, music, output });
  assert.deepEqual(available.paths.videos, { status: 'available', label: '\u53ef\u7528' });
  assert.deepEqual(available.paths.music, { status: 'available', label: '\u53ef\u7528' });
  assert.deepEqual(available.paths.output, { status: 'available', label: '\u53ef\u521b\u5efa' });
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });

  const invalid = await inspectBatch({ videos: wrongType, music: wrongType, output: wrongType, modelPath: wrongType });
  assert.equal(invalid.paths.videos.status, 'unavailable');
  assert.equal(invalid.paths.music.status, 'unavailable');
  assert.equal(invalid.paths.output.status, 'unavailable');
  assert.equal(invalid.model.exists, false);

  const unset = await inspectBatch({ videos: '', music: '', output: '' });
  assert.equal(unset.paths.videos.status, 'unset');
  assert.equal(unset.paths.music.status, 'unset');
  assert.equal(unset.paths.output.status, 'unset');
});

test('disabled preflight reads the queue without path checks, model statistics, music scans or version probes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-preflight-off-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const video = path.join(root, 'episode.mp4');
  const music = path.join(root, 'music');
  const model = path.join(root, 'model');
  await Promise.all([fs.writeFile(video, 'fixture'), fs.mkdir(music), fs.mkdir(model)]);
  await fs.writeFile(path.join(model, 'model.bin'), 'fixture');
  await fs.writeFile(path.join(music, 'track.wav'), 'fixture');
  await fs.writeFile(path.join(root, '.mvp-state.json'), JSON.stringify({ episodes: { [video]: { status: 'processing' } } }));
  const stats = [];
  const stat = fs.stat;
  t.mock.method(fs, 'stat', async (target, ...args) => { stats.push(target); return stat(target, ...args); });
  const probes = [];
  const childProcess = require('node:child_process');
  const { promisify } = require('node:util');
  const originalExecFile = childProcess.execFile;
  const servicePath = require.resolve('../desktop/backend/batch-service');
  const originalModule = require.cache[servicePath];
  childProcess.execFile = Object.assign(() => {}, { [promisify.custom]: async (...args) => { probes.push(args); return { stdout: 'ffmpeg version fixture' }; } });
  let service;
  try { delete require.cache[servicePath]; service = require(servicePath); }
  finally { childProcess.execFile = originalExecFile; require.cache[servicePath] = originalModule; }
  const config = { videos: video, music, output: root, modelPath: model, ffmpeg: 'test-ffmpeg', ffprobe: 'test-ffprobe', transcribe: true };
  const off = await service.inspectBatch({ ...config, preflightEnabled: false });
  assert.equal(off.inputVideoCount, 1);
  assert.equal(off.rows[0].status, 'interrupted');
  assert.deepEqual(stats, [video]);
  assert.deepEqual(probes, []);
  assert.deepEqual(off.paths, {});
  assert.equal(off.model, null);
  assert.equal(off.tools, null);
  assert.deepEqual(off.musicGroups, []);
  assert.equal(off.config.preflightEnabled, false);
  const on = await service.inspectBatch({ ...config, preflightEnabled: true });
  assert.equal(on.paths.music.status, 'available');
  assert.equal(on.model.sizeBytes, 7);
  assert.equal(on.musicGroups[0].count, 1);
  assert.equal(probes.filter(([, args]) => args[0] === '-version').length, 2);
  assert.equal(probes.filter(([, args]) => args.includes('format=duration')).length, 1);
  assert.ok(stats.includes(music) && stats.includes(model) && stats.includes(root));
});

test('desktop batch service can stop a queued run before rendering', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-desktop-stop-'));
  const videos = path.join(root, 'videos');
  const music = path.join(root, 'music');
  const output = path.join(root, 'output');
  await Promise.all([fs.mkdir(videos), fs.mkdir(music), fs.mkdir(output)]);

  const events = [];
  await startBatch({ videos, music, output, transcribe: false, overwrite: false }, (event) => events.push(event));
  assert.deepEqual(stopBatch(), { stopped: true });
  for (let attempt = 0; attempt < 50 && !events.some((event) => event.type === 'stopped' || event.type === 'error'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(events.at(-1).type, 'stopped');
  assert.deepEqual(stopBatch(), { stopped: false });
});


test('desktop defaults use packaged model and media-tool paths', () => {
  const developmentInfo = getInfo();
  assert.equal(developmentInfo.defaults.videos, '');
  assert.equal(developmentInfo.defaults.music, '');
  assert.equal(developmentInfo.defaults.modelPath, process.env.FASTER_WHISPER_MODEL || 'small');
  assert.match(developmentInfo.defaults.output, /Documents[\\/]自动配 BGM Studio[\\/]output$/);
  const info = getInfo({ modelPath: 'C:\\app\\resources\\model\\small', ffmpeg: 'C:\\app\\resources\\ffmpeg\\ffmpeg.exe', ffprobe: 'C:\\app\\resources\\ffmpeg\\ffprobe.exe', transcriberExecutable: 'C:\\app\\resources\\transcriber\\bgm-transcriber.exe' });
  assert.equal(info.bundledRuntime, true);
  assert.equal(info.defaults.modelPath, 'C:\\app\\resources\\model\\small');
  assert.equal(info.defaults.ffmpeg, 'C:\\app\\resources\\ffmpeg\\ffmpeg.exe');
  assert.equal(info.defaults.ffprobe, 'C:\\app\\resources\\ffmpeg\\ffprobe.exe');
  assert.equal(info.defaults.videos, '');
  assert.equal(info.defaults.music, '');
  assert.match(info.defaults.output, /Documents[\\/]自动配 BGM Studio[\\/]output$/);
  assert.equal(info.defaults.maxTracksPerEpisode, 3);
  assert.equal(info.defaults.minTracksPerEpisode, 1);
  assert.equal(info.defaults.scenePriority, true);
  assert.equal(info.defaults.outputAudio, true);
  assert.equal(info.defaults.outputVideo, true);
  assert.equal(info.defaults.outputTimeline, true);
  assert.equal(info.defaults.outputTranscript, true);
  assert.equal(info.defaults.transitionFadeEnabled, true);
  assert.equal(info.defaults.transitionFadeDuration, 1);
  assert.equal(info.defaults.skipCompleted, true);
  assert.equal(info.defaults.strictInstrumental, true);
  assert.equal(info.defaults.preflightEnabled, true);
  assert.equal('transcriberExecutable' in info.defaults, false);
});

test('preflight counts current inputs and identifies interrupted state after restart', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-preflight-counts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const video = path.join(root, 'episode.mp4');
  const music = path.join(root, 'music');
  await fs.mkdir(music);
  await fs.writeFile(video, 'placeholder');
  await fs.writeFile(path.join(root, '.mvp-state.json'), JSON.stringify({ episodes: { [video]: { episode: 'episode', status: 'processing', videoPath: video } } }));
  const info = await inspectBatch({ videos: video, music, output: root, transcribe: false });
  assert.equal(info.inputVideoCount, 1);
  assert.equal(info.rows[0].status, 'interrupted');
  assert.match(info.rows[0].error, /继续未完成/);
  assert.equal(typeof info.tools.ffmpeg.available, 'boolean');
  const health = await checkMusicLibrary({ music });
  assert.equal(health.total, 0);
  assert.equal(health.usable, 0);
});

test('drag import identifies media and honours explicit path roles', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-import-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const video = path.join(root, 'episode.mp4');
  const track = path.join(root, 'track.wav');
  await Promise.all([fs.writeFile(video, ''), fs.writeFile(track, '')]);
  assert.deepEqual(await resolveImport({ path: video }), { key: 'videos', path: video });
  assert.deepEqual(await resolveImport({ path: track }), { key: 'music', path: root });
  assert.deepEqual(await resolveImport({ path: root, key: 'output' }), { key: 'output', path: root });
  await assert.rejects(resolveImport({ path: video, key: 'modelPath' }), /请拖入对应目录/);
  await assert.rejects(resolveImport({ path: root, key: '__proto__' }), /用途无效/);
});

test('diagnostics omit private paths, names, arbitrary config, and raw errors', async () => {
  const secret = 'PRIVATE_PERSON_video_and_music';
  const text = await diagnostics({ videos: `C:\\Users\\${secret}\\private.mp4`, music: `/home/${secret}/music`, modelPath: `/home/${secret}/model`, unexpected: secret, freezeTail: secret, language: secret });
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes('private.mp4'), false);
  const info = JSON.parse(text);
  assert.equal(info.路径配置.videos, true);
  assert.equal(info.转录模型.ready, false);
});

test('concurrent starts share a lock and reload info retains run configuration', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-run-lock-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const events = [];
  const config = { videos: root, music: root, output: root, transcribe: false, scenePriority: false };
  const first = startBatch(config, (event) => events.push(event));
  await assert.rejects(startBatch(config), /已有批次/);
  await first;
  assert.equal(getInfo().running, true);
  assert.equal(getInfo().run.config.output, root);
  assert.equal(getInfo().run.config.scenePriority, false);
  assert.equal(getInfo().logs.length, 1);
  stopBatch();
  for (let n = 0; n < 100 && getInfo().running; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(getInfo().running, false);
  assert.equal(getInfo().run.status, 'stopped');
  assert.equal(events.at(-1).type, 'stopped');
});

test('desktop batch settings reject invalid BGM caps and empty output selection', async () => {
  const base = { videos: 'videos', music: 'music', output: 'output', transcribe: false };
  for (const value of ['false', 0, null]) {
    await assert.rejects(startBatch({ ...base, preflightEnabled: value }), /开始前检测必须使用开关值/);
    await assert.rejects(inspectBatch({ ...base, preflightEnabled: value }), /开始前检测必须使用开关值/);
    await assert.rejects(startBatch({ ...base, preflightEnabled: false, strictInstrumental: value }), /筛选.*开关值/);
  }
  await assert.rejects(checkMusicLibrary({ strictInstrumental: false, analyzeVocals: true }), /人声筛选已关闭/);
  await assert.rejects(startBatch({ ...base, videos: '', preflightEnabled: false }), /请先选择视频目录/);
  await assert.rejects(startBatch({ ...base, minTracksPerEpisode: 0 }, () => {}), /每集 BGM 下限必须是正整数/);
  await assert.rejects(startBatch({ ...base, scenePriority: false, minTracksPerEpisode: 3, maxTracksPerEpisode: 2 }, () => {}), /每集 BGM 下限不能高于上限/);
  await assert.rejects(startBatch({ ...base, scenePriority: true, minTracksPerEpisode: 3, maxTracksPerEpisode: 2 }, () => {}), /每集 BGM 下限不能高于上限/);
  await assert.rejects(startBatch({ ...base, maxTracksPerEpisode: 2.5 }, () => {}), /每集 BGM 上限必须是非负整数/);
  await assert.rejects(startBatch({ ...base, transitionFadeEnabled: 'false' }, () => {}), /曲目衔接淡入淡出必须使用开关值/);
  await assert.rejects(startBatch({ ...base, scenePriority: 'false' }, () => {}), /转场必换曲必须使用开关值/);
  await assert.rejects(startBatch({ ...base, skipCompleted: 'false' }, () => {}), /跳过已完成必须使用开关值/);
  await assert.rejects(startBatch({ ...base, transitionFadeDuration: -0.1 }, () => {}), /曲目衔接时长必须是非负数字/);
  await assert.rejects(startBatch({ ...base, transitionFadeDuration: 'invalid' }, () => {}), /曲目衔接时长必须是非负数字/);
  await assert.rejects(startBatch({ ...base, transitionFadeDuration: null }, () => {}), /曲目衔接时长必须是非负数字/);
  await assert.rejects(startBatch({ ...base, maxTracksPerEpisode: 2, outputAudio: false, outputVideo: false, outputTimeline: false, outputTranscript: false }, () => {}), /请至少选择一种输出内容/);
  await assert.rejects(startBatch({ ...base, outputAudio: false, outputVideo: false, outputTimeline: false, outputTranscript: true }, () => {}), /开启本地转录/);
});

test('episodeDetail and inspectBatch confine artifact paths inside output and reject episode traversal', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-path-confinement-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'output');
  const outside = path.join(root, 'outside');
  await Promise.all([fs.mkdir(output), fs.mkdir(outside)]);
  const outsideCsv = path.join(outside, 'secret_timeline.csv');
  const outsideJson = path.join(outside, 'secret_transcript.json');
  const outsideExe = path.join(outside, 'evil.bat');
  await Promise.all([
    fs.writeFile(outsideCsv, 'episode,segment\noutside,1\n', 'utf8'),
    fs.writeFile(outsideJson, JSON.stringify({ segments: [{ start: 0, end: 1, text: 'secret' }] }), 'utf8'),
    fs.writeFile(outsideExe, '@echo off\n', 'utf8'),
    fs.writeFile(path.join(output, 'ep1_timeline.csv'), 'episode,segment,start_sec,end_sec\nep1,1,0,5\n', 'utf8'),
    fs.writeFile(path.join(output, 'run-summary.json'), JSON.stringify({ results: [{ episode: '../outside/secret' }, { episode: 'ep1' }] }), 'utf8'),
    fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({
      episodes: {
        [path.join(root, 'videos', 'ep1.mp4')]: {
          episode: 'ep1',
          status: 'completed',
          outputPath: outsideExe,
          timelinePath: outsideCsv,
          transcriptPath: outsideJson,
          finalVideoPath: outsideExe,
        },
      },
    }), 'utf8'),
  ]);

  const batch = await inspectBatch({ videos: '', music: '', output, preflightEnabled: false });
  assert.deepEqual(batch.rows.map((r) => r.episode), ['ep1']);
  assert.equal(batch.rows[0].timelinePath, path.join(output, 'ep1_timeline.csv'));
  assert.equal(batch.rows[0].finalVideoPath, path.join(output, 'ep1.mp4'));

  const detail = await episodeDetail({ output, episode: 'ep1' });
  assert.equal(detail.timelinePath, path.join(output, 'ep1_timeline.csv'));
  assert.equal(detail.transcriptPath, '');
  assert.equal(detail.finalVideoExists, false);
  assert.deepEqual(detail.transcript, []);

  await assert.rejects(episodeDetail({ output, episode: '../outside/secret' }), /集数无效/);
  await assert.rejects(episodeDetail({ output, episode: '..\\outside\\secret' }), /集数无效/);
});

test('hidden cache fingerprints prevent cross-drama mixups, auto-clean on new folder, and clearCache preserves user outputs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-cache-fp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dramaA = path.join(root, 'dramaA');
  const dramaB = path.join(root, 'dramaB');
  const output = path.join(root, 'output');
  const cacheDir = path.join(output, '.bgm-cache');
  await Promise.all([
    fs.mkdir(dramaA, { recursive: true }),
    fs.mkdir(dramaB, { recursive: true }),
    fs.mkdir(cacheDir, { recursive: true }),
  ]);
  const videoA = path.join(dramaA, '16.mp4');
  const videoB = path.join(dramaB, '16.mp4');
  await Promise.all([
    fs.writeFile(videoA, 'drama-a-video'),
    fs.writeFile(videoB, 'drama-b-video-different'),
    fs.writeFile(path.join(output, '16_final.mp4'), 'keep-user-rendered-video'),
  ]);
  const statA = await fs.stat(videoA);
  const fpA = `${path.resolve(videoA).toLowerCase()}|${statA.size}|${statA.mtimeMs}`;
  await Promise.all([
    fs.writeFile(path.join(cacheDir, '16_transcript.json'), JSON.stringify({
      videoFingerprint: fpA,
      segments: [{ start: 1, end: 4, text: '剧A第16集专属台词' }],
    }), 'utf8'),
    fs.writeFile(path.join(cacheDir, 'index.json'), JSON.stringify({
      videosRoot: path.resolve(dramaA).toLowerCase(),
      episodes: { '16': fpA },
    }), 'utf8'),
  ]);

  // Same drama A hits cache cleanly
  const promptA = await exportWebAiPrompt({ videos: dramaA, output });
  assert.match(promptA.prompt, /剧A第16集专属台词/);
  assert.equal((await getCacheInfo({ output })).files, 2);

  // Switching to drama B (same filename 16.mp4) automatically clears stale .bgm-cache and never leaks drama A lines
  const promptB = await exportWebAiPrompt({ videos: dramaB, output });
  assert.doesNotMatch(promptB.prompt, /剧A第16集专属台词/);
  assert.equal((await getCacheInfo({ output })).files, 0);
  // User's rendered video is untouched
  assert.equal(await fs.readFile(path.join(output, '16_final.mp4'), 'utf8'), 'keep-user-rendered-video');

  // Manual clearCache wipes .bgm-cache only and preserves rendered video
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(path.join(cacheDir, 'temp.json'), '{}', 'utf8');
  assert.equal((await getCacheInfo({ output })).files, 1);
  await clearCache({ output });
  assert.equal((await getCacheInfo({ output })).files, 0);
  assert.equal(await fs.readFile(path.join(output, '16_final.mp4'), 'utf8'), 'keep-user-rendered-video');
});

test('inspectBatch normalizes object trackCount/null tracks and episodeDetail maps track/reason for C# DTO compatibility', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-dto-compat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const videos = path.join(root, 'videos');
  const output = path.join(root, 'output');
  await Promise.all([fs.mkdir(videos), fs.mkdir(output)]);
  const videoPath = path.join(videos, 'ep01.mov');
  await fs.writeFile(videoPath, 'placeholder');
  await fs.writeFile(
    path.join(output, 'ep01_timeline.csv'),
    '\uFEFFepisode,segment,start_sec,end_sec,bgm_file,mood,selection_reason,duck_segments,freeze_tail,freeze_tail_sec\nep01,1,0,15,"01_紧张\\pulse.wav",01_紧张,"转场切换","[{""start"":2.5,""end"":6.0}]",0:00,0\n',
    'utf8',
  );
  await fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({
    episodes: {
      [path.resolve(videoPath)]: {
        episode: 'ep01',
        videoPath,
        status: 'completed',
        duration: 15,
        mood: '01_紧张',
        moods: ['01_紧张', null, ''],
        tracks: [null, 'C:\\music\\pulse.wav'],
        timelinePath: path.join(output, 'ep01_timeline.csv'),
        analysis: {
          trackCount: { minimum: 1, maximum: 3, actual: 2, segments: 2, met: true, exceededBy: 0, warning: '' },
          sceneCandidates: [{ time: 7.5, score: 42.1, reason: '场景切变' }],
        },
      },
    },
  }), 'utf8');

  const batch = await inspectBatch({ videos, output, music: '', preflightEnabled: false });
  assert.equal(batch.rows.length, 1);
  assert.equal(batch.rows[0].trackCount, 2);
  assert.deepEqual(batch.rows[0].tracks, ['C:\\music\\pulse.wav']);
  assert.deepEqual(batch.rows[0].moods, ['01_紧张']);

  const detail = await episodeDetail({ output, episode: 'ep01' });
  assert.equal(detail.timeline.length, 1);
  assert.equal(detail.timeline[0].track, '01_紧张\\pulse.wav');
  assert.equal(detail.timeline[0].reason, '转场切换');
  assert.equal(detail.timeline[0].duckSegments[0].start, 2.5);
  assert.equal(detail.finalVideoPath, path.join(output, 'ep01.mov'));
});

test('custom outputVideoPattern and manual bgmVolumeDb validate safely and keep legacy state fallback', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-pattern-vol-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const videos = path.join(root, 'videos');
  const music = path.join(root, 'music');
  const output = path.join(root, 'output');
  await Promise.all([fs.mkdir(videos), fs.mkdir(music), fs.mkdir(output)]);
  await fs.writeFile(path.join(videos, '21.mp4'), 'placeholder');
  await fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({
    episodes: {
      [path.resolve(path.join(videos, '21.mp4'))]: {
        episode: '21',
        videoPath: path.join(videos, '21.mp4'),
        status: 'completed',
        duration: 60,
        finalVideoPath: path.join(output, '21_final.mp4'),
      },
    },
  }), 'utf8');

  // Legacy saved finalVideoPath inside output is still preserved
  const legacyBatch = await inspectBatch({ videos, output, music, preflightEnabled: false });
  assert.equal(legacyBatch.rows[0].finalVideoPath, path.join(output, '21_final.mp4'));

  // Custom fallback applies when no legacy path is stored
  await fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({ episodes: {} }), 'utf8');
  const customBatch = await inspectBatch({ videos, output, music, preflightEnabled: false, outputVideoPattern: '{name}_成片' });
  assert.equal(customBatch.rows[0].finalVideoPath, path.join(output, '21_成片.mp4'));

  const defaultBatch = await inspectBatch({ videos, output, music, preflightEnabled: false });
  assert.equal(defaultBatch.rows[0].finalVideoPath, path.join(output, '21.mp4'));

  // Invalid bgmVolumeDb rejected before starting batch
  await assert.rejects(
    startBatch({ videos, music, output, transcribe: false, bgmVolumeDb: -30 }, () => {}),
    /-24 到 \+6 dB/,
  );
  await assert.rejects(
    startBatch({ videos, music, output, transcribe: false, bgmVolumeDb: 10 }, () => {}),
    /-24 到 \+6 dB/,
  );
});

test('findCachedTranscript reuses matching Step 1 cache and rejects stale or empty entries', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-tr-cache-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const video = path.join(root, '27.mp4');
  const output = path.join(root, 'out');
  const cacheDir = path.join(output, '.bgm-cache');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(video, 'video-bytes-v1');
  const stat = await fs.stat(video);
  const fp = `${path.resolve(video).toLowerCase()}|${stat.size}|${stat.mtimeMs}`;
  const cacheFile = path.join(cacheDir, '27_transcript.json');

  // Matching fingerprint + non-empty segments -> reused
  await fs.writeFile(cacheFile, JSON.stringify({
    source: 'sidecar',
    language: 'en',
    videoFingerprint: fp,
    segments: [{ start: 0.5, end: 2.0, text: 'Hello world' }],
  }), 'utf8');
  const hit = await findCachedTranscript(output, video, stat, 10, 'auto');
  assert.ok(hit);
  assert.equal(hit.segments.length, 1);
  assert.equal(hit.segments[0].text, 'Hello world');

  // Explicit incompatible language -> rejected
  assert.equal(await findCachedTranscript(output, video, stat, 10, 'zh'), null);

  // Stale fingerprint -> rejected
  await fs.writeFile(cacheFile, JSON.stringify({
    source: 'sidecar',
    language: 'en',
    videoFingerprint: `${fp}-stale`,
    segments: [{ start: 0.5, end: 2.0, text: 'Old drama' }],
  }), 'utf8');
  assert.equal(await findCachedTranscript(output, video, stat, 10, 'auto'), null);

  // Empty segments -> rejected
  await fs.writeFile(cacheFile, JSON.stringify({
    source: 'sidecar',
    language: 'en',
    videoFingerprint: fp,
    segments: [],
  }), 'utf8');
  assert.equal(await findCachedTranscript(output, video, stat, 10, 'auto'), null);
});

test('v2 scene cache is reused across findCachedScenes, exportWebAiPrompt, and episodeDetail while ignoring stale v1 state', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-scene-cache-v2-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const videos = path.join(root, 'videos');
  const output = path.join(root, 'out');
  const cacheDir = path.join(output, '.bgm-cache');
  await Promise.all([fs.mkdir(videos, { recursive: true }), fs.mkdir(cacheDir, { recursive: true })]);
  const video = path.join(videos, '24.mp4');
  await fs.writeFile(video, 'ep24-video-bytes');
  const stat = await fs.stat(video);
  const fp = `${path.resolve(video).toLowerCase()}|${stat.size}|${stat.mtimeMs}`;

  // Stale v1 state entry (no sceneDetectorVersion) with old wrong cut at 108.2s
  await fs.writeFile(path.join(output, '.mvp-state.json'), JSON.stringify({
    episodes: {
      [path.resolve(video)]: {
        episode: '24',
        videoPath: video,
        status: 'completed',
        duration: 120,
        analysis: {
          sceneCandidates: [{ time: 108.2, score: 42, kind: 'cut', sceneTransition: true }],
        },
      },
    },
  }), 'utf8');
  await fs.writeFile(path.join(cacheDir, '24_transcript.json'), JSON.stringify({
    source: 'sidecar',
    language: 'en',
    videoFingerprint: fp,
    segments: [{ start: 1, end: 5, text: 'Staircase scene line' }],
  }), 'utf8');
  await fs.writeFile(path.join(cacheDir, 'index.json'), JSON.stringify({
    videosRoot: path.resolve(videos).toLowerCase(),
    episodes: { 24: fp },
  }), 'utf8');

  const sceneCacheFile = path.join(cacheDir, '24_scenes.json');
  const v2Cuts = [
    { time: 27.1, score: 41, kind: 'cut', sceneTransition: true, transitionEvidence: '换场景' },
    { time: 80.4, score: 44, kind: 'cut', sceneTransition: false },
  ];
  await fs.writeFile(sceneCacheFile, JSON.stringify({
    sceneDetectorVersion: SCENE_DETECTOR_VERSION,
    videoFingerprint: fp,
    duration: 120,
    cuts: v2Cuts,
    visualProfile: [{ time: 10, luma: 60, warmth: 5 }, { time: 40, luma: 150, warmth: 20 }],
  }), 'utf8');

  // findCachedScenes returns cuts and working summarizeRange
  const hit = await findCachedScenes(output, video, stat, 120);
  assert.ok(hit && hit.fromCache);
  assert.equal(hit.cuts.length, 2);
  assert.equal(hit.summarizeRange(0, 20).visualTone, 'dark');
  assert.equal(hit.summarizeRange(30, 50).visualTone, 'warm');

  // exportWebAiPrompt ignores stale v1 108.2s and uses v2 27.1s (omitting suppressed 80.4s)
  const exported = await exportWebAiPrompt({ videos, output, detectScenesIfMissing: false, transcribeMissing: false });
  assert.match(exported.prompt, /27\.1s/);
  assert.doesNotMatch(exported.prompt, /108\.2s/);
  assert.doesNotMatch(exported.prompt, /80\.4s/);

  // episodeDetail overlays v2 cache onto stale v1 .mvp-state.json
  const detail = await episodeDetail({ output, episode: '24' });
  assert.equal(detail.analysis.sceneDetectorVersion, SCENE_DETECTOR_VERSION);
  assert.equal(detail.analysis.sceneCutCount, 1);
  assert.deepEqual(detail.analysis.sceneCandidates, v2Cuts);

  // Stale version or mismatched fingerprint rejected by findCachedScenes
  await fs.writeFile(sceneCacheFile, JSON.stringify({ sceneDetectorVersion: 1, videoFingerprint: fp, duration: 120, cuts: v2Cuts }), 'utf8');
  assert.equal(await findCachedScenes(output, video, stat, 120), null);
  await fs.writeFile(sceneCacheFile, JSON.stringify({ sceneDetectorVersion: SCENE_DETECTOR_VERSION, videoFingerprint: `${fp}-other`, duration: 120, cuts: v2Cuts }), 'utf8');
  assert.equal(await findCachedScenes(output, video, stat, 120), null);
  // Mismatched duration rejected by findCachedScenes
  await fs.writeFile(sceneCacheFile, JSON.stringify({ sceneDetectorVersion: SCENE_DETECTOR_VERSION, videoFingerprint: fp, duration: 100, cuts: v2Cuts }), 'utf8');
  assert.equal(await findCachedScenes(output, video, stat, 120), null);
});
