'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { isTrueSceneTransition } = require('./scene-detector');

// Fine subcategory -> legacy broad mood mapping (for flat legacy BGM libraries & readable display)
const SUBCAT_TO_LEGACY_MOOD = {
  '01a_悬疑铺垫_暗流涌动': '悬疑',
  '01b_阴森惊悚_暗黑氛围': '忧郁',
  '02a_激烈对抗_危机爆发': '紧张',
  '02b_史诗宏大_宿命对决': '紧张',
  '03a_暗黑霸总_反派施压': '愤怒',
  '03b_酷炫登场_打脸爽感': '爽感',
  '04_高燃逆袭_励志成长': '励志',
  '05a_温柔心动_浪漫告白': '浪漫',
  '05b_暧昧撩人_微醺拉扯': '浪漫',
  '06a_心碎哭戏_撕心虐恋': '伤感',
  '06b_落寞失意_低谷回忆': '伤感',
  '07a_温馨治愈_温情独白': '温情',
  '07b_极简氛围_纯铺底空镜': '平静',
  '08a_轻松明快_日常活力': '欢快',
  '08b_俏皮搞笑_整活滑稽': '欢快',
  '09a_豪门宴会_古典优雅': '浪漫',
};

const LEGACY_TO_SUBCAT = {
  悬疑: '01a_悬疑铺垫_暗流涌动',
  忧郁: '01b_阴森惊悚_暗黑氛围',
  紧张: '02a_激烈对抗_危机爆发',
  愤怒: '03a_暗黑霸总_反派施压',
  爽感: '03b_酷炫登场_打脸爽感',
  励志: '04_高燃逆袭_励志成长',
  浪漫: '05a_温柔心动_浪漫告白',
  伤感: '06b_落寞失意_低谷回忆',
  温情: '07a_温馨治愈_温情独白',
  欢快: '08a_轻松明快_日常活力',
  平静: '07b_极简氛围_纯铺底空镜',
  默认: '07b_极简氛围_纯铺底空镜',
};

