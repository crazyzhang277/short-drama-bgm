'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus']);
const DEFAULT_MOOD = '默认';

// Ordered subcategory preferences for both legacy moods and fine-grained short-drama categories.
const MOOD_ALIAS_MAP = {
  '01a_悬疑铺垫_暗流涌动': ['01a', '悬疑铺垫', '暗流涌动', '悬疑', '忧郁', '阴暗', '神秘'],
  '01b_阴森惊悚_暗黑氛围': ['01b', '阴森惊悚', '暗黑氛围', '惊悚', '悬疑', '阴暗'],
  '02a_激烈对抗_危机爆发': ['02a', '激烈对抗', '危机爆发', '紧张', '冲突', '激烈'],
  '02b_史诗宏大_宿命对决': ['02b', '史诗宏大', '宿命对决', '史诗', '紧张', '冲突'],
  '03a_暗黑霸总_反派施压': ['03a', '暗黑霸总', '反派施压', '愤怒', '压迫', '反派'],
  '03b_酷炫登场_打脸爽感': ['03b', '酷炫登场', '打脸爽感', '爽感', '打脸', '酷感', '放克'],
  '04_高燃逆袭_励志成长': ['04', '高燃逆袭', '励志成长', '励志', '逆袭', '成长', '希望'],
  '05a_温柔心动_浪漫告白': ['05a', '温柔心动', '浪漫告白', '浪漫', '甜宠', '心动', '爱情'],
  '05b_暧昧撩人_微醺拉扯': ['05b', '暧昧撩人', '微醺拉扯', '暧昧', '拉扯', '浪漫'],
  '06a_心碎哭戏_撕心虐恋': ['06a', '心碎哭戏', '撕心虐恋', '虐恋', '伤感', '悲伤', '悲情'],
  '06b_落寞失意_低谷回忆': ['06b', '落寞失意', '低谷回忆', '失落', '伤感', '悲伤', '忧郁'],
  '07a_温馨治愈_温情独白': ['07a', '温馨治愈', '温情独白', '温情', '治愈', '陪伴', '温柔'],
  '07b_极简氛围_纯铺底空镜': ['07b', '极简氛围', '纯铺底空镜', '平静', '默认', 'default', '铺底'],
  '08a_轻松明快_日常活力': ['08a', '轻松明快', '日常活力', '欢快', '轻松', '活泼', '日常'],
  '08b_俏皮搞笑_整活滑稽': ['08b', '俏皮搞笑', '整活滑稽', '搞笑', '轻喜', '俏皮', '欢快'],
  '09a_豪门宴会_古典优雅': ['09a', '豪门宴会', '古典优雅', '宴会', '晚宴', '古典'],
  '09b_异域风情_特定地域': ['09b', '异域风情', '特定地域', '异域'],
  '09c_节日派对_圣诞生日': ['09c', '节日派对', '圣诞生日', '节日', '派对', '圣诞', '生日'],
  '10a_燃向酷感_人声插曲': ['10a', '燃向酷感', '人声插曲'],
  '10b_抒情浪漫_人声插曲': ['10b', '抒情浪漫', '人声插曲'],
  // Legacy broad moods mapped onto fine subcategories first, then legacy folder aliases
  紧张: ['02a', '01a', '02b', '紧张', '激烈', '冲突'],
  愤怒: ['03a', '02a', '愤怒', '压迫', '反派', '施压'],
  悬疑: ['01a', '01b', '悬疑', '暗流', '忧郁', '阴暗', '神秘'],
  爽感: ['03b', '04', '爽感', '爽', '打脸', '酷炫', '酷感', '放克'],
  欢快: ['08a', '08b', '欢快', '轻松', '活泼', '轻喜'],
  浪漫: ['05a', '05b', '浪漫', '心动', '甜宠', '爱情', '温柔'],
  励志: ['04', '03b', '励志', '逆袭', '成长', '希望'],
  伤感: ['06b', '06a', '伤感', '悲伤', '悲情', '虐恋', '失落', '离别'],
  温情: ['07a', '05a', '温情', '温馨', '治愈', '平静', '陪伴', '温柔'],
  忧郁: ['06b', '01b', '01a', '忧郁', '落寞', '阴暗', '沉重'],
  平静: ['07b', '07a', '平静', '极简', '默认', 'default', '治愈'],
  默认: ['07b', '07a', '默认', 'default', '平静', '极简', '治愈'],
};

