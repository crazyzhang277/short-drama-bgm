'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

// Rich bilingual short-drama narrative prototypes for all 16 core dramatic subcategories
// (09b/09c/10a/10b are opt-in specialty/vocal categories and intentionally excluded from generic scoring).
const SUBCATEGORY_PROTOTYPES = {
  '01a_悬疑铺垫_暗流涌动':
    'We need to investigate who leaked the record and find out what they are hiding. Something is wrong behind the scenes, clues, secret deal, plotting a quiet trap. 深夜调查真相，寻找线索证据，发现隐瞒的秘密与暗中布局，暗流涌动。',
  '01b_阴森惊悚_暗黑氛围':
    'Someone is watching us in the dark, creepy footsteps, terrifying trap, sinister conspiracy, murder threat in the shadows. 阴森诡异的暗黑氛围，跟踪尾随，令人毛骨悚然的危险与恐惧。',
  '02a_激烈对抗_危机爆发':
    'Emergency! Call an ambulance, get the doctor right now, arrest warrant, police, violent fight, running out of time, crisis exploding! 危机爆发，激烈争吵冲突，紧急抢救，警察抓捕，失控打斗，刻不容缓。',
  '02b_史诗宏大_宿命对决':
    'The final showdown for the entire family empire and destiny, everything is on the line in this decisive battle. 豪门家族命运的终极对决，盛大宿命感与巅峰决战。',
  '03a_暗黑霸总_反派施压':
    'You are done with this company and you do not leave this house. I will take custody of your children, freeze your bank cards, and ruin you. How dare you disobey me! 霸总强势施压，反派威胁恐吓，抢夺孩子与股权，软禁打压，冷酷无情。',
  '03b_酷炫登场_打脸爽感':
    'Emergency removal is denied, the children stay with their mother! I transferred all my shares into an irrevocable trust. The camera caught your whole act, get out right now! 当众打脸反转，霸气护妻，法庭胜诉，监控揭穿绿茶阴谋，彻底反击爽感。',
  '04_高燃逆袭_励志成长':
    'I built this from nothing and I will never give up. We made it, we won against all odds and proved everyone wrong! 高燃逆袭成长，绝地反击，永不放弃，凭借实力赢得尊重与胜利。',
  '05a_温柔心动_浪漫告白':
    'I love you, I want to be with you forever, will you marry me? Gentle kiss, sweet romantic confession, my heart beats for you. 浪漫告白，温柔心动，甜蜜爱情，深情表白与婚礼承诺。',
  '05b_暧昧撩人_微醺拉扯':
    'Come closer, why are you blushing? Late night drink, seductive tension, teasing chemistry between lovers who cannot resist each other. 都市微醺暧昧，若即若离的拉扯与心动试探。',
  '06a_心碎哭戏_撕心虐恋':
    'Why did you betray me and break my heart? Tears falling, devastated, begging you not to leave me, unbearable pain and heartbreak. 撕心裂肺的哭戏，惨遭背叛，心碎绝望，虐恋情深。',
  '06b_落寞失意_低谷回忆':
    'You signed the divorce papers and it was never filed. I have been carrying everything alone for years, quiet regret, unspoken sacrifice, lonely memories. 发现离婚协议，委屈隐忍，低谷落寞，一个人默默扛下一切的酸涩回忆。',
  '07a_温馨治愈_温情独白':
    'I am here for you, do not be afraid, the babies are safe and healthy. Thank you for protecting our family, warm hug, going home together. 家人温暖陪伴，孩子平安健康，相互扶持与治愈安慰。',
  '07b_极简氛围_纯铺底空镜':
    'Quiet everyday transition, walking down the street, calm neutral conversation without strong emotional conflict. 平静克制的日常过渡与纯铺底空镜。',
  '08a_轻松明快_日常活力':
    'Can the neighbor walk us to school tomorrow? Mom says burnt food is not healthy, that is smoke flavor! Cute kids, playful banter, happy daily life. 轻松明快的带娃日常，父子幽默拌嘴，阳光温馨的小确幸。',
  '08b_俏皮搞笑_整活滑稽':
    'Haha that was so clumsy and hilarious, goofy prank, silly misunderstanding, comedic relief making everyone laugh. 俏皮搞笑的整活名场面，滑稽反转与喜剧氛围。',
  '09a_豪门宴会_古典优雅':
    'Welcome to the charity gala ballroom, champagne toast, evening gowns, high society banquet and aristocratic dinner party. 豪门晚宴、名流舞会、香槟派对、优雅古典的上流社交场合。',
};

function resolvePythonExecutable(projectRoot) {
  const candidates = [
    process.env.PYTHON,
    path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    path.join(projectRoot, '.venv', 'bin', 'python'),
    'python',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'python' || fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

function resolveSemanticModelDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.BGM_SEMANTIC_MODEL_DIR,
    path.resolve(__dirname, '../runtime/model/semantic'),
    process.resourcesPath ? path.join(process.resourcesPath, 'model', 'semantic') : null,
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'tokenizer.json')) && (fs.existsSync(path.join(dir, 'model_quantized.onnx')) || fs.existsSync(path.join(dir, 'model.onnx')))) {
      return dir;
    }
  }
  return null;
}

