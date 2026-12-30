'use strict';

const { spawn } = require('node:child_process');

function runProcessCapture(command, args, { signal, binary = false, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) });
    const stdoutChunks = [];
    let stdoutLen = 0;
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      if (stdoutLen + chunk.length <= maxBytes) {
        stdoutChunks.push(chunk);
        stdoutLen += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => reject(Object.assign(error, { command, args })));
    child.on('close', (code) => {
      const stdout = binary ? Buffer.concat(stdoutChunks) : Buffer.concat(stdoutChunks).toString('utf8');
      if (code === 0) return resolve({ stdout, stderr });
      const error = new Error(`${command} 退出码 ${code}: ${stderr.trim() || String(stdout).trim()}`);
      error.code = code;
      reject(error);
    });
  });
}

function parseSceneCandidates(stderr, duration) {
  const cuts = [...stderr.matchAll(/lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/g)]
    .map((match) => ({ time: Number(match[2]), score: Number(match[1]), kind: 'cut' }));
  for (const match of stderr.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)) {
    if (Number(match[3]) >= 0.12) cuts.push({ time: Number(match[2]), score: 100, kind: 'black' });
  }
  const filtered = [];
  for (const cut of cuts.filter((item) => item.time >= 0.5 && item.time <= duration - 0.5).sort((a, b) => a.time - b.time)) {
    const previous = filtered.at(-1);
    if (previous && cut.time - previous.time < 1) {
      previous.score = Math.max(previous.score, cut.score);
      if (cut.kind === 'black') previous.kind = 'black';
    } else {
      filtered.push(cut);
    }
  }
  return filtered;
}

/**
 * Analyze downsampled 2fps 32x18 RGB frames to compute:
 * - ABAB shot/reverse-shot immune scene novelty (forward & backward min hist+spatial distance + checkerboard contrast)
 * - White-flash / fade-to-white transitions
 * - Dissolve / gradual visual drift transitions
 * - Per-frame luminance and warm/cool tone for downstream visual-mood alignment
 */