// Compatible secondary moods when primary subcategory is depleted or missing
const COMPATIBLE_MOOD_MAP = {
  '01a_悬疑铺垫_暗流涌动': ['01b_阴森惊悚_暗黑氛围', '03a_暗黑霸总_反派施压', '07b_极简氛围_纯铺底空镜'],
  '01b_阴森惊悚_暗黑氛围': ['01a_悬疑铺垫_暗流涌动', '03a_暗黑霸总_反派施压'],
  '02a_激烈对抗_危机爆发': ['02b_史诗宏大_宿命对决', '03a_暗黑霸总_反派施压', '01a_悬疑铺垫_暗流涌动'],
  '02b_史诗宏大_宿命对决': ['02a_激烈对抗_危机爆发', '04_高燃逆袭_励志成长'],
  '03a_暗黑霸总_反派施压': ['01a_悬疑铺垫_暗流涌动', '02a_激烈对抗_危机爆发', '01b_阴森惊悚_暗黑氛围'],
  '03b_酷炫登场_打脸爽感': ['04_高燃逆袭_励志成长', '03a_暗黑霸总_反派施压'],
  '04_高燃逆袭_励志成长': ['03b_酷炫登场_打脸爽感', '02b_史诗宏大_宿命对决', '08a_轻松明快_日常活力'],
  '05a_温柔心动_浪漫告白': ['07a_温馨治愈_温情独白', '05b_暧昧撩人_微醺拉扯'],
  '05b_暧昧撩人_微醺拉扯': ['05a_温柔心动_浪漫告白', '07b_极简氛围_纯铺底空镜'],
  '06a_心碎哭戏_撕心虐恋': ['06b_落寞失意_低谷回忆', '07a_温馨治愈_温情独白'],
  '06b_落寞失意_低谷回忆': ['06a_心碎哭戏_撕心虐恋', '07b_极简氛围_纯铺底空镜', '07a_温馨治愈_温情独白'],
  '07a_温馨治愈_温情独白': ['07b_极简氛围_纯铺底空镜', '05a_温柔心动_浪漫告白'],
  '07b_极简氛围_纯铺底空镜': ['07a_温馨治愈_温情独白', '06b_落寞失意_低谷回忆'],
  '08a_轻松明快_日常活力': ['08b_俏皮搞笑_整活滑稽', '07a_温馨治愈_温情独白'],
  '08b_俏皮搞笑_整活滑稽': ['08a_轻松明快_日常活力'],
  '09a_豪门宴会_古典优雅': ['07b_极简氛围_纯铺底空镜', '05a_温柔心动_浪漫告白'],
};

const OPT_IN_SPECIAL_PATTERN = /(?:^|[_\\/\s])(?:09b|09c|10a|10b)|异域风情|特定地域|节日派对|圣诞生日|人声插曲|vocal/i;

function naturalCompare(a, b) {
  return new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare(a, b);
}

function normalizeMood(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function isOptInSpecialFolder(folderName) {
  return OPT_IN_SPECIAL_PATTERN.test(String(folderName || ''));
}

function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.replace(/\r$/, ''));
      if (row.some((item) => item.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ''));
    if (row.some((item) => item.length > 0)) rows.push(row);
  }
  return rows;
}

/**
 * Recursively scan BGM directory up to 3 levels deep.
 * Preserves flat 1-level mood folders as-is, and exposes 2nd/3rd-level leaf mood folders
 * (such as 01a_悬疑铺垫_暗流涌动) cleanly without dropping nested tracks.
 */
async function scanMusicRecursive(musicDir, { maxDepth = 3 } = {}) {
  const stat = await fs.stat(musicDir);
  if (!stat.isDirectory()) throw new Error('BGM 参数必须是目录: ' + musicDir);

  const groups = new Map();
  const rootPath = path.resolve(musicDir);

  const addTrack = (groupName, filePath) => {
    const list = groups.get(groupName) || [];
    list.push(filePath);
    groups.set(groupName, list);
  };

  async function walk(dirPath, depth, label) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        addTrack(depth === 0 ? DEFAULT_MOOD : label, fullPath);
      } else if (entry.isDirectory() && depth < maxDepth && !entry.name.startsWith('.')) {
        await walk(fullPath, depth + 1, entry.name);
      }
    }
  }

  await walk(rootPath, 0, DEFAULT_MOOD);
  for (const tracks of groups.values()) {
    tracks.sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));
  }
  if (!groups.size) throw new Error('BGM 目录没有找到音频文件: ' + musicDir);
  return groups;
}

/**
 * Load optional structured BGM index CSV (e.g. BGM_海外短剧索引.csv) for multi-dimensional
 * selection scoring ONLY. Never bypasses generic audio-based vocal/pure-music screening.
 */