function resolveSemanticRunner(options = {}) {
  const packagedCandidates = [
    options.transcriberExecutable,
    process.resourcesPath ? path.join(process.resourcesPath, 'transcriber', 'bgm-transcriber.exe') : null,
  ].filter(Boolean);
  for (const exe of packagedCandidates) {
    if (fs.existsSync(exe)) return { command: exe, baseArgs: ['--tool', 'semantic'], packaged: true };
  }
  const projectRoot = options.projectRoot || path.resolve(__dirname, '..');
  const scriptPath = options.scriptPath || path.join(projectRoot, 'tools', 'semantic-embedder.py');
  if (fs.existsSync(scriptPath)) {
    return { command: options.python || resolvePythonExecutable(projectRoot), baseArgs: [scriptPath], packaged: false };
  }
  const localExe = path.join(projectRoot, 'runtime', 'transcriber', 'bgm-transcriber', 'bgm-transcriber.exe');
  if (fs.existsSync(localExe)) return { command: localExe, baseArgs: ['--tool', 'semantic'], packaged: true };
  return null;
}

function getSemanticModelStatus(explicitDir, options = {}) {
  const dir = resolveSemanticModelDir(explicitDir);
  const runner = resolveSemanticRunner(options);
  if (!dir || !runner) return { available: false, path: explicitDir || path.resolve(__dirname, '../runtime/model/semantic'), sizeBytes: 0, packaged: false };
  const modelFile = fs.existsSync(path.join(dir, 'model_quantized.onnx')) ? path.join(dir, 'model_quantized.onnx') : path.join(dir, 'model.onnx');
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(modelFile).size + fs.statSync(path.join(dir, 'tokenizer.json')).size;
  } catch { /* ignore */ }
  return { available: true, path: dir, modelFile, sizeBytes, packaged: runner.packaged };
}

class SharedSemanticClient {
  constructor(options = {}) {
    this.projectRoot = options.projectRoot || path.resolve(__dirname, '..');
    this.modelDir = resolveSemanticModelDir(options.modelDir);
    this.runner = resolveSemanticRunner(options);
    this.child = null;
    this.rl = null;
    this.readyPromise = null;
    this.queue = Promise.resolve();
    this.pendingResolve = null;
    this.pendingReject = null;
  }

  isAvailable() {
    return Boolean(this.modelDir && this.runner);
  }

  async ensureStarted() {
    if (!this.isAvailable()) throw new Error('轻量句向量模型未就绪');
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      const child = spawn(this.runner.command, [...this.runner.baseArgs, '--model-dir', this.modelDir, '--serve'], {
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;
      let stderr = '';
      child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-2000); });
      const rl = readline.createInterface({ input: child.stdout });
      this.rl = rl;
      let ready = false;
      rl.on('line', (line) => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!ready && msg.ready) {
          ready = true;
          resolve();
          return;
        }
        const res = this.pendingResolve;
        const rej = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        if (msg.ok) res?.(msg);
        else rej?.(new Error(msg.error || '语义推理失败'));
      });
      child.once('error', (err) => {
        this.reset();
        if (!ready) reject(err);
        else this.pendingReject?.(err);
      });
      child.once('close', (code) => {
        const err = new Error(`语义模型进程退出(${code}): ${stderr.trim()}`);
        this.reset();
        if (!ready) reject(err);
        else this.pendingReject?.(err);
      });
    });
    return this.readyPromise;
  }

  reset() {
    this.rl?.close();
    this.rl = null;
    this.child = null;
    this.readyPromise = null;
  }

  async match({ queries, prototypes = SUBCATEGORY_PROTOTYPES, tracks = [], topTracks = 40 } = {}) {
    if (!queries?.length) return { ok: true, moodScores: [], trackScores: [] };
    return (this.queue = this.queue.then(async () => {
      await this.ensureStarted();
      return new Promise((resolve, reject) => {
        this.pendingResolve = resolve;
        this.pendingReject = reject;
        this.child.stdin.write(JSON.stringify({ queries, prototypes, tracks, topTracks }) + '\n');
      });
    }));
  }

  close() {
    if (this.child && this.child.exitCode === null) {
      try { this.child.stdin.end(); } catch { /* ignore */ }
      try { this.child.kill(); } catch { /* ignore */ }
    }
    this.reset();
  }
}

let sharedSingleton = null;
function getSharedSemanticClient(options = {}) {
  if (!sharedSingleton || (options.modelDir && sharedSingleton.modelDir !== resolveSemanticModelDir(options.modelDir))) {
    sharedSingleton?.close();
    sharedSingleton = new SharedSemanticClient(options);
  }
  return sharedSingleton;
}

function closeSharedSemanticClient() {
  sharedSingleton?.close();
  sharedSingleton = null;
}

module.exports = {
  SUBCATEGORY_PROTOTYPES,
  resolveSemanticModelDir,
  getSemanticModelStatus,
  SharedSemanticClient,
  getSharedSemanticClient,
  closeSharedSemanticClient,
};
