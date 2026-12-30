'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { scanMusicRecursive, loadCatalogMetadata, findMoodFolder, isOptInSpecialFolder, scoreTrackCandidate } = require('../src/music-catalog');
const { analyzeVisualFrames, fuseSceneTransitions } = require('../src/scene-detector');
const { sanitizeTextForCues, classifySceneBlock, buildWebAiPrompt, parseWebAiPlan } = require('../src/story-planner');
const { computeAdaptiveBgmLufs, mergeDuckIntervals, safeRename } = require('../src/audio-mixer');
const { inferMood } = require('../src/mvp');

test('scanMusicRecursive scans 2-level fine subcategories and isolates opt-in specialty/vocal folders', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-catalog-v2-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, '01_悬疑紧张_Suspense', '01a_悬疑铺垫_暗流涌动'), { recursive: true });
  await fs.mkdir(path.join(root, '07_治愈平静_日常铺底', '07b_极简氛围_纯铺底空镜'), { recursive: true });
  await fs.mkdir(path.join(root, '09_特色场景', '09b_异域风情_特定地域'), { recursive: true });
  await fs.mkdir(path.join(root, '10_人声插曲', '10b_抒情浪漫_人声插曲'), { recursive: true });
  const f1 = path.join(root, '01_悬疑紧张_Suspense', '01a_悬疑铺垫_暗流涌动', 'clue.mp3');
  const f2 = path.join(root, '07_治愈平静_日常铺底', '07b_极简氛围_纯铺底空镜', 'bed.mp3');
  const f3 = path.join(root, '09_特色场景', '09b_异域风情_特定地域', 'zen.mp3');
  const f4 = path.join(root, '10_人声插曲', '10b_抒情浪漫_人声插曲', 'song.mp3');
  for (const f of [f1, f2, f3, f4]) await fs.writeFile(f, 'dummy');

  const groups = await scanMusicRecursive(root);
  assert.equal(groups.size, 4);
  assert.equal(findMoodFolder('悬疑', groups), '01a_悬疑铺垫_暗流涌动');
  assert.equal(findMoodFolder('默认', groups), '07b_极简氛围_纯铺底空镜');
  assert.equal(isOptInSpecialFolder('09b_异域风情_特定地域'), true);
  assert.equal(isOptInSpecialFolder('10b_抒情浪漫_人声插曲'), true);
  // Opt-in vocal/exotic folders must never match generic romantic/default fallback
  assert.notEqual(findMoodFolder('浪漫', groups), '10b_抒情浪漫_人声插曲');
  assert.notEqual(findMoodFolder('平静', groups), '09b_异域风情_特定地域');

  // CSV metadata parsing & dialogue-fit track scoring
  await fs.writeFile(
    path.join(root, 'BGM_海外短剧索引.csv'),
    '\uFEFF序号,一级分类,二级分类,曲目名,艺人,适用短剧桥段,真实听感,对白适配度,含人声,时长,BPM,能量等级,节奏感,音色氛围,原分类,相对路径,大小_MB\n' +
    '1,01_悬疑紧张,01a_悬疑铺垫_暗流涌动,Clue,A,查线索/秘密调查,克制悬疑,极佳,否,02:00,90,低,轻节奏,暗沉,x,01_悬疑紧张_Suspense\\01a_悬疑铺垫_暗流涌动\\clue.mp3,3.0\n' +
    '2,07_治愈平静,07b_极简氛围_纯铺底空镜,Bed,B,炸裂电音,重鼓,慎垫,否,02:00,130,高,强鼓点,明亮,x,07_治愈平静_日常铺底\\07b_极简氛围_纯铺底空镜\\bed.mp3,3.0\n',
    'utf8',
  );
  const { profiles } = await loadCatalogMetadata(root);
  assert.equal(profiles.size, 2);
  const goodScore = scoreTrackCandidate(f1, { speechRatio: 0.65, targetIntensity: 1, visualTone: 'dark', plotKeywords: '查线索 秘密', catalogProfiles: profiles });
  const badScore = scoreTrackCandidate(f2, { speechRatio: 0.65, targetIntensity: 1, visualTone: 'dark', plotKeywords: '查线索 秘密', catalogProfiles: profiles });
  assert.ok(goodScore > badScore + 40, `Expected dialogue-fit track (${goodScore}) to clearly outscore caution track (${badScore})`);
});

