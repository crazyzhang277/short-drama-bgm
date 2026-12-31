'use strict';

const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');

const DEFAULT_TRANSITION_FADE_SECONDS = 1;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatNumber(value) {
  return Number(value.toFixed(3)).toString();
}

function clipIntervals(intervals, start, end) {
  return intervals
    .map((interval) => ({ start: Math.max(start, interval.start), end: Math.min(end, interval.end) }))
    .filter((interval) => interval.end > interval.start);
}

/**
 * Windows-safe atomic rename with exponential backoff for transient EPERM/EBUSY/EACCES
 * caused by Defender, Explorer media thumbnailers, or player preview locks.
 */
async function safeRename(src, dst, { retries = 6, baseDelayMs = 120 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === retries) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * Math.min(10, 2 ** attempt)));
    }
  }
  throw lastError;
}

/**
 * Measure original video's integrated dialogue loudness (EBU R128 LUFS).
 */
async function measureDialogueLoudness(videoPath, ffmpeg = 'ffmpeg', signal) {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, [
      '-hide_banner', '-nostats', '-i', videoPath, '-vn',
      '-af', 'ebur128=framelog=quiet', '-f', 'null', '-',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], ...(signal ? { signal } : {}) });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      const iMatch = stderr.match(/I:\s*(-?[\d.]+)\s*LUFS/);
      const lraMatch = stderr.match(/LRA:\s*(-?[\d.]+)\s*LU/);
      const integrated = iMatch ? Number(iMatch[1]) : NaN;
      const lra = lraMatch ? Number(lraMatch[1]) : NaN;
      if (!Number.isFinite(integrated) || integrated < -60 || integrated > 0) return resolve(null);
      resolve({ integratedLufs: integrated, lra: Number.isFinite(lra) ? lra : null });
    });
  });
}

function computeAdaptiveBgmLufs(dialogueLufs, { hasDialogue = true, intensity = 2, speechRatio = 0.5, legacyFixed = false } = {}) {
  if (!hasDialogue) return -18;
  if (legacyFixed || !Number.isFinite(dialogueLufs)) return -28;
  // Anchor BGM relative to actual dialogue loudness (~11.5 dB below speech baseline)
  let target = clamp(dialogueLufs - 11.5, -28, -17);
  if (intensity >= 3) target += 1.6;
  else if (intensity <= 1) target -= 1.4;
  if (speechRatio < 0.25) target += 1.4;
  return Number(clamp(target, -28, -16).toFixed(1));
}

/**
 * Merge speech intervals with hold-time gap bridging (prevents rapid ducking pumping between clauses).
 */
function mergeDuckIntervals(segments, duration, { padding = 0.12, holdSeconds = 0.5 } = {}) {
  const intervals = (segments || [])
    .map((segment) => ({ start: clamp(segment.start - padding, 0, duration), end: clamp(segment.end + padding, 0, duration) }))
    .filter((segment) => segment.end > segment.start)
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const interval of intervals) {
    const previous = merged[merged.length - 1];
    if (!previous || interval.start > previous.end + holdSeconds) merged.push({ ...interval });
    else previous.end = Math.max(previous.end, interval.end);
  }
  return merged;
}

/**
 * Asymmetric smooth ducking expression: fast attack (0.08s) when speech starts,
 * smooth natural release (0.42s) after speech finishes.
 */
function buildAsymmetricDuckExpression(intervals, duckDb, { attack = 0.08, release = 0.22 } = {}) {
  const duckVolume = formatNumber(Math.pow(10, duckDb / 20));
  return intervals.reduceRight((next, interval, index) => {
    const span = Math.max(0.002, interval.end - interval.start);
    const atk = Math.min(attack, span * 0.35);
    const nextStart = intervals[index + 1]?.start ?? Infinity;
    // Start smooth 220ms release at tail padding (end - 0.04s) so recovery finishes cleanly right after speech
    const holdEndVal = Math.max(interval.start + atk, interval.end - 0.04);
    const releaseEnd = Math.min(nextStart, holdEndVal + release);
    const relSpan = Math.max(0.001, releaseEnd - holdEndVal);
    const start = formatNumber(interval.start);
    const downEnd = formatNumber(Math.min(interval.end, interval.start + atk));
    const holdEnd = formatNumber(holdEndVal);
    const relEnd = formatNumber(releaseEnd);
    const current = 'if(lt(t,' + downEnd + '),1-(1-' + duckVolume + ')*(t-' + start + ')/' + formatNumber(Math.max(0.001, atk)) +
      ',if(lt(t,' + holdEnd + '),' + duckVolume +
      ',if(lt(t,' + relEnd + '),' + duckVolume + '+(1-' + duckVolume + ')*(t-' + holdEnd + ')/' + formatNumber(relSpan) + ',1)))';
    return 'if(between(t,' + start + ',' + relEnd + '),' + current + ',' + next + ')';
  }, '1');
}

function transitionFadeSeconds(options) {
  const requested = Number(options?.transitionFadeDuration);
  return Number.isFinite(requested) ? Math.max(0, requested) : DEFAULT_TRANSITION_FADE_SECONDS;
}