function analyzeVisualFrames(rawBuffer, { width = 32, height = 18, fps = 2, duration = 0 } = {}) {
  const frameSize = width * height * 3;
  const nFrames = Math.floor(rawBuffer.length / frameSize);
  if (nFrames < 6) return { frames: [], noveltyPeaks: [], specialCuts: [] };

  const frames = [];
  const invPixels = 1 / (width * height);
  for (let i = 0; i < nFrames; i += 1) {
    const off = i * frameSize;
    const hist = new Float32Array(24); // 8 bins each for R, G, B
    const grid = new Float32Array(9);  // 3x3 spatial luma grid
    const gridCounts = new Float32Array(9);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let lumaSum = 0;

    for (let y = 0; y < height; y += 1) {
      const gy = Math.min(2, Math.floor((y * 3) / height));
      for (let x = 0; x < width; x += 1) {
        const p = (y * width + x) * 3;
        const r = rawBuffer[off + p];
        const g = rawBuffer[off + p + 1];
        const b = rawBuffer[off + p + 2];
        hist[r >> 5] += 1;
        hist[8 + (g >> 5)] += 1;
        hist[16 + (b >> 5)] += 1;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        rSum += r;
        gSum += g;
        bSum += b;
        lumaSum += luma;
        const gx = Math.min(2, Math.floor((x * 3) / width));
        const cell = gy * 3 + gx;
        grid[cell] += luma;
        gridCounts[cell] += 1;
      }
    }
    for (let k = 0; k < 24; k += 1) hist[k] *= invPixels;
    for (let c = 0; c < 9; c += 1) grid[c] = gridCounts[c] ? (grid[c] / gridCounts[c]) / 255 : 0;
    frames.push({
      time: i / fps,
      hist,
      grid,
      luma: lumaSum * invPixels,
      warmth: (rSum - bSum) * invPixels,
    });
  }

  const frameDist = (a, b) => {
    let h = 0;
    for (let k = 0; k < 24; k += 1) h += Math.abs(a.hist[k] - b.hist[k]);
    let s = 0;
    for (let c = 0; c < 9; c += 1) s += Math.abs(a.grid[c] - b.grid[c]);
    return (h / 3) * 0.75 + (s / 9) * 0.25;
  };

  // Detect white-flash / fade-to-white transitions (common in short-drama flashbacks & reveals)
  const specialCuts = [];
  for (let i = 1; i < nFrames - 1; i += 1) {
    if (frames[i].luma >= 232 && (frames[i - 1].luma < 200 || frames[i + 1].luma < 200)) {
      const t = frames[i].time;
      if (t >= 1 && (!duration || t <= duration - 1)) {
        const prev = specialCuts.at(-1);
        if (!prev || t - prev.time >= 1.5) {
          specialCuts.push({ time: t, score: 85, kind: 'white-flash', sceneTransition: true, novelty: 0.55 });
        }
      }
    }
  }

  // ABAB-immune sliding window novelty (window = 6s before vs 6s after; adaptive for short clips)
  const win = Math.max(4, Math.min(12, Math.floor(nFrames / 4)));
  const noveltyCurve = [];
  for (let i = win; i < nFrames - win; i += 1) {
    let fwdMinSum = 0;
    let bwdMinSum = 0;
    let crossSum = 0;
    let preSum = 0;
    let postSum = 0;

    for (let b = i; b < i + win; b += 1) {
      let best = Infinity;
      for (let a = i - win; a < i; a += 1) {
        const d = frameDist(frames[a], frames[b]);
        crossSum += d;
        if (d < best) best = d;
      }
      fwdMinSum += best;
    }
    for (let a = i - win; a < i; a += 1) {
      let best = Infinity;
      for (let b = i; b < i + win; b += 1) {
        const d = frameDist(frames[a], frames[b]);
        if (d < best) best = d;
      }
      bwdMinSum += best;
    }
    for (let a = i - win; a < i; a += 1) for (let b = a + 1; b < i; b += 1) preSum += frameDist(frames[a], frames[b]);
    for (let a = i; a < i + win; a += 1) for (let b = a + 1; b < i + win; b += 1) postSum += frameDist(frames[a], frames[b]);

    const fwdMin = fwdMinSum / win;
    const bwdMin = bwdMinSum / win;
    const symMin = Math.min(fwdMin, bwdMin);
    const meanCross = crossSum / (win * win);
    const meanWithin = (preSum + postSum) / Math.max(1, win * (win - 1));
    const contrast = meanCross - meanWithin;
    const novelty = symMin * 0.45 + Math.max(fwdMin, bwdMin) * 0.15 + Math.max(0, contrast) * 0.40;
    const lumaJump = Math.abs(frames[i].luma - frames[i - 1].luma) / 255;
    noveltyCurve.push({ time: frames[i].time, novelty, fwdMin, bwdMin, contrast, lumaJump });
  }

  // Local maxima peak picking with 5s refractory window
  const rawPeaks = [];
  for (let i = 2; i < noveltyCurve.length - 2; i += 1) {
    const cur = noveltyCurve[i];
    if (
      cur.novelty > noveltyCurve[i - 1].novelty &&
      cur.novelty >= noveltyCurve[i + 1].novelty &&
      cur.novelty > noveltyCurve[i - 2].novelty &&
      cur.novelty >= noveltyCurve[i + 2].novelty
    ) {
      rawPeaks.push(cur);
    }
  }
  rawPeaks.sort((a, b) => b.novelty - a.novelty);
  const noveltyPeaks = [];
  for (const peak of rawPeaks) {
    if (peak.novelty < 0.24) break;
    if (noveltyPeaks.every((existing) => Math.abs(existing.time - peak.time) >= 5.0)) {
      noveltyPeaks.push(peak);
    }
  }
  noveltyPeaks.sort((a, b) => a.time - b.time);

  return { frames, noveltyPeaks, specialCuts };
}

function summarizeVisualRange(frames, start, end) {
  if (!frames?.length) return { avgLuma: 110, avgWarmth: 0, visualTone: 'neutral' };
  const slice = frames.filter((f) => f.time >= start && f.time <= end);
  if (!slice.length) return { avgLuma: 110, avgWarmth: 0, visualTone: 'neutral' };
  const avgLuma = slice.reduce((s, f) => s + f.luma, 0) / slice.length;
  const avgWarmth = slice.reduce((s, f) => s + f.warmth, 0) / slice.length;
  const visualTone = avgLuma < 82 ? 'dark' : avgWarmth > 14 ? 'warm' : avgLuma > 135 ? 'bright' : 'neutral';
  return { avgLuma: Number(avgLuma.toFixed(1)), avgWarmth: Number(avgWarmth.toFixed(1)), visualTone };
}

function parseSilences(stderr) {
  const silences = [];
  for (const match of stderr.matchAll(/silence_start:\s*([\d.]+)[\s\S]*?silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)) {
    silences.push({ start: Number(match[1]), end: Number(match[2]), duration: Number(match[3]) });
  }
  return silences;
}