async function loadCatalogMetadata(musicDir) {
  const profiles = new Map();
  const rootPath = path.resolve(musicDir);
  let entries;
  try {
    entries = await fs.readdir(rootPath, { withFileTypes: true });
  } catch {
    return { profiles, csvPath: null };
  }

  const csvCandidates = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.csv'))
    .map((entry) => path.join(rootPath, entry.name))
    .sort((a, b) => Number(/索引|index|catalog/i.test(path.basename(b))) - Number(/索引|index|catalog/i.test(path.basename(a))));

  for (const csvPath of csvCandidates) {
    let text;
    try {
      text = await fs.readFile(csvPath, 'utf8');
    } catch {
      continue;
    }
    const rows = parseCsvRows(text);
    if (rows.length < 2) continue;
    const headers = rows[0].map((h) => h.trim());
    const idx = (names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));
    const relIdx = idx(['相对路径', 'relative_path', 'path']);
    const sceneIdx = idx(['适用短剧桥段', '适用桥段', 'scenes']);
    const feelIdx = idx(['真实听感', '听感', 'description']);
    const dlgIdx = idx(['对白适配度', 'dialogue_fit']);
    const cat1Idx = idx(['一级分类', 'category']);
    const cat2Idx = idx(['二级分类', 'subcategory']);
    const bpmIdx = idx(['BPM', 'bpm']);
    const energyIdx = idx(['能量等级', 'energy']);
    const rhythmIdx = idx(['节奏感', 'rhythm']);
    const timbreIdx = idx(['音色氛围', 'timbre']);
    const vocalIdx = idx(['含人声', 'has_vocal']);
    const titleIdx = idx(['曲目名', 'title']);
    if (relIdx < 0 && titleIdx < 0) continue;

    for (const row of rows.slice(1)) {
      const rel = relIdx >= 0 ? String(row[relIdx] || '').trim() : '';
      if (!rel) continue;
      const absPath = path.resolve(rootPath, rel);
      const energyLabel = energyIdx >= 0 ? String(row[energyIdx] || '').trim() : '';
      const energyNum = energyLabel === '高' ? 3 : energyLabel === '低' ? 1 : energyLabel === '中' ? 2 : null;
      const bpmRaw = bpmIdx >= 0 ? Number(String(row[bpmIdx] || '').trim()) : NaN;
      profiles.set(absPath.toLowerCase(), {
        file: absPath,
        cat1: cat1Idx >= 0 ? String(row[cat1Idx] || '').trim() : '',
        cat2: cat2Idx >= 0 ? String(row[cat2Idx] || '').trim() : '',
        title: titleIdx >= 0 ? String(row[titleIdx] || '').trim() : path.parse(absPath).name,
        applicableScenes: sceneIdx >= 0 ? String(row[sceneIdx] || '').trim() : '',
        realFeel: feelIdx >= 0 ? String(row[feelIdx] || '').trim() : '',
        dialogueFit: dlgIdx >= 0 ? String(row[dlgIdx] || '').trim() : '',
        bpm: Number.isFinite(bpmRaw) && bpmRaw > 0 ? bpmRaw : null,
        energy: energyLabel,
        energyNum,
        rhythm: rhythmIdx >= 0 ? String(row[rhythmIdx] || '').trim() : '',
        timbre: timbreIdx >= 0 ? String(row[timbreIdx] || '').trim() : '',
        // Informational only; generic waveform screening always enforces pure-music gate.
        csvVocalNote: vocalIdx >= 0 ? String(row[vocalIdx] || '').trim() : '',
      });
    }
    if (profiles.size > 0) return { profiles, csvPath };
  }
  return { profiles, csvPath: null };
}

function findMoodFolder(mood, groups, { allowSpecial = false } = {}) {
  const wanted = normalizeMood(mood);
  if (!wanted) return null;
  const allNames = [...groups.keys()];
  const explicitSpecial = allowSpecial || isOptInSpecialFolder(mood);
  const eligibleNames = explicitSpecial ? allNames : allNames.filter((name) => !isOptInSpecialFolder(name));
  const searchPool = eligibleNames.length ? eligibleNames : allNames;

  const exact = searchPool.find((name) => normalizeMood(name) === wanted);
  if (exact) return exact;

  // Prefix code match e.g. "03b" matches "03b_酷炫登场_打脸爽感"
  const codeMatch = /^(\d{2}[a-z]?)/.exec(wanted);
  if (codeMatch) {
    const byCode = searchPool.find((name) => normalizeMood(name).startsWith(codeMatch[1]));
    if (byCode) return byCode;
  }

  const aliasKey = Object.keys(MOOD_ALIAS_MAP).find((key) => normalizeMood(key) === wanted) || mood;
  const candidates = [mood, ...(MOOD_ALIAS_MAP[aliasKey] || [])].map(normalizeMood).filter(Boolean);
  for (const candidate of candidates) {
    const match = searchPool.find((name) => normalizeMood(name).includes(candidate));
    if (match) return match;
  }
  return null;
}