function buildProMultiTrackFilter(segments, duration, options, intervals, hasDialogue = true, dialogueLufs = null) {
  const shortest = Math.min(...segments.map((segment) => segment.end - segment.start));
  const crossfade = segments.length > 1 && options.transitionFadeEnabled !== false
    ? Math.min(transitionFadeSeconds(options), shortest / 2)
    : 0;
  const adaptive = options.adaptiveLoudness !== false && Number.isFinite(dialogueLufs);
  const useEq = Boolean(hasDialogue && options.speechPocketEq !== false && adaptive);
  const attack = adaptive ? 0.08 : 0.12;
  const release = adaptive ? 0.22 : 0.12;

  const graph = [];
  segments.forEach((segment, index) => {
    const renderStart = index === 0 ? 0 : Math.max(0, segment.start - crossfade / 2);
    const renderEnd = index === segments.length - 1 ? duration : Math.min(duration, segment.end + crossfade / 2);
    const renderDuration = renderEnd - renderStart;
    const localIntervals = clipIntervals(intervals, renderStart, renderEnd)
      .map((interval) => ({ start: interval.start - renderStart, end: interval.end - renderStart }));
    const cueIn = Math.max(0, Number(segment.cueIn) || 0);
    const filters = [
      'atrim=start=' + formatNumber(cueIn) + ':duration=' + formatNumber(renderDuration),
      'asetpts=PTS-STARTPTS',
      'aresample=48000',
      'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo',
    ];
    if (useEq) {
      // Gentle Speech Pocket EQ: clear sub-rumble + carve 3dB pocket at 1.8kHz for crisp dialogue
      filters.push('highpass=f=45');
      filters.push('equalizer=f=1800:width_type=q:w=1.0:g=-3');
    }
    const targetLufs = segment.targetLufs ?? computeAdaptiveBgmLufs(dialogueLufs, {
      hasDialogue,
      intensity: segment.intensity || 2,
      speechRatio: segment.speechRatio ?? 0.5,
      legacyFixed: !adaptive,
    });
    const fadeIn = index === 0 ? clamp(Number(options.fadeIn) || 0, 0, renderDuration) : Math.min(crossfade, renderDuration);
    const requestedFadeOut = segment.cliffhangerTail ? Math.min(Number(options.fadeOut) || 2, 0.7) : (Number(options.fadeOut) || 0);
    const fadeOut = index === segments.length - 1 ? clamp(requestedFadeOut, 0, renderDuration) : Math.min(crossfade, renderDuration);
    const bgmVolumeDb = Number.isFinite(Number(options.bgmVolumeDb)) ? clamp(Number(options.bgmVolumeDb), -24, 6) : 0;
    filters.push('loudnorm=I=' + formatNumber(targetLufs) + ':TP=-1.5:LRA=11:print_format=none');
    filters.push('aresample=48000');
    filters.push('aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo');
    filters.push('asetnsamples=n=480:p=0');
    filters.push('asetpts=N/SR/TB');
    if (bgmVolumeDb !== 0) {
      filters.push('volume=' + formatNumber(bgmVolumeDb) + 'dB');
    }
    if (options.autoDuck && localIntervals.length && options.duckDb < 0) {
      filters.push("volume=volume='" + buildAsymmetricDuckExpression(localIntervals, options.duckDb, { attack, release }) + "':eval=frame");
    }
    if (fadeIn > 0) filters.push('afade=t=in:st=0:d=' + formatNumber(fadeIn));
    if (fadeOut > 0) filters.push('afade=t=out:st=' + formatNumber(Math.max(0, renderDuration - fadeOut)) + ':d=' + formatNumber(fadeOut));
    if (renderStart > 0) filters.push('adelay=' + Math.round(renderStart * 1000) + ':all=1');
    graph.push('[' + index + ':a]' + filters.join(',') + '[seg' + index + ']');
  });
  graph.push(segments.map((_, index) => '[seg' + index + ']').join('') +
    'amix=inputs=' + segments.length + ':duration=longest:dropout_transition=0:normalize=0,' +
    'atrim=start=0:duration=' + formatNumber(duration) + ',asetpts=PTS-STARTPTS,alimiter=limit=0.891:level=0:latency=1,' +
    'aresample=48000,asetpts=N/SR/TB[aout]');
  return graph.join(';');
}

function buildSafeFinalMixFilter(hasOriginalAudio) {
  const stereo = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const limiter = 'alimiter=limit=0.944:attack=5:release=60:level=0:latency=1';
  if (!hasOriginalAudio) return '[1:a:0]' + stereo + ',' + limiter + '[aout]';
  return '[0:a:0]' + stereo + '[dialogue];[1:a:0]' + stereo + '[bgm];' +
    '[dialogue][bgm]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,' + limiter + '[aout]';
}

module.exports = {
  safeRename,
  measureDialogueLoudness,
  computeAdaptiveBgmLufs,
  mergeDuckIntervals,
  buildAsymmetricDuckExpression,
  buildProMultiTrackFilter,
  buildSafeFinalMixFilter,
};