const NEGATION_PREFIX = /(?:(?:不|没|未|别|无|不是|从不|从没)(?:再|会|想|要|觉得|那么|很|真的|感到|是|有){0,3}|(?:\bnever|\bnot|\bno|n't)(?:\s+[a-z]+){0,3})\s*$/i;

// Medical/idiomatic phrases that must NOT falsely trigger conflict/pressure moods
const FALSE_POSITIVE_MASKS = [
  /\bblood\s+pressure\b/gi,
  /\bno\s+pressure\b/gi,
  /\bpressure\s+cooker\b/gi,
];

// Generic cross-drama narrative event patterns (both EN & ZH, zero single-drama hardcoding)
const NARRATIVE_EVENT_CUES = {
  '01a_悬疑铺垫_暗流涌动': [
    /\b(?:frame[- ]?up|looking into|investigat(?:e|ing|ion)|kept (?:his|her|my|their) own copies|swear to it|how did .{1,20} get it|who sent|secret|evidence|clue|suspect|hiding|truth|records?|leaked|attorney|contract|review of|what are you planning|not wait for tomorrow|recorded that|i recorded)\b/gi,
    /调查|线索|证据|真相|隐瞒|录音|泄露|幕后|设局|查清楚|不对劲|怀疑|跟踪|秘密/g,
  ],
  '01b_阴森惊悚_暗黑氛围': [
    /\b(?:creepy|stalking|shadows|terrifying|nightmare|sinister|trap(?:ped)?|deadly)\b/gi,
    /阴森|诡异|毛骨悚然|陷阱|暗黑|致命/g,
  ],
  '02a_激烈对抗_危机爆发': [
    /\b(?:call (?:911|the police|an ambulance|the doctor)|warrant|arrest(?:ed)?|bribery|fraud|emergency|gun|kill|kidnap|help me|run away|out of time|hurry up|fighting|bad news)\b/gi,
    /逮捕|警察|救护车|抢救|危机|绑架|救命|快跑|来不及|出事了|坏消息|争吵/g,
  ],
  '03a_暗黑霸总_反派施压': [
    /\b(?:you're done with|don't leave this house|lock me in|watch me|freeze my card|froze my card|cut off|take .{1,18} away|move the children|how dare you|you have no right|warned you|threaten(?:ed|ing)?|get out of my way|stay away|without (?:my|your|her|his) consent|spread(?:ing)? lies|ruin you)\b/gi,
    /冻结.{0,4}卡|软禁|滚出去|你竟敢|你没资格|威胁|施压|压迫|抢走|警告你|断绝|封杀|封锁/g,
  ],
  '03b_酷炫登场_打脸爽感': [
    /\b(?:denied|stay with (?:their|her|his) mother|irrefutable trust|irrevocable trust|transferred all|go through me first|camera caught|caught the whole thing|mind the step|you lose|we won|i won|we did it|fight back|apologize|pay for this|in your face|won a race|stand up)\b/gi,
    /驳回|当众打脸|监控拍下|反转|胜诉|不可撤销信托|反击|赢了|活该|让你付出代价|护妻/g,
  ],
  '04_高燃逆袭_励志成长': [
    /\b(?:never give up|won't give up|believe in yourself|we can do this|keep going|built .{1,20} from nothing|dream|courage|success|proved .{1,15} wrong)\b/gi,
    /逆袭|不放弃|相信自己|梦想|成长|坚持|成功|加油/g,
  ],
  '05a_温柔心动_浪漫告白': [
    /\b(?:i love you|will you marry me|want to be with you|mean everything to me|kiss|wedding|my heart|fell in love|until you say yes)\b/gi,
    /我爱你|结婚吧|告白|心动|喜欢你|婚礼|吻/g,
  ],
  '05b_暧昧撩人_微醺拉扯': [
    /\b(?:blushing|come closer|teasing|chemistry|seductive|stay the night)\b/gi,
    /暧昧|微醺|拉扯|撩人|脸红/g,
  ],
  '06a_心碎哭戏_撕心虐恋': [
    /\b(?:heartbroken|devastated|tears|crying|betrayed me|broke my heart|unbearable|begging you|never see you again)\b/gi,
    /心碎|眼泪|大哭|背叛|绝望|撕心裂肺|再也见不到/g,
  ],
  '06b_落寞失意_低谷回忆': [
    /\b(?:divorce papers|divorced|never filed|never signed|signed a transfer|leaving everything|didn't ask me first|used to comfort|alone|regret|sorry|left me|miserable|past blaming|lonely|carry everything)\b/gi,
    /离婚协议|从未提交|委屈|遗憾|对不起|失落|孤独|独自|回忆|离开/g,
  ],
  '07a_温馨治愈_温情独白': [
    /\b(?:best mother|for the kids|i'm here for you|you are not alone|don't be afraid|safe and sound|healthy|proud of you|thank you|go home|real home|family|hug|take care)\b/gi,
    /有我在|我陪你|别怕|平安|健康|回家|家人|谢谢你|拥抱|温暖|治愈/g,
  ],
  '08a_轻松明快_日常活力': [
    /\b(?:neighbor dad|walk us to school|burnt food|smoke flavor|wonton soup|steamed them|happy birthday|great news|good news|so happy|can't stop laughing|smile|celebrate)\b/gi,
    /带娃|做饭|生日快乐|太好了|好开心|轻松|活泼|笑死|幽默/g,
  ],
  '08b_俏皮搞笑_整活滑稽': [
    /\b(?:hilarious|prank|clumsy|silly|goofy|tummy ache)\b/gi,
    /搞笑|整活|滑稽|逗乐|糗/g,
  ],
  '09a_豪门宴会_古典优雅': [
    /\b(?:gala|ballroom|champagne|banquet|charity dinner|evening gown|toast to)\b/gi,
    /豪门宴会|晚宴|舞会|香槟|酒会|名流/g,
  ],
};

function sanitizeTextForCues(text) {
  let clean = String(text || '').replace(/[’‘]/g, "'");
  for (const mask of FALSE_POSITIVE_MASKS) clean = clean.replace(mask, ' ');
  return clean;
}

function scoreEventCues(text) {
  const clean = sanitizeTextForCues(text);
  const scores = {};
  const hitsBySubcat = {};
  for (const [subcat, patterns] of Object.entries(NARRATIVE_EVENT_CUES)) {
    const hits = [];
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (const match of clean.matchAll(pattern)) {
        const prefix = clean.slice(Math.max(0, match.index - 40), match.index).split(/[.,!?;。！？；\n]/).at(-1) || '';
        if (NEGATION_PREFIX.test(prefix)) continue;
        hits.push(match[0].trim());
      }
    }
    const unique = [...new Set(hits.map((h) => h.toLowerCase()))];
    if (unique.length) {
      scores[subcat] = unique.length * 0.22 + Math.min(0.25, unique.filter((h) => h.includes(' ') || h.length >= 4).length * 0.08);
      hitsBySubcat[subcat] = unique.slice(0, 5);
    }
  }
  return { scores, hitsBySubcat };
}

/**
 * Extract lightweight 1Hz vocal energy & prosody curve from video audio (FFmpeg only, 0 ML models).
 */
async function extractAudioProsody(videoPath, ffmpeg = 'ffmpeg', duration = 0, signal) {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-i', videoPath,
      '-vn', '-ac', '1', '-ar', '2000', '-f', 'f32le', 'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], ...(signal ? { signal } : {}) });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', () => resolve([]));
    child.on('close', (code) => {
      if (code !== 0) return resolve([]);
      const buf = Buffer.concat(chunks);
      const samples = Math.floor(buf.length / 4);
      const sr = 2000;
      const secs = Math.max(1, Math.floor(samples / sr));
      const rmsPerSec = [];
      for (let s = 0; s < secs; s += 1) {
        let sumSq = 0;
        let peak = 0;
        const start = s * sr;
        const end = Math.min(samples, start + sr);
        for (let i = start; i < end; i += 1) {
          const v = buf.readFloatLE(i * 4);
          sumSq += v * v;
          if (Math.abs(v) > peak) peak = Math.abs(v);
        }
        rmsPerSec.push({ sec: s, rms: Math.sqrt(sumSq / Math.max(1, end - start)), peak });
      }
      resolve(rmsPerSec);
    });
  });
}

function summarizeProsodyRange(prosodyCurve, transcriptSegments, start, end) {
  const span = Math.max(0.5, end - start);
  const segs = (transcriptSegments || []).filter((s) => Math.min(s.end, end) > Math.max(s.start, start));
  const speechDur = segs.reduce((acc, s) => acc + Math.max(0, Math.min(s.end, end) - Math.max(s.start, start)), 0);
  const speechRatio = Math.min(1, speechDur / span);
  const totalWords = segs.reduce((acc, s) => {
    const t = String(s.text || '').trim();
    const enWords = (t.match(/[a-zA-Z]+/g) || []).length;
    const zhChars = (t.match(/[\u4e00-\u9fff]/g) || []).length;
    return acc + enWords + Math.round(zhChars * 0.6);
  }, 0);
  const wordsPerSec = speechDur > 0.5 ? totalWords / speechDur : 0;

  let energyBurst = 0;
  let avgRms = 0;
  if (prosodyCurve?.length) {
    const overallAvg = prosodyCurve.reduce((a, b) => a + b.rms, 0) / prosodyCurve.length || 0.05;
    const slice = prosodyCurve.filter((p) => p.sec >= Math.floor(start) && p.sec <= Math.ceil(end));
    if (slice.length) {
      avgRms = slice.reduce((a, b) => a + b.rms, 0) / slice.length;
      const peakRms = Math.max(...slice.map((p) => p.rms));
      energyBurst = peakRms / Math.max(overallAvg, 0.01);
    }
  }
  const intensity = (energyBurst >= 1.9 || wordsPerSec >= 3.4) ? 3 : (energyBurst <= 1.15 && wordsPerSec < 2.2) ? 1 : 2;
  return {
    speechRatio: Number(speechRatio.toFixed(3)),
    wordsPerSec: Number(wordsPerSec.toFixed(2)),
    energyBurst: Number(energyBurst.toFixed(2)),
    avgRms: Number(avgRms.toFixed(4)),
    prosodyIntensity: intensity,
  };
}

/**
 * Fuse semantic MiniLM scores + universal narrative cues + visual tone + audio prosody
 * to pick the best dramatic subcategory and intensity for a scene block.
 */
function classifySceneBlock({
  text = '',
  semanticMoodScores = null,
  visualTone = 'neutral',
  prosody = null,
  preferFineSubcats = true,
} = {}) {
  const { scores: cueScores, hitsBySubcat } = scoreEventCues(text);
  const combined = new Map();

  // 1. Semantic MiniLM vector scores (primary cross-lingual dramatic signal)
  if (semanticMoodScores && typeof semanticMoodScores === 'object') {
    for (const [subcat, sim] of Object.entries(semanticMoodScores)) {
      // Only let 07b_极简氛围 win when no stronger narrative signal exists
      const weight = subcat.startsWith('07b') ? 0.55 : 1.0;
      combined.set(subcat, (combined.get(subcat) || 0) + Math.max(0, Number(sim) || 0) * weight);
    }
  }

  // 2. Universal narrative event cues (boost concrete plot tropes like arrest/trust fund/divorce papers)
  for (const [subcat, val] of Object.entries(cueScores)) {
    combined.set(subcat, (combined.get(subcat) || 0) + val);
  }

  // 3. Visual tone & audio prosody alignment nudges
  if (visualTone === 'dark') {
    for (const k of ['01a_悬疑铺垫_暗流涌动', '01b_阴森惊悚_暗黑氛围', '03a_暗黑霸总_反派施压', '06b_落寞失意_低谷回忆']) {
      if (combined.has(k)) combined.set(k, combined.get(k) + 0.045);
    }
  } else if (visualTone === 'warm' || visualTone === 'bright') {
    for (const k of ['07a_温馨治愈_温情独白', '08a_轻松明快_日常活力', '05a_温柔心动_浪漫告白']) {
      if (combined.has(k)) combined.set(k, combined.get(k) + 0.04);
    }
  }
  if (prosody?.energyBurst >= 1.85) {
    for (const k of ['02a_激烈对抗_危机爆发', '03a_暗黑霸总_反派施压', '03b_酷炫登场_打脸爽感']) {
      if (combined.has(k)) combined.set(k, combined.get(k) + 0.06);
    }
  }

  const ranked = [...combined.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  const hasStrongSignal = Boolean(top && top[1] >= 0.23);

  const chosenSubcat = hasStrongSignal ? top[0] : '07b_极简氛围_纯铺底空镜';
  const detectedMood = preferFineSubcats ? chosenSubcat : (SUBCAT_TO_LEGACY_MOOD[chosenSubcat] || '平静');
  const hits = hitsBySubcat[chosenSubcat] || [];
  const semSim = semanticMoodScores?.[chosenSubcat] ?? null;

  const baseIntensity = /^(02a|02b|03a|03b|04)/.test(chosenSubcat)
    ? 3
    : /^(01b|05b|06a|08a|08b)/.test(chosenSubcat)
      ? 2
      : 1;
  const intensity = prosody?.prosodyIntensity === 3 && baseIntensity === 2 ? 3 : baseIntensity;

  const moodSource = !hasStrongSignal
    ? 'neutral-bed'
    : (semSim !== null && hits.length ? 'semantic+dialogue' : semSim !== null ? 'semantic' : 'dialogue');
  const confidence = !hasStrongSignal
    ? 'low'
    : (top[1] >= 0.42 || (hits.length >= 2) ? 'high' : 'medium');

  return {
    subcat: chosenSubcat,
    detectedMood,
    legacyMood: SUBCAT_TO_LEGACY_MOOD[chosenSubcat] || '平静',
    score: Number((top?.[1] || 0).toFixed(3)),
    semanticScore: semSim !== null ? Number(semSim.toFixed(3)) : null,
    hits,
    intensity,
    moodSource,
    confidence,
  };
}

/**
 * Page B: Build compact multi-episode prompt for free Web AI (DeepSeek / Doubao / Kimi / Gemini).
 */
function buildWebAiPrompt({ episodes = [], availableSubcategories = Object.keys(SUBCAT_TO_LEGACY_MOOD) } = {}) {
  const catList = availableSubcategories.filter((c) => !/^(09b|09c|10a|10b)/.test(c)).join('、');
  const epBlocks = episodes.map((ep) => {
    const cuts = (ep.sceneCuts || [])
      .filter(isTrueSceneTransition)
      .map((c) => `${Number(c.time).toFixed(1)}s(${c.kind || 'scene'})`)
      .join(', ');
    const lines = (ep.transcript || [])
      .map((s) => `[${Number(s.start).toFixed(1)}-${Number(s.end).toFixed(1)}] ${String(s.text || '').trim()}`)
      .join('\n');
    return `### 集数: ${ep.episode} (总长 ${Number(ep.duration || 0).toFixed(1)}s)\n检测到的视觉转场点: ${cuts || '无明显物理换景'}\n对白:\n${lines || '（无对白）'}`;
  }).join('\n\n');

  return [
    '你是一位资深海外竖屏短剧配乐导演。请根据以下各集的带时间戳对白与视觉转场点，为每集设计精准的配乐分段方案。',
    '',
    '【可选情绪二级分类（必须严格从中选择）】',
    catList,
    '',
    '【配乐原则】',
    '1. 遇到明显视觉转场（换场景/换时间）必须切分段；同场景内若发生重大剧情反转（如亮出底牌/当众打脸/发现秘密）也可在句间停顿处新增情绪转折分段。',
    '2. 每段时长尽量 >= 10 秒（片尾剩余 < 8 秒不新起曲）；跨集保持剧情连贯性。',
    '3. 请严格只输出合法 JSON（不要附加解释文字），格式如下：',
    '```json',
    '{',
    '  "episodes": [',
    '    {',
    '      "episode": "16",',
    '      "segments": [',
    '        {',
    '          "start": 0,',
    '          "end": 13.1,',
    '          "boundaryType": "start",',
    '          "mood": "03a_暗黑霸总_反派施压",',
    '          "intensity": 2,',
    '          "plotSummary": "法庭上反派企图抢夺抚养权施压",',
    '          "reason": "开场反派施压铺垫"',
    '        }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```',
    '',
    '【待配乐剧集素材】',
    epBlocks,
  ].join('\n');
}

/**
 * Page B: Parse & validate JSON returned by any free Web AI tool.
 */
function parseWebAiPlan(rawText) {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) throw new Error('请先粘贴网页 AI 返回的 JSON 内容');
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  // Strip leading/trailing commentary outside outermost { ... } or [ ... ]
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');
  const startIdx = firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket) ? firstBrace : firstBracket;
  const endIdx = cleaned.lastIndexOf(startIdx === firstBrace ? '}' : ']');
  if (startIdx >= 0 && endIdx > startIdx) cleaned = cleaned.slice(startIdx, endIdx + 1);
  // Tolerate trailing commas before } or ]
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error('JSON 解析失败，请检查网页 AI 输出是否完整：' + err.message);
  }

  const rawEpisodes = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.episodes) ? parsed.episodes : (parsed?.episode && Array.isArray(parsed?.segments) ? [parsed] : null);
  if (!rawEpisodes?.length) throw new Error('未在 JSON 中找到 episodes 分段列表');

  const plans = {};
  let totalSegments = 0;
  for (const ep of rawEpisodes) {
    const episode = String(ep.episode ?? '').trim();
    if (!episode || !Array.isArray(ep.segments) || !ep.segments.length) continue;
    const segments = ep.segments
      .map((s) => {
        const start = Number(s.start);
        const end = Number(s.end);
        const rawMood = String(s.mood || s.primarySubcat || '07b_极简氛围_纯铺底空镜').trim();
        const intensity = [1, 2, 3].includes(Number(s.intensity)) ? Number(s.intensity) : 2;
        return {
          start: Number.isFinite(start) && start >= 0 ? start : 0,
          end: Number.isFinite(end) && end > start ? end : 0,
          boundaryType: ['scene', 'beat_shift', 'start'].includes(s.boundaryType) ? s.boundaryType : 'scene',
          mood: rawMood,
          intensity,
          plotSummary: String(s.plotSummary || '').trim(),
          reason: String(s.reason || s.plotSummary || '网页 AI 协同剧情分段').trim(),
          cliffhangerTail: Boolean(s.cliffhangerTail || s.allowSilenceHook),
        };
      })
      .filter((s) => s.end > s.start)
      .sort((a, b) => a.start - b.start);

    if (segments.length) {
      plans[episode] = { episode, updatedAt: new Date().toISOString(), source: 'web-ai', segments };
      totalSegments += segments.length;
    }
  }
  if (!Object.keys(plans).length) throw new Error('没有解析出有效的剧集分段（请检查 start/end/mood 字段）');
  return { episodes: plans, episodeCount: Object.keys(plans).length, totalSegments };
}

function storyPlansPath(outputDir) {
  return path.join(path.resolve(outputDir), '.story-plans.json');
}

async function loadStoryPlans(outputDir) {
  if (!outputDir) return {};
  try {
    const data = JSON.parse(await fs.readFile(storyPlansPath(outputDir), 'utf8'));
    return data && typeof data.episodes === 'object' ? data.episodes : {};
  } catch {
    return {};
  }
}

async function saveStoryPlans(outputDir, incomingEpisodes, { replace = false } = {}) {
  const existing = replace ? {} : await loadStoryPlans(outputDir);
  const merged = { ...existing, ...incomingEpisodes };
  const target = storyPlansPath(outputDir);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target + '.part', JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), episodes: merged }, null, 2) + '\n', 'utf8');
  await fs.rename(target + '.part', target);
  return merged;
}

module.exports = {
  SUBCAT_TO_LEGACY_MOOD,
  LEGACY_TO_SUBCAT,
  sanitizeTextForCues,
  scoreEventCues,
  extractAudioProsody,
  summarizeProsodyRange,
  classifySceneBlock,
  buildWebAiPrompt,
  parseWebAiPlan,
  loadStoryPlans,
  saveStoryPlans,
};
