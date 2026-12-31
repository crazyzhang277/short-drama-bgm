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
  const maxY = Math.max(2, Math.floor(height * 0.78));
  const lumBuf = new Float32Array(width * height);
  for (let i = 0; i < nFrames; i += 1) {
    const off = i * frameSize;
    const hist = new Float32Array(24); // 8 bins each for R, G, B
    const grid = new Float32Array(9);  // 3x3 spatial luma grid
    const gridCounts = new Float32Array(9);
    const bgHist = new Float32Array(64); // 4x4x4 quantized RGB on background perimeter
    const spatial = new Float32Array(48); // 4x4 opponent color (L, R-G, (R+G)/2-B) excluding subtitles
    const edge = new Float32Array(16); // 4x4 luma gradient energy excluding subtitles
    const spCounts = new Float32Array(16);
    let bgW = 0;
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
        lumBuf[y * width + x] = luma / 255;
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

    for (let y = 0; y < maxY; y += 1) {
      const inTop = y < height * 0.48;
      const sy = Math.min(3, Math.floor((y * 4) / maxY));
      for (let x = 0; x < width; x += 1) {
        const inSide = x < width * 0.20 || x >= width * 0.80;
        const p = (y * width + x) * 3;
        const r = rawBuffer[off + p];
        const g = rawBuffer[off + p + 1];
        const b = rawBuffer[off + p + 2];
        if (inTop || inSide) {
          const w = inTop ? 1.5 : 1.0;
          bgHist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)] += w;
          bgW += w;
        }
        const sx = Math.min(3, Math.floor((x * 4) / width));
        const sc = sy * 4 + sx;
        const rf = r / 255;
        const gf = g / 255;
        const bf = b / 255;
        const lNorm = lumBuf[y * width + x];
        spatial[sc * 3] += lNorm;
        spatial[sc * 3 + 1] += rf - gf;
        spatial[sc * 3 + 2] += (rf + gf) * 0.5 - bf;
        if (x + 1 < width && y + 1 < height) {
          edge[sc] += Math.abs(lumBuf[y * width + x + 1] - lNorm) + Math.abs(lumBuf[(y + 1) * width + x] - lNorm);
        }
        spCounts[sc] += 1;
      }
    }

    for (let k = 0; k < 24; k += 1) hist[k] *= invPixels;
    for (let c = 0; c < 9; c += 1) grid[c] = gridCounts[c] ? (grid[c] / gridCounts[c]) / 255 : 0;
    const invBgW = 1 / Math.max(1e-5, bgW);
    for (let k = 0; k < 64; k += 1) bgHist[k] *= invBgW;
    for (let c = 0; c < 16; c += 1) {
      const cnt = Math.max(1, spCounts[c]);
      spatial[c * 3] /= cnt;
      spatial[c * 3 + 1] /= cnt;
      spatial[c * 3 + 2] /= cnt;
      edge[c] /= cnt;
    }
    frames.push({
      time: i / fps,
      hist,
      grid,
      bgHist,
      spatial,
      edge,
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
 * Shot-graph scene transition detector using background-weighted 3D color histograms,
 * 4x4 opponent spatial layout & edge density, long-range recurrence bridge check,
 * and 1D optimal 2-means boundary refinement.
 */
function detectShotGraphTransitions({ frames = [], rawCuts = [], silences = [], transcriptSegments = [], duration = 0 } = {}) {
  if (!frames.length || !frames[0].bgHist || !rawCuts.length) return [];
  const totalDur = duration || (frames.at(-1)?.time || 0) + 0.5;
  const sortedCuts = [...rawCuts].sort((a, b) => a.time - b.time);
  const boundaries = [0, ...sortedCuts.map((c) => c.time), totalDur];
  const shots = [];
  for (let s = 0; s < boundaries.length - 1; s += 1) {
    const t0 = boundaries[s];
    const t1 = boundaries[s + 1];
    const inner = frames.filter((f) => f.time >= t0 + 0.15 && f.time <= t1 - 0.15);
    const use = inner.length ? inner : frames.filter((f) => f.time >= t0 && f.time <= t1);
    if (!use.length) continue;
    const h = new Float32Array(64);
    const g = new Float32Array(48);
    const e = new Float32Array(16);
    const inv = 1 / use.length;
    for (const f of use) {
      for (let k = 0; k < 64; k += 1) h[k] += f.bgHist[k] * inv;
      for (let k = 0; k < 48; k += 1) g[k] += f.spatial[k] * inv;
      for (let k = 0; k < 16; k += 1) e[k] += f.edge[k] * inv;
    }
    shots.push({
      idx: shots.length,
      start: t0,
      end: t1,
      dur: t1 - t0,
      h,
      g,
      e,
      cutKind: s > 0 ? (sortedCuts[s - 1].kind || 'cut') : 'start',
    });
  }
  if (shots.length < 4) return [];

  const hellinger = (a, b) => {
    let bc = 0;
    for (let k = 0; k < a.length; k += 1) bc += Math.sqrt(Math.max(0, a[k] * b[k]));
    return Math.sqrt(Math.max(0, 1 - Math.min(1, bc)));
  };
  const l1 = (a, b) => {
    let sum = 0;
    for (let k = 0; k < a.length; k += 1) sum += Math.abs(a[k] - b[k]);
    return sum;
  };
  const shotDist = (a, b) =>
    hellinger(a.h, b.h) * 0.55 + (l1(a.g, b.g) / 14) * 0.30 + (l1(a.e, b.e) / 2.2) * 0.15;

  const poolShots = (list) => {
    const h = new Float32Array(64);
    const g = new Float32Array(48);
    const e = new Float32Array(16);
    let totalW = 0;
    for (const s of list) {
      const w = Math.min(6, Math.max(0.8, s.dur));
      totalW += w;
      for (let k = 0; k < 64; k += 1) h[k] += s.h[k] * w;
      for (let k = 0; k < 48; k += 1) g[k] += s.g[k] * w;
      for (let k = 0; k < 16; k += 1) e[k] += s.e[k] * w;
    }
    const invW = 1 / Math.max(1e-5, totalW);
    for (let k = 0; k < 64; k += 1) h[k] *= invW;
    for (let k = 0; k < 48; k += 1) g[k] *= invW;
    for (let k = 0; k < 16; k += 1) e[k] *= invW;
    return { h, g, e };
  };

  const dialoguePauses = [];
  for (let i = 1; i < transcriptSegments.length; i += 1) {
    const gs = transcriptSegments[i - 1].end;
    const ge = transcriptSegments[i].start;
    if (ge > gs) dialoguePauses.push({ start: gs, end: ge, duration: ge - gs });
  }

  const scored = [];
  for (let k = 1; k < shots.length; k += 1) {
    const t = shots[k].start;
    if (t < 4.5 || totalDur - t < 7.5) continue;
    const pre = shots.filter((s, idx) => idx < k && (t - s.end) <= 26);
    const post = shots.filter((s, idx) => idx >= k && (s.start - t) <= 26);
    if (pre.length < 2 || post.length < 2) continue;

    const pPre = poolShots(pre);
    const pPost = poolShots(post);
    const centroidDist = shotDist(pPre, pPost);

    let bridgeMin = Infinity;
    for (const a of pre) {
      for (const b of post) {
        const d = shotDist(a, b);
        if (d < bridgeMin) bridgeMin = d;
      }
    }
    const adj = shotDist(shots[k - 1], shots[k]);

    let preVar = 0;
    for (const a of pre) preVar += shotDist(a, pPre);
    preVar /= pre.length;
    let postVar = 0;
    for (const b of post) postVar += shotDist(b, pPost);
    postVar /= post.length;
    const sepRatio = centroidDist / Math.max(0.08, (preVar + postVar) * 0.5);

    const midSpeech = transcriptSegments.some((seg) => t > seg.start + 0.5 && t < seg.end - 0.5);
    let pauseGap = 0;
    for (const p of dialoguePauses) {
      if (t >= p.start - 1.5 && t <= p.end + 1.5) pauseGap = Math.max(pauseGap, p.duration);
    }
    for (const s of silences) {
      if (s.duration >= 0.6 && t >= s.start - 1.5 && t <= s.end + 1.5) pauseGap = Math.max(pauseGap, s.duration);
    }

    const visual = centroidDist * 0.52 + bridgeMin * 0.33 + adj * 0.15;
    const pauseBonus = pauseGap >= 5.0 ? 0.045 : (pauseGap >= 2.5 ? 0.025 : 0);
    const speechPenalty = midSpeech ? (centroidDist >= 0.28 && bridgeMin >= 0.20 ? 0.02 : 0.08) : 0;
    const total = visual + pauseBonus - speechPenalty;
    scored.push({ k, t, total, centroidDist, bridgeMin, adj, sepRatio, pauseGap, midSpeech, cutKind: shots[k].cutKind });
  }

  // Non-max suppression +-10s
  scored.sort((a, b) => b.total - a.total);
  const peaks = [];
  for (const c of scored) {
    if (peaks.every((e) => Math.abs(e.t - c.t) >= 10.0)) peaks.push(c);
  }

  const accepted = [];
  for (const p of peaks) {
    const isBlack = p.cutKind === 'black';
    const strong = p.bridgeMin >= 0.22 && p.centroidDist >= 0.21 && p.total >= 0.28;
    const corroborated = !p.midSpeech && p.pauseGap >= 4.0 && p.centroidDist >= 0.195 && p.sepRatio >= 1.15 && p.total >= 0.245;
    if (!isBlack && !strong && !corroborated) continue;

    // 1D optimal 2-means boundary refinement within +-3 shots
    const anchorPre = shots.slice(Math.max(0, p.k - 7), Math.max(1, p.k - 2));
    const anchorPost = shots.slice(Math.min(shots.length - 1, p.k + 2), Math.min(shots.length, p.k + 7));
    let bestK = p.k;
    if (anchorPre.length >= 2 && anchorPost.length >= 2) {
      const cPre = poolShots(anchorPre);
      const cPost = poolShots(anchorPost);
      const lo = Math.max(1, p.k - 3);
      const hi = Math.min(shots.length - 1, p.k + 3);
      let bestCost = Infinity;
      for (let cand = lo; cand <= hi; cand += 1) {
        let cost = 0;
        for (let j = lo - 1; j < cand; j += 1) cost += shotDist(shots[j], cPre);
        for (let j = cand; j <= hi; j += 1) cost += shotDist(shots[j], cPost);
        if (cost < bestCost) {
          bestCost = cost;
          bestK = cand;
        }
      }
    }

    const evidenceParts = [
      `镜头图谱换场 · 背景差 ${p.centroidDist.toFixed(2)}`,
      `回溯 ${p.bridgeMin.toFixed(2)}`,
      p.pauseGap >= 2.5 ? `停顿 ${p.pauseGap.toFixed(1)}s` : '',
    ].filter(Boolean);
    accepted.push({
      time: shots[bestK].start,
      total: p.total,
      score: Number(Math.min(100, Math.max(42, p.total * 165)).toFixed(1)),
      novelty: Number(p.centroidDist.toFixed(3)),
      contrast: Number(p.bridgeMin.toFixed(3)),
      sepRatio: Number(p.sepRatio.toFixed(2)),
      pauseGap: Number(p.pauseGap.toFixed(1)),
      kind: shots[bestK].cutKind || 'cut',
      transitionEvidence: evidenceParts.join(' / '),
    });
  }

  // Post-refinement deduplication (6.5s window), keeping higher total score
  accepted.sort((a, b) => a.time - b.time);
  const deduped = [];
  for (const item of accepted) {
    const prev = deduped.at(-1);
    if (prev && item.time - prev.time < 6.5) {
      if (item.total > prev.total) deduped[deduped.length - 1] = item;
    } else {
      deduped.push(item);
    }
  }
  return deduped;
}

/**
 * Fuse exact scdet/black cuts + shot-graph transitions (or legacy novelty peaks for short clips)
 * + white-flash + audio silences + dialogue pauses into high-precision scene transition candidates.
 */
function fuseSceneTransitions({ rawCuts = [], frames = null, noveltyPeaks = [], specialCuts = [], silences = [], transcriptSegments = [], duration = 0 } = {}) {
  const fused = rawCuts.map((cut) => ({ ...cut, novelty: 0, sceneTransition: cut.kind === 'black', transitionEvidence: cut.kind === 'black' ? '黑场转场' : '' }));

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

  const useShotGraph = Array.isArray(frames) && frames.length >= 16 && rawCuts.length >= 4 && Boolean(frames[0]?.bgHist);
  if (useShotGraph) {
    const graphTransitions = detectShotGraphTransitions({ frames, rawCuts, silences, transcriptSegments, duration });
    for (const tr of graphTransitions) {
      const target = fused.find((c) => Math.abs(c.time - tr.time) <= 0.5);
      if (target) {
        target.sceneTransition = true;
        target.score = Math.max(target.score, tr.score);
        target.novelty = Math.max(target.novelty || 0, tr.novelty);
        target.contrast = tr.contrast;
        target.sepRatio = tr.sepRatio;
        target.transitionEvidence = target.transitionEvidence
          ? `${target.transitionEvidence}；${tr.transitionEvidence}`
          : tr.transitionEvidence;
      } else {
        fused.push({
          time: tr.time,
          score: tr.score,
          kind: tr.kind,
          novelty: tr.novelty,
          contrast: tr.contrast,
          sepRatio: tr.sepRatio,
          sceneTransition: true,
          transitionEvidence: tr.transitionEvidence,
        });
      }
    }

    for (const cut of fused) {
      if (cut.sceneTransition) continue;
      if (cut.kind === 'black' || cut.kind === 'white-flash') {
        cut.sceneTransition = true;
        continue;
      }
      const nearEdge = cut.time < 4.5 || (duration > 0 && duration - cut.time < 7.5);
      if (cut.score >= 60 && nearEdge) {
        cut.sceneTransition = true;
        cut.transitionEvidence = `边缘强切变 (${cut.score.toFixed(1)})`;
      } else if (cut.score >= 30) {
        cut.suppressedShotCut = true;
        cut.score = Math.min(cut.score, 26);
      }
    }
  } else {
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

    // Merge novelty peaks and snap each peak to the strongest exact scdet frame within +-1.25s
    for (const peak of noveltyPeaks) {
      const pause = hasPauseNear(peak.time, 1.8);
      const strongVisual = peak.novelty >= 0.38 && peak.contrast >= 0.22;
      const corroborated = peak.novelty >= 0.34 && peak.contrast >= 0.18 && Boolean(pause);
      const isTransition = strongVisual || corroborated;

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
          cut.sceneTransition = true;
          cut.transitionEvidence = `极强画面切变 (${cut.score.toFixed(1)})`;
        } else {
          cut.suppressedShotCut = true;
          cut.score = Math.min(cut.score, 26);
        }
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
      '-vf', 'fps=2,scale=36:64',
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
  const { frames, noveltyPeaks, specialCuts } = analyzeVisualFrames(frameRes.stdout, { width: 36, height: 64, fps: 2, duration });
  const silences = parseSilences(silRes.stderr);
  const cuts = fuseSceneTransitions({ rawCuts, frames, noveltyPeaks, specialCuts, silences, transcriptSegments, duration });

  return {
    cuts,
    frames,
    silences,
    summarizeRange: (start, end) => summarizeVisualRange(frames, start, end),
  };
}

const SCENE_DETECTOR_VERSION = 2;

function isTrueSceneTransition(cut) {
  if (!cut) return false;
  if (typeof cut.sceneTransition === 'boolean') {
    return cut.sceneTransition || cut.kind === 'black';
  }
  return Boolean(
    cut.required
    || (Number(cut.score) || 0) >= 30
    || cut.kind === 'black'
    || cut.kind === 'white-flash'
    || cut.kind === 'dissolve'
  );
}

module.exports = {
  SCENE_DETECTOR_VERSION,
  isTrueSceneTransition,
  parseSceneCandidates,
  analyzeVisualFrames,
  summarizeVisualRange,
  parseSilences,
  detectShotGraphTransitions,
  fuseSceneTransitions,
  detectMultiModalScenes,
};