/**
 * Fuse exact scdet/black cuts + ABAB-immune novelty peaks + white-flash + audio silences + dialogue pauses
 * into high-precision scene transition candidates.
 */
function fuseSceneTransitions({ rawCuts = [], noveltyPeaks = [], specialCuts = [], silences = [], transcriptSegments = [], duration = 0 } = {}) {
  const fused = rawCuts.map((cut) => ({ ...cut, novelty: 0, sceneTransition: cut.kind === 'black', transitionEvidence: cut.kind === 'black' ? '黑场转场' : '' }));

  // Compute dialogue pauses (>= 1.2s) for audio-visual alignment bonus
  const dialoguePauses = [];
  for (let i = 1; i < transcriptSegments.length; i += 1) {
    const gapStart = transcriptSegments[i - 1].end;
    const gapEnd = transcriptSegments[i].start;
    if (gapEnd - gapStart >= 1.2) dialoguePauses.push({ start: gapStart, end: gapEnd, duration: gapEnd - gapStart });
  }

  const hasPauseNear = (t, radius = 1.6) =>
    dialoguePauses.find((p) => t >= p.start - radius && t <= p.end + radius) ||
    silences.find((s) => s.duration >= 0.6 && t >= s.start - radius && t <= s.end + radius);

  // Merge special cuts (white-flash)
  for (const sp of specialCuts) {
    const nearby = fused.find((c) => Math.abs(c.time - sp.time) <= 1.0);
    if (nearby) {
      nearby.kind = sp.kind;
      nearby.score = Math.max(nearby.score, sp.score);
      nearby.sceneTransition = true;
      nearby.novelty = Math.max(nearby.novelty || 0, sp.novelty || 0.55);
      nearby.transitionEvidence = '白场/闪白转场';
    } else {
      fused.push({ ...sp, transitionEvidence: '白场/闪白转场' });
    }
  }

  // Merge novelty peaks and snap each peak to the strongest exact scdet frame within +-1.25s
  for (const peak of noveltyPeaks) {
    const pause = hasPauseNear(peak.time, 1.8);
    // Adaptive confidence: strong visual change (novelty >= 0.38 & contrast >= 0.22) OR moderate novelty (>= 0.34) corroborated by audio/dialogue pause
    const strongVisual = peak.novelty >= 0.38 && peak.contrast >= 0.22;
    const corroborated = peak.novelty >= 0.34 && peak.contrast >= 0.18 && Boolean(pause);
    const isTransition = strongVisual || corroborated;

    // Snap to exact scdet cut within +-1.25s for frame-accurate placement
    const exactCut = fused
      .filter((c) => Math.abs(c.time - peak.time) <= 1.25)
      .sort((a, b) => (b.score - a.score) - Math.abs(a.time - peak.time) * 4)[0];

    const compositeScore = Number(Math.min(100, (peak.novelty * 90 + Math.max(0, peak.contrast) * 45 + (pause ? 12 : 0))).toFixed(1));
    const evidence = [
      `场景新颖度 ${peak.novelty.toFixed(2)}`,
      `对比度 ${peak.contrast.toFixed(2)}`,
      pause ? `叠加停顿 ${pause.duration.toFixed(1)}s` : '',
    ].filter(Boolean).join(' / ');

    if (exactCut) {
      exactCut.novelty = Math.max(exactCut.novelty || 0, peak.novelty);
      exactCut.contrast = peak.contrast;
      if (isTransition) {
        exactCut.sceneTransition = true;
        exactCut.score = Math.max(exactCut.score, Math.max(38, compositeScore));
        exactCut.transitionEvidence = exactCut.transitionEvidence ? `${exactCut.transitionEvidence}；${evidence}` : evidence;
      }
    } else if (isTransition) {
      // Dissolve / gradual transition without a single hard-cut spike
      fused.push({
        time: peak.time,
        score: Math.max(36, compositeScore),
        kind: 'dissolve',
        novelty: peak.novelty,
        contrast: peak.contrast,
        sceneTransition: true,
        transitionEvidence: `渐变/叠化转场；${evidence}`,
      });
    }
  }

  // Demote false-positive single-frame hard cuts (score >= 30) ONLY when we have novelty analysis AND
  // the cut sits in a repeating ABAB shot-reverse-shot zone (novelty < 0.16) AND is not a black/white cut.
  const hasVisualAnalysis = noveltyPeaks.length > 0;
  for (const cut of fused) {
    if (cut.sceneTransition) continue;
    if (cut.kind === 'black' || cut.kind === 'white-flash') {
      cut.sceneTransition = true;
      continue;
    }
    if (cut.score >= 30) {
      if (!hasVisualAnalysis) {
        cut.sceneTransition = true;
      } else if (cut.score >= 48) {
        // Extreme single-frame change still counts even if near episode edges outside novelty window
        cut.sceneTransition = true;
        cut.transitionEvidence = `极强画面切变 (${cut.score.toFixed(1)})`;
      } else {
        // Suppress ABAB intra-scene cut from forcing a mandatory track change
        cut.suppressedShotCut = true;
        cut.score = Math.min(cut.score, 26);
      }
    }
  }

  // Snap transitions away from mid-sentence speech when a nearby breath boundary exists (+-0.45s)
  for (const cut of fused) {
    if (!cut.sceneTransition || !transcriptSegments.length) continue;
    const midLine = transcriptSegments.find((seg) => cut.time > seg.start + 0.35 && cut.time < seg.end - 0.35);
    if (!midLine) continue;
    if (cut.time - midLine.start <= 0.45) {
      cut.rawTime = cut.time;
      cut.time = Math.max(0.5, midLine.start - 0.08);
    } else if (midLine.end - cut.time <= 0.45 && (!duration || midLine.end + 0.08 < duration - 0.5)) {
      cut.rawTime = cut.time;
      cut.time = midLine.end + 0.08;
    }
  }

  // Protect episode tail (< 7.5s left) from spurious tail-only mandatory switches
  for (const cut of fused) {
    if (cut.sceneTransition && duration > 16 && duration - cut.time < 7.5 && cut.kind !== 'black') {
      cut.sceneTransition = false;
      cut.tailGuarded = true;
      cut.score = Math.min(cut.score, 25);
    }
  }

  // Deduplicate close transitions (< 1.5s) keeping the stronger transition
  const deduped = [];
  for (const cut of fused.filter((c) => c.time >= 0.5 && (!duration || c.time <= duration - 0.5)).sort((a, b) => a.time - b.time)) {
    const prev = deduped.at(-1);
    if (prev && cut.time - prev.time < 1.5) {
      if ((cut.sceneTransition && !prev.sceneTransition) || (cut.sceneTransition === prev.sceneTransition && cut.score > prev.score)) {
        deduped[deduped.length - 1] = cut;
      }
    } else {
      deduped.push(cut);
    }
  }
  return deduped;
}

