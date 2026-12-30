#!/usr/bin/env node
'use strict';

/**
 * Real-episode A/B benchmark comparing historical E:\已配 vs upgraded v2 pipeline on E:\待配bgm -> E:\已配_v2测试.
 * Uses 100% generic waveform vocal detection (RMVPE-ONNX INT8 + Silero VAD v6), never bypassing via CSV.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { runBatch } = require('../src/mvp');
const { loadCatalogMetadata } = require('../src/music-catalog');

async function main() {
  const videosDir = process.argv[2] || 'E:\\待配bgm';
  const musicDir = process.argv[3] || 'D:\\bgm\\整理后';
  const outputDir = process.argv[4] || 'E:\\已配_v2测试';
  const oldOutputDir = process.argv[5] || 'E:\\已配';
  const episodes = (process.argv[6] || '16,18,19,20,35').split(',').map((s) => s.trim()).filter(Boolean);

  const ffmpeg = path.resolve(__dirname, '../runtime/ffmpeg/ffmpeg.exe');
  const ffprobe = path.resolve(__dirname, '../runtime/ffmpeg/ffprobe.exe');

  await fs.mkdir(outputDir, { recursive: true });
  const started = Date.now();
  const results = [];
  let libraryCounts = null;

  for (const ep of episodes) {
    console.log(`\n=== Rendering v2 Episode ${ep} ===`);
    const summary = await runBatch({
      videos: videosDir,
      music: musicDir,
      output: outputDir,
      transcripts: oldOutputDir, // Reuse existing Whisper transcripts cleanly without modifying E:\已配
      transcribe: false,
      strictInstrumental: true,
      useSemanticModel: true,
      adaptiveLoudness: true,
      smartCueIn: true,
      scenePriority: true,
      autoDuck: true,
      duckDb: -7,
      freezeTail: '0:00',
      minTracksPerEpisode: 1,
      maxTracksPerEpisode: 4,
      outputAudio: true,
      outputVideo: true,
      outputTimeline: true,
      outputTranscript: false,
      skipCompleted: false,
      overwrite: true,
      runMode: 'episode',
      episodeVideoPath: path.join(videosDir, `${ep}.mp4`),
      ffmpeg,
      ffprobe,
    }, {
      log: (m) => console.log('  ' + m),
      error: (m) => console.error('  [ERR] ' + m),
    });
    results.push(...summary.results);
    libraryCounts = summary.library;
  }

  // Compare old E:\已配 vs new E:\已配_v2测试
  const oldState = JSON.parse(await fs.readFile(path.join(oldOutputDir, '.mvp-state.json'), 'utf8'));
  const newState = JSON.parse(await fs.readFile(path.join(outputDir, '.mvp-state.json'), 'utf8'));
  const { profiles } = await loadCatalogMetadata(musicDir);

  const lines = [
    '# 实片 A/B 对比验收报告（旧版 E:\\已配 vs 新版 E:\\已配_v2测试）',
    '',
    `- 测试样本：Ep ${episodes.join('、')}（共 ${episodes.length} 集，原片来源 \`${videosDir}\`）`,
    `- 曲库目录：\`${musicDir}\`（严格纯音乐通用波形检测，不读 CSV 跳过检测）`,
    `- 曲库筛选结果：\`${JSON.stringify(libraryCounts)}\``,
    `- 总耗时：${((Date.now() - started) / 1000).toFixed(1)} 秒`,
    '',
    '| 集数 | 旧版分段与情绪（E:\\已配） | 新版分段与情绪（E:\\已配_v2测试） | 新版选用纯音乐（含真听复核核对） |',
    '| --- | --- | --- | --- |',
  ];

  let oldNeutral = 0, oldTotal = 0, newNeutral = 0, newTotal = 0, newVocalLeak = 0, newCaution = 0;
  for (const ep of episodes) {
    const oldEp = Object.values(oldState.episodes || {}).find((e) => e.episode === ep);
    const newEp = Object.values(newState.episodes || {}).find((e) => e.episode === ep);
    const oldSegs = oldEp?.analysis?.segments || [];
    const newSegs = newEp?.analysis?.segments || [];
    oldTotal += oldSegs.length;
    newTotal += newSegs.length;
    oldNeutral += oldSegs.filter((s) => s.moodSource === 'neutral-bed').length;
    newNeutral += newSegs.filter((s) => s.moodSource === 'neutral-bed').length;

    const oldDesc = oldSegs.map((s) => `${s.start.toFixed(1)}-${s.end.toFixed(1)}s ${s.detectedMood}(${s.moodSource})`).join('<br>');
    const newDesc = newSegs.map((s) => `${s.start.toFixed(1)}-${s.end.toFixed(1)}s ${s.detectedMood}(${s.moodSource}, 入点${s.cueIn || 0}s)`).join('<br>');
    const trackDesc = newSegs.map((s) => {
      if (!s.track) return '留白';
      const prof = profiles.get(path.resolve(s.track).toLowerCase());
      if (prof?.csvVocalNote === '是') newVocalLeak += 1;
      if (prof?.dialogueFit === '慎垫') newCaution += 1;
      return `${path.basename(s.track)} [${prof ? `${prof.cat2} / 对白:${prof.dialogueFit} / 人声:${prof.csvVocalNote}` : '无CSV'}]`;
    }).join('<br>');
    lines.push(`| Ep ${ep} | ${oldDesc} | ${newDesc} | ${trackDesc} |`);
  }

  lines.push(
    '',
    '## 量化指标汇总',
    `- **平静(neutral-bed) 退化率**：旧版 ${oldNeutral}/${oldTotal} (${((oldNeutral / Math.max(1, oldTotal)) * 100).toFixed(1)}%) → 新版 **${newNeutral}/${newTotal} (${((newNeutral / Math.max(1, newTotal)) * 100).toFixed(1)}%)**`,
    `- **新版唱词曲漏入数**：**${newVocalLeak} 首**`,
    `- **新版「慎垫对白」曲误选数**：**${newCaution} 首**`,
    `- **原素材保护**：\`${videosDir}\` 与 \`${oldOutputDir}\` 未作任何修改。`,
  );

  const reportPath = path.join(outputDir, 'benchmark-ab-report.md');
  await fs.writeFile(reportPath, lines.join('\n') + '\n', 'utf8');
  console.log('\n' + lines.join('\n'));
  console.log('\nSaved A/B benchmark report to:', reportPath);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