function findCompatibleFolders(mood, groups) {
  const result = [];
  const primary = findMoodFolder(mood, groups);
  if (primary) result.push(primary);
  const extras = COMPATIBLE_MOOD_MAP[mood] || [];
  for (const alt of extras) {
    const folder = findMoodFolder(alt, groups);
    if (folder && !result.includes(folder)) result.push(folder);
  }
  return result;
}

function tokenizeSimple(text) {
  const s = String(text || '').toLowerCase();
  const en = s.match(/[a-z]{3,}/g) || [];
  const zhChunks = s.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const zhBigrams = [];
  for (const chunk of zhChunks) {
    if (chunk.length <= 4) zhBigrams.push(chunk);
    for (let i = 0; i < chunk.length - 1; i += 1) zhBigrams.push(chunk.slice(i, i + 2));
  }
  return new Set([...en, ...zhBigrams]);
}

/**
 * Multi-factor track selection scorer.
 * Respects dialogue density, intensity, visual tone, plot/scene metadata overlap,
 * optional semantic similarity score, and anti-repetition cooldown.
 */
function scoreTrackCandidate(track, {
  mood = '',
  targetIntensity = 2,
  speechRatio = 0.5,
  visualTone = 'neutral', // 'dark' | 'warm' | 'bright' | 'neutral'
  pacing = 'medium', // 'slow' | 'medium' | 'fast'
  plotKeywords = '',
  semanticTrackScores = null,
  metadata = new Map(),
  catalogProfiles = new Map(),
  trackUses = new Map(),
  recentTracks = new Set(),
} = {}) {
  const meta = metadata?.get(track);
  const profile = catalogProfiles?.get(path.resolve(track).toLowerCase());

  // 1. Intensity alignment (manual metadata > CSV energy > default 2)
  const trackIntensity = meta?.intensity || profile?.energyNum || 2;
  let score = 50 - Math.abs(trackIntensity - targetIntensity) * 14;

  // 2. Dialogue suitability & rhythm constraints
  if (profile) {
    if (speechRatio >= 0.45) {
      if (profile.dialogueFit === '极佳') score += 26;
      else if (profile.dialogueFit === '中等') score += 10;
      else if (profile.dialogueFit === '慎垫') score -= 42;
      if (profile.rhythm === '无鼓点铺底') score += 8;
      else if (profile.rhythm === '轻节奏') score += 4;
      else if (profile.rhythm === '强鼓点' && targetIntensity < 3) score -= 8;
    } else if (speechRatio <= 0.25) {
      if (profile.energy === '高' && targetIntensity >= 2) score += 10;
      if (profile.rhythm === '强鼓点' && targetIntensity >= 2) score += 8;
    } else {
      if (profile.dialogueFit === '极佳') score += 14;
      else if (profile.dialogueFit === '中等') score += 6;
      else if (profile.dialogueFit === '慎垫') score -= 24;
    }

    // 3. Visual brightness/timbre synergy
    if (visualTone === 'dark' && profile.timbre === '暗沉') score += 8;
    if (visualTone === 'warm' && profile.timbre === '温暖') score += 8;
    if (visualTone === 'bright' && profile.timbre === '明亮') score += 8;
    if (visualTone === 'dark' && profile.timbre === '明亮' && /悬疑|暗黑|伤感|虐恋|反派|01|03a|06/.test(mood)) score -= 6;

    // 4. Editing pacing vs BPM
    if (profile.bpm) {
      if (pacing === 'fast' && profile.bpm >= 105) score += 6;
      if (pacing === 'slow' && profile.bpm <= 90) score += 6;
    }

    // 5. Scene/feel keyword overlap
    if (plotKeywords) {
      const qTokens = tokenizeSimple(plotKeywords);
      const tTokens = tokenizeSimple(`${profile.applicableScenes} ${profile.realFeel}`);
      let overlap = 0;
      for (const token of qTokens) if (tTokens.has(token)) overlap += 1;
      score += Math.min(20, overlap * 5);
    }
  }

  // 6. Optional semantic vector similarity boost (from shared MiniLM model)
  if (semanticTrackScores && semanticTrackScores.has(track)) {
    score += Number(semanticTrackScores.get(track)) * 35;
  }

  // 7. Anti-repetition & cross-episode cooldown
  const uses = trackUses?.get(track) || 0;
  score -= uses * 9;
  if (recentTracks?.has(track)) score -= 18;

  return score;
}

module.exports = {
  AUDIO_EXTENSIONS,
  DEFAULT_MOOD,
  MOOD_ALIAS_MAP,
  COMPATIBLE_MOOD_MAP,
  naturalCompare,
  normalizeMood,
  isOptInSpecialFolder,
  parseCsvRows,
  scanMusicRecursive,
  loadCatalogMetadata,
  findMoodFolder,
  findCompatibleFolders,
  scoreTrackCandidate,
};
