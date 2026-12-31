(() => {
  const REPO = 'crazyzhang277/short-drama-bgm';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fmt = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  /* ---------- theme ---------- */
  const themeMeta = $('meta[name="theme-color"]');
  const syncMeta = () => themeMeta.content = root.dataset.theme === 'dark' ? '#121316' : '#F3F4F6';
  syncMeta();
  $('#themeBtn').addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    const apply = () => { root.dataset.theme = next; syncMeta(); };
    document.startViewTransition && !reduce ? document.startViewTransition(apply) : apply();
    try { localStorage.setItem('theme', next); } catch {}
  });

  /* ---------- nav ---------- */
  const nav = $('#nav');
  const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  /* ---------- latest release -> download links ---------- */
  fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(rel => {
      $$('[data-version]').forEach(e => e.textContent = rel.tag_name);
      if (rel.published_at) $$('[data-date]').forEach(e => e.textContent = rel.published_at.slice(0, 10));
      const exe = (rel.assets || []).find(a => /setup.*\.exe$/i.test(a.name));
      if (!exe) return;
      const mb = `${Math.round(exe.size / 1048576)} MB`;
      $$('[data-dl]').forEach(e => e.href = exe.browser_download_url);
      $$('[data-size]').forEach(e => e.textContent = ` · ${mb}`);
      $$('[data-size2]').forEach(e => e.textContent = mb);
    })
    .catch(() => {}); // static links already point to releases/latest

  /* ---------- reveal on scroll ---------- */
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  $$('.reveal').forEach(el => io.observe(el));

  /* ---------- card spotlight ---------- */
  $$('.card').forEach(c => c.addEventListener('pointermove', e => {
    const r = c.getBoundingClientRect();
    c.style.setProperty('--mx', `${e.clientX - r.left}px`);
    c.style.setProperty('--my', `${e.clientY - r.top}px`);
  }));

  /* ---------- hero demo: a self-scoring timeline ---------- */
  const D = 92, SPEED = 3;
  const dia = [
    [4, 10, '你以为签了这份协议，就能把林家踩在脚下？'],
    [14, 20, '我劝你，先看清楚上面的签名。'],
    [24, 29, '……这不可能。'],
    [35, 42, '把他给我拦下！今天谁也别想走！'],
    [46, 53, '林总，董事会全票通过了。'],
    [57, 63, '从今天起，这里我说了算。'],
    [72, 79, '三年了，你终于肯回来了。'],
    [83, 89, '这一次，我不会再走了。'],
  ];
  const segs = [[0, 32, '紧张悬疑', 'Shadow_Pulse_Inst', 'amber'], [32, 68, '冲突爆发', 'Impact_Brass_Inst', 'red'], [68, 92, '温情收尾', 'Warm_Piano_Inst', 'rose']];
  const scenes = ['SC01 · 董事会议室', 'SC02 · 雨夜街头', 'SC03 · 老宅庭院'];
  const pct = s => `${(s / D) * 100}%`;

  const ruler = $('#dRuler'), lDia = $('#lDia'), lBgm = $('#lBgm'), lDuck = $('#lDuck'), ov = $('#dOv');
  for (let s = 0; s <= 90; s += 10) ruler.insertAdjacentHTML('beforeend', `<span style="left:${pct(s)}">${fmt(s)}</span>`);
  const diaEls = dia.map(([s, e]) => {
    const el = document.createElement('i'); el.className = 'blk';
    el.style.left = pct(s); el.style.width = pct(e - s); lDia.append(el); return el;
  });
  segs.forEach(([s, e, name, file, c]) => lBgm.insertAdjacentHTML('beforeend',
    `<div class="bgm" data-c="${c}" style="left:${pct(s)};width:calc(${pct(e - s)} - 3px)"><b>${name}</b><small class="mono">${file}</small></div>`));
  const cutEls = [32, 68].map(s => {
    const el = document.createElement('span'); el.className = 'cut'; el.style.left = pct(s);
    el.innerHTML = '<em class="mono">换场</em>'; ov.prepend(el); return el;
  });
  // music level line: dips while someone speaks
  const W = 920, hi = 6, lo = 20, ramp = 0.8;
  let line = `M0 ${hi}`;
  dia.forEach(([s, e]) => { line += ` L${(s - ramp) * 10} ${hi} L${s * 10} ${lo} L${e * 10} ${lo} L${(e + ramp) * 10} ${hi}`; });
  line += ` L${W} ${hi}`;
  lDuck.innerHTML = `<svg viewBox="0 0 ${W} 24" preserveAspectRatio="none"><path class="duck-fill" d="${line} L${W} 24 L0 24Z"/><path class="duck-line" d="${line}"/></svg>`;

  const frame = $('#dFrame'), cap = $('#dCap'), sceneTag = $('#dScene'), flash = $('#dFlash');
  const ph = $('#dPh'), bar = $('#dBar'), time = $('#dTime'), meter = $('#dMeter'), meterT = $('#dMeterT');
  const segEls = $$('#dSegs .seg');
  let lastDia = -2, lastSeg = -1, t0 = performance.now(), running = false, raf = 0, offset = 0;

  function render(rawT) {
    const t = ((rawT % D) + D) % D;
    const p = t / D;
    ph.style.left = `${p * 100}%`;
    bar.style.width = `${p * 100}%`;
    time.textContent = `${fmt(t)} / ${fmt(D)}`;

    const di = dia.findIndex(([s, e]) => t >= s && t < e);
    if (di !== lastDia) {
      diaEls.forEach((el, i) => el.classList.toggle('on', i === di));
      cap.classList.remove('show');
      if (di >= 0) { cap.textContent = dia[di][2]; void cap.offsetWidth; cap.classList.add('show'); }
      meter.classList.toggle('duck', di >= 0);
      meterT.textContent = di >= 0 ? '音乐 −10 dB' : '音乐 0 dB';
      lastDia = di;
    }
    const foundSi = segs.findIndex(([s, e]) => t >= s && t < e);
    const si = foundSi >= 0 ? foundSi : 0;
    if (si !== lastSeg) {
      frame.dataset.s = si;
      sceneTag.textContent = scenes[si];
      segEls.forEach((el, i) => el.classList.toggle('on', i === si));
      if (lastSeg !== -1 && si > 0) {
        flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
        const c = cutEls[si - 1]; c.classList.remove('hit'); void c.offsetWidth; c.classList.add('hit');
      }
      lastSeg = si;
    }
    const [s, e] = segs[si];
    segEls[si].querySelector('i').style.width = `${((t - s) / (e - s)) * 100}%`;
  }

  function tick(now) {
    const dt = Math.max(0, now - t0);
    render(((dt / 1000) * SPEED + offset) % D);
    raf = requestAnimationFrame(tick);
  }
  if (reduce) render(38);
  else new IntersectionObserver(([e]) => {
    if (e.isIntersecting && !running) { running = true; t0 = performance.now(); raf = requestAnimationFrame(tick); }
    else if (!e.isIntersecting && running) {
      running = false; cancelAnimationFrame(raf);
      offset = ((Math.max(0, performance.now() - t0) / 1000) * SPEED + offset) % D;
    }
  }).observe($('#demo'));

  /* ---------- feature: story -> mood ---------- */
  const quotes = [
    ['你以为签了字，林家就是你的了？', '悬疑铺垫', 'amber'],
    ['跪下，给我女儿道歉！', '打脸爽感', 'violet'],
    ['把他给我拦下！', '激烈对抗', 'red'],
    ['别怕，有我在。', '温柔心动', 'rose'],
    ['三年了，你终于回来了。', '温馨治愈', 'green'],
  ];
  const qText = $('#qText'), qMood = $('#qMood');
  let qi = 0;
  const cycleQuote = () => {
    qi = (qi + 1) % quotes.length;
    qText.classList.add('swap'); qMood.classList.add('swap');
    setTimeout(() => {
      const [q, m, c] = quotes[qi];
      qText.textContent = `“${q}”`; qMood.lastElementChild.textContent = m; qMood.dataset.c = c;
      qText.classList.remove('swap');
      setTimeout(() => qMood.classList.remove('swap'), 140);
    }, 180);
  };

  /* ---------- feature: AI chips ---------- */
  const chips = $$('#aiChips b');
  let ci = 0;
  const cycleChip = () => { chips[ci].classList.remove('on'); ci = (ci + 1) % chips.length; chips[ci].classList.add('on'); };
  if (!reduce) { setInterval(cycleQuote, 2800); setInterval(cycleChip, 1400); }

  /* ---------- feature: equalizer wall ---------- */
  const wall = $('#eqWall');
  for (let i = 0; i < 36; i++) {
    const h = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.23));
    wall.insertAdjacentHTML('beforeend', `<i style="--h:${h.toFixed(2)};--d:${(-(i * 0.137) % 1.2).toFixed(2)}s"></i>`);
  }

  /* ---------- screenshots ---------- */
  const shot = $('#shot');
  $$('.seg-ctl button').forEach(b => b.addEventListener('click', () => {
    $$('.seg-ctl button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    shot.dataset.shot = b.dataset.shot;
    b.parentElement.dataset.on = b.dataset.shot;
  }));
})();