/**
 * Full multi-modal scene & visual-profile detector using bundled FFmpeg.
 */
async function detectMultiModalScenes(videoPath, duration, options = {}, transcriptSegments = []) {
  const ffmpeg = options.ffmpeg || 'ffmpeg';
  const [scdRes, frameRes, silRes] = await Promise.all([
    runProcessCapture(ffmpeg, [
      '-hide_banner', '-nostats', '-i', videoPath, '-an',
      '-vf', 'scale=248:-2,scdet=threshold=10,blackdetect=d=0.12:pix_th=0.10',
      '-f', 'null', '-',
    ], { signal: options.signal }),
    runProcessCapture(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-an',
      '-vf', 'fps=2,scale=32:18',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ], { signal: options.signal, binary: true }).catch(() => ({ stdout: Buffer.alloc(0) })),
    options.hasAudio !== false
      ? runProcessCapture(ffmpeg, [
        '-hide_banner', '-nostats', '-i', videoPath, '-vn',
        '-af', 'silencedetect=n=-35dB:d=0.6',
        '-f', 'null', '-',
      ], { signal: options.signal }).catch(() => ({ stderr: '' }))
      : Promise.resolve({ stderr: '' }),
  ]);

  const rawCuts = parseSceneCandidates(scdRes.stderr, duration);
  const { frames, noveltyPeaks, specialCuts } = analyzeVisualFrames(frameRes.stdout, { width: 32, height: 18, fps: 2, duration });
  const silences = parseSilences(silRes.stderr);
  const cuts = fuseSceneTransitions({ rawCuts, noveltyPeaks, specialCuts, silences, transcriptSegments, duration });

  return {
    cuts,
    frames,
    silences,
    summarizeRange: (start, end) => summarizeVisualRange(frames, start, end),
  };
}

module.exports = {
  parseSceneCandidates,
  analyzeVisualFrames,
  summarizeVisualRange,
  parseSilences,
  fuseSceneTransitions,
  detectMultiModalScenes,
};