test('ABAB shot-reverse-shot novelty detector ignores cyclic cuts and catches real scene transition', () => {
  // Build synthetic 2fps 32x18 RGB video:
  // 0..20s (40 frames): Scene 1 alternating Shot A (dark blue) & Shot B (warm brown) every 2s (ABAB!)
  // 20..40s (40 frames): Scene 2 bright green outdoor (totally new palette!)
  const W = 32;
  const H = 18;
  const frameSize = W * H * 3;
  const buf = Buffer.alloc(80 * frameSize);
  const fill = (idx, r, g, b) => {
    const off = idx * frameSize;
    for (let p = 0; p < W * H; p += 1) {
      buf[off + p * 3] = r;
      buf[off + p * 3 + 1] = g;
      buf[off + p * 3 + 2] = b;
    }
  };
  for (let i = 0; i < 40; i += 1) {
    if (Math.floor(i / 4) % 2 === 0) fill(i, 20, 30, 90);
    else fill(i, 110, 75, 45);
  }
  for (let i = 40; i < 80; i += 1) fill(i, 190, 230, 140);

  const { noveltyPeaks } = analyzeVisualFrames(buf, { width: W, height: H, fps: 2, duration: 40 });
  assert.ok(noveltyPeaks.length >= 1);
  const top = [...noveltyPeaks].sort((a, b) => b.novelty - a.novelty)[0];
  assert.ok(Math.abs(top.time - 20) <= 1.5, `Expected main scene transition near 20s, got ${top.time}s`);

  const fused = fuseSceneTransitions({
    rawCuts: [
      { time: 8.0, score: 31, kind: 'cut' },   // Intra-scene ABAB cut
      { time: 20.1, score: 22, kind: 'cut' },  // Real scene change with moderate scdet
    ],
    noveltyPeaks,
    duration: 40,
  });
  const ababCut = fused.find((c) => Math.abs(c.time - 8.0) < 0.5);
  const realCut = fused.find((c) => Math.abs(c.time - 20.1) < 1.0);
  assert.equal(ababCut.sceneTransition, false, 'ABAB intra-scene cut must be demoted');
  assert.equal(realCut.sceneTransition, true, 'Real scene transition must be promoted');
});

test('blood pressure medical phrase no longer triggers false anger and Web-AI JSON parses robustly', () => {
  assert.equal(sanitizeTextForCues('Her blood pressure crashed during delivery.').includes('pressure'), false);
  const legacyGroups = new Map([['默认', ['a.wav']], ['愤怒', ['b.wav']]]);
  assert.equal(inferMood({ segments: [{ start: 0, end: 5, text: 'Her blood pressure crashed during delivery five years ago.' }] }, legacyGroups).detectedMood, '平静');

  const beat = classifySceneBlock({
    text: 'Emergency removal is denied. The children stay with their mother. An irrefutable trust for the kids.',
    visualTone: 'bright',
    preferFineSubcats: true,
  });
  assert.equal(beat.subcat, '03b_酷炫登场_打脸爽感');

  const prompt = buildWebAiPrompt({
    episodes: [{ episode: '16', duration: 92, transcript: [{ start: 1, end: 4, text: 'Hello' }], sceneCuts: [{ time: 50.5, sceneTransition: true, kind: 'cut' }] }],
  });
  assert.match(prompt, /50\.5s/);
  assert.match(prompt, /03b_酷炫登场_打脸爽感/);

  const parsed = parseWebAiPlan('以下是配乐建议：\n```json\n{"episodes":[{"episode":"16","segments":[{"start":0,"end":13.1,"mood":"03a_暗黑霸总_反派施压","intensity":3,"plotSummary":"法庭施压",},]}]}\n```');
  assert.equal(parsed.episodeCount, 1);
  assert.equal(parsed.episodes['16'].segments[0].mood, '03a_暗黑霸总_反派施压');
});

test('adaptive loudness, hold-bridged ducking, and safeRename behave cleanly', async (t) => {
  assert.ok(computeAdaptiveBgmLufs(-14, { hasDialogue: true, intensity: 2 }) > -28);
  assert.ok(computeAdaptiveBgmLufs(-14, { hasDialogue: true, intensity: 3 }) > computeAdaptiveBgmLufs(-14, { hasDialogue: true, intensity: 1 }));
  // Rapid clauses separated by 0.3s (< 0.5s hold) should merge cleanly without pumping
  const merged = mergeDuckIntervals([{ start: 1.0, end: 2.0 }, { start: 2.3, end: 3.5 }, { start: 5.5, end: 6.5 }], 10, { padding: 0.1, holdSeconds: 0.5 });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].end, 3.6);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bgm-safe-rename-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, 'a.part');
  const dst = path.join(root, 'a.txt');
  await fs.writeFile(src, 'ok');
  await safeRename(src, dst);
  assert.equal(await fs.readFile(dst, 'utf8'), 'ok');
});
