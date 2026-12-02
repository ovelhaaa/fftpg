/**
 * Spectral Lab — Local Dev-Only M1 A/B Audition Engine & Inspector
 * Loads /regression-audio/comparison.json and provides synchronized, glitch-free
 * Web Audio switching between Original Dry, Pre-M1 Baseline, and Post-M1 Current WAVs.
 */

const STORAGE_KEY = 'spectral-lab-m1-audition-notes-v1';

class AuditionApp {
  constructor() {
    this.comparison = null;
    this.cases = [];
    this.filteredCases = [];
    this.selectedCaseId = null;

    this.filterCategory = 'all';
    this.filterDelta = 'all';
    this.searchQuery = '';

    this.activeSource = 'current'; // 'original' | 'baseline' | 'current'
    this.isPlaying = false;
    this.isLooping = true;
    this.volume = 0.85;

    // Web Audio synchronized A/B engine
    this.ctx = null;
    this.masterGain = null;
    this.sourceGains = { original: null, baseline: null, current: null };
    this.sourceNodes = { original: null, baseline: null, current: null };
    this.bufferCache = new Map();
    this.activeBuffers = null; // { original, baseline, current, duration }
    this.loadGen = 0;

    this.playStartCtxTime = 0;
    this.playOffsetSec = 0;
    this.durationSec = 2.0;
    this.rafId = null;

    this.reviews = this.loadReviews();

    this.bindElements();
    this.bindEvents();
    this.init();
  }

  bindElements() {
    this.elEmpty = document.getElementById('aud-empty-state');
    this.elEmptyMsg = document.getElementById('aud-empty-message');
    this.elDeck = document.getElementById('aud-deck');
    this.elMain = document.getElementById('aud-main');

    this.elMetaBaseSha = document.getElementById('meta-base-sha');
    this.elMetaCurrSha = document.getElementById('meta-curr-sha');
    this.elMetaReviewCount = document.getElementById('meta-review-count');

    this.elDeckCaseName = document.getElementById('deck-case-name');
    this.elDeckCaseSub = document.getElementById('deck-case-sub');
    this.elBtnPlay = document.getElementById('btn-play-toggle');
    this.elBtnLoop = document.getElementById('btn-loop-toggle');
    this.elScrub = document.getElementById('input-scrub');
    this.elDeckTime = document.getElementById('deck-time');
    this.elVol = document.getElementById('input-vol');
    this.elBtnExport = document.getElementById('btn-export-review');

    this.elCasesCount = document.getElementById('cases-count-label');
    this.elCasesTbody = document.getElementById('cases-tbody');
    this.elSelectDelta = document.getElementById('select-delta-filter');
    this.elSearch = document.getElementById('input-search');

    this.elInspAudioStatus = document.getElementById('inspector-audio-status');
    this.elInspClass = document.getElementById('insp-classification');
    this.elInspNote = document.getElementById('insp-expected-note');
    this.elInspSignal = document.getElementById('insp-signal');
    this.elInspSidechain = document.getElementById('insp-sidechain');
    this.elInspStft = document.getElementById('insp-stft');
    this.elInspMetricsTbody = document.getElementById('insp-metrics-tbody');

    this.elReviewNotes = document.getElementById('input-review-notes');
    this.elReviewSavedStatus = document.getElementById('review-saved-status');

    this.abButtons = Array.from(document.querySelectorAll('.aud-ab-btn'));
    this.catButtons = Array.from(document.querySelectorAll('.aud-seg-btn[data-cat]'));
    this.verdictButtons = Array.from(document.querySelectorAll('.aud-verdict-btn'));
  }

  bindEvents() {
    this.abButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.setActiveSource(btn.dataset.source));
    });

    this.catButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filterCategory = btn.dataset.cat || 'all';
        this.catButtons.forEach((b) =>
          b.setAttribute('aria-pressed', String(b === btn))
        );
        this.applyFilters();
      });
    });

    this.elSelectDelta.addEventListener('change', () => {
      this.filterDelta = this.elSelectDelta.value;
      this.applyFilters();
    });

    this.elSearch.addEventListener('input', () => {
      this.searchQuery = this.elSearch.value.trim().toLowerCase();
      this.applyFilters();
    });

    this.elBtnPlay.addEventListener('click', () => this.togglePlay());
    this.elBtnLoop.addEventListener('click', () => this.toggleLoop());

    this.elScrub.addEventListener('input', () => {
      const target = Number(this.elScrub.value) || 0;
      this.seekTo(target);
    });

    this.elVol.addEventListener('input', () => {
      this.volume = Number(this.elVol.value) || 0;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
      }
    });

    this.verdictButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.selectedCaseId) return;
        this.updateReview(this.selectedCaseId, { verdict: btn.dataset.verdict });
      });
    });

    this.elReviewNotes.addEventListener('input', () => {
      if (!this.selectedCaseId) return;
      this.updateReview(this.selectedCaseId, { notes: this.elReviewNotes.value });
    });

    this.elBtnExport.addEventListener('click', () => this.exportReviewJson());

    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      if (e.key === '1') {
        e.preventDefault();
        this.setActiveSource('original');
      } else if (e.key === '2') {
        e.preventDefault();
        this.setActiveSource('baseline');
      } else if (e.key === '3') {
        e.preventDefault();
        this.setActiveSource('current');
      } else if (e.key === ' ') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        this.toggleLoop();
      }
    });
  }

  async init() {
    try {
      const resp = await fetch('/regression-audio/comparison.json', { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      this.comparison = await resp.json();
      this.cases = Array.isArray(this.comparison.cases) ? this.comparison.cases : [];

      if (this.cases.length === 0) {
        throw new Error('Nenhum caso encontrado em comparison.json');
      }

      this.elMetaBaseSha.textContent = this.comparison.baselineSha256 || '—';
      this.elMetaCurrSha.textContent = this.comparison.currentSha256 || '—';
      this.updateReviewSummary();

      this.elEmpty.hidden = true;
      this.elDeck.hidden = false;
      this.elMain.hidden = false;

      this.applyFilters();
      this.selectCase(this.cases[0].id);
    } catch (err) {
      this.elEmpty.hidden = false;
      this.elDeck.hidden = true;
      this.elMain.hidden = true;
      this.elEmptyMsg.textContent = `Não foi possível carregar /regression-audio/comparison.json (${err.message}).`;
    }
  }

  loadReviews() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  saveReviews() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.reviews));
    } catch {
      // Ignore storage quota errors
    }
  }

  getReview(caseId) {
    return this.reviews[caseId] || { verdict: 'pending', notes: '', updatedAt: null };
  }

  updateReview(caseId, patch) {
    const prev = this.getReview(caseId);
    this.reviews[caseId] = {
      ...prev,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.saveReviews();
    this.syncReviewUi(caseId);
    this.renderCasesTable();
    this.updateReviewSummary();
    this.elReviewSavedStatus.textContent = `Salvo localmente (${new Date().toLocaleTimeString('pt-BR')})`;
  }

  updateReviewSummary() {
    const total = this.cases.length;
    let approved = 0;
    let investigate = 0;
    for (const c of this.cases) {
      const v = this.getReview(c.id).verdict;
      if (v === 'approved') approved++;
      else if (v === 'investigate') investigate++;
    }
    this.elMetaReviewCount.textContent = `${approved} ok · ${investigate} rev / ${total}`;
  }

  applyFilters() {
    this.filteredCases = this.cases.filter((c) => {
      if (this.filterCategory !== 'all' && c.category !== this.filterCategory) return false;
      const isIdentical = (c.delta?.maxAbsDiff ?? 0) === 0;
      if (this.filterDelta === 'changed' && isIdentical) return false;
      if (this.filterDelta === 'identical' && !isIdentical) return false;
      if (this.searchQuery) {
        const hay = `${c.id} ${c.name} ${c.signalId} ${c.classification}`.toLowerCase();
        if (!hay.includes(this.searchQuery)) return false;
      }
      return true;
    });

    this.elCasesCount.textContent = `${this.filteredCases.length} de ${this.cases.length} casos`;
    this.renderCasesTable();
  }

  classifyBadge(c) {
    const maxDiff = c.delta?.maxAbsDiff ?? 0;
    const text = c.classification || '';
    if (maxDiff === 0) {
      return { label: 'Bit-idêntico', cls: 'aud-tag-unchanged' };
    }
    if (text.includes('Inalterado')) {
      return { label: 'Inalterado', cls: 'aud-tag-unchanged' };
    }
    if (text.includes('Correção de Bug')) {
      return { label: 'Correção / Fase', cls: 'aud-tag-bugfix' };
    }
    if (text.includes('Suavização')) {
      return { label: 'Suavização', cls: 'aud-tag-smooth' };
    }
    return { label: 'Investigar', cls: 'aud-tag-review' };
  }

  verdictBadge(verdict) {
    if (verdict === 'approved') return { label: 'Aprovado', cls: 'aud-tag-unchanged' };
    if (verdict === 'investigate') return { label: 'Revisar', cls: 'aud-tag-review' };
    return { label: 'Pendente', cls: 'aud-tag-pending' };
  }

  renderCasesTable() {
    this.elCasesTbody.textContent = '';

    for (const c of this.filteredCases) {
      const tr = document.createElement('tr');
      tr.className = 'aud-case-row' + (c.id === this.selectedCaseId ? ' is-selected' : '');
      tr.dataset.caseId = c.id;

      const tdName = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aud-case-title-btn';
      btn.addEventListener('click', () => this.selectCase(c.id));

      const spanName = document.createElement('span');
      spanName.className = 'aud-case-name';
      spanName.textContent = c.name;

      const spanId = document.createElement('span');
      spanId.className = 'aud-case-id mono';
      spanId.textContent = `${c.id} · ${c.signalId}`;

      btn.appendChild(spanName);
      btn.appendChild(spanId);
      tdName.appendChild(btn);

      const tdRms = document.createElement('td');
      tdRms.className = 'num mono';
      const rmsD = c.delta?.rmsDeltaDb ?? 0;
      tdRms.textContent = `${rmsD > 0 ? '+' : ''}${rmsD.toFixed(2)} dB`;

      const tdMax = document.createElement('td');
      tdMax.className = 'num mono';
      tdMax.textContent = (c.delta?.maxAbsDiff ?? 0).toFixed(4);

      const tdClass = document.createElement('td');
      const badge = this.classifyBadge(c);
      const spanClass = document.createElement('span');
      spanClass.className = `aud-tag ${badge.cls}`;
      spanClass.textContent = badge.label;
      tdClass.appendChild(spanClass);

      const tdStatus = document.createElement('td');
      const rev = this.getReview(c.id);
      const vBadge = this.verdictBadge(rev.verdict);
      const spanStatus = document.createElement('span');
      spanStatus.className = `aud-tag ${vBadge.cls}`;
      spanStatus.textContent = vBadge.label;
      tdStatus.appendChild(spanStatus);

      tr.appendChild(tdName);
      tr.appendChild(tdRms);
      tr.appendChild(tdMax);
      tr.appendChild(tdClass);
      tr.appendChild(tdStatus);
      this.elCasesTbody.appendChild(tr);
    }
  }

  async selectCase(caseId) {
    const found = this.cases.find((c) => c.id === caseId);
    if (!found) return;

    const wasPlaying = this.isPlaying;
    this.stopPlayback(false);
    this.playOffsetSec = 0;

    this.selectedCaseId = caseId;
    this.renderCasesTable();
    this.renderInspector(found);
    this.syncReviewUi(caseId);

    this.elDeckCaseName.textContent = found.name;
    this.elDeckCaseSub.textContent = `${found.signalDescription} · FFT ${found.config.fftSize} · ${found.config.overlap}x · ${found.config.windowType}`;

    await this.loadCaseBuffers(found);
    if (wasPlaying && this.selectedCaseId === caseId) {
      this.startPlayback(0);
    }
  }

  renderInspector(c) {
    this.elInspClass.textContent = c.classification || 'Classificação';
    this.elInspNote.textContent = c.expectedChangeNote || '—';
    this.elInspSignal.textContent = `${c.signalId} (${c.signalDescription})`;
    this.elInspSidechain.textContent = c.sidechainId || 'Nenhum';
    this.elInspStft.textContent = `N=${c.config.fftSize} · ${c.config.overlap}x · ${c.config.windowType} · DW ${Math.round(c.config.dryWet * 100)}%`;

    const bm = c.baselineMetrics;
    const cm = c.currentMetrics;
    const d = c.delta;

    const rows = [
      {
        label: 'RMS Total (dB)',
        base: `${bm.rmsDb.toFixed(2)} dB`,
        curr: `${cm.rmsDb.toFixed(2)} dB`,
        diff: `${d.rmsDeltaDb > 0 ? '+' : ''}${d.rmsDeltaDb.toFixed(2)} dB`,
        cls: Math.abs(d.rmsDeltaDb) < 0.05 ? 'aud-delta-zero' : 'aud-delta-changed',
      },
      {
        label: 'Pico (Linear L / R)',
        base: `${bm.peakL.toFixed(4)} / ${bm.peakR.toFixed(4)}`,
        curr: `${cm.peakL.toFixed(4)} / ${cm.peakR.toFixed(4)}`,
        diff:
          bm.peak === 0 && cm.peak > 0
            ? '+∞ dB (era mudo)'
            : `${d.peakDeltaDb > 0 ? '+' : ''}${d.peakDeltaDb.toFixed(2)} dB`,
        cls:
          bm.peak === 0 && cm.peak > 0
            ? 'aud-delta-changed'
            : Math.abs(d.peakDeltaDb) < 0.05
              ? 'aud-delta-zero'
              : 'aud-delta-changed',
      },
      {
        label: 'Crest Factor (dB)',
        base: `${bm.crestFactorDb.toFixed(2)} dB`,
        curr: `${cm.crestFactorDb.toFixed(2)} dB`,
        diff: `${(cm.crestFactorDb - bm.crestFactorDb).toFixed(2)} dB`,
        cls: '',
      },
      {
        label: 'Stereo Diff RMS (L−R)',
        base: bm.stereoDiffRms.toFixed(6),
        curr: cm.stereoDiffRms.toFixed(6),
        diff: `${(cm.stereoDiffRms - bm.stereoDiffRms).toFixed(6)}`,
        cls: Math.abs(cm.stereoDiffRms - bm.stereoDiffRms) < 1e-4 ? 'aud-delta-zero' : 'aud-delta-changed',
      },
      {
        label: 'Diferença Amostra-a-Amostra',
        base: '—',
        curr: '—',
        diff: `max=${d.maxAbsDiff.toFixed(6)} · diffRMS=${d.diffRmsDb.toFixed(1)} dB`,
        cls: d.maxAbsDiff === 0 ? 'aud-delta-zero' : 'aud-delta-changed',
      },
      {
        label: 'Amostras NaN / Inf',
        base: String(bm.nanOrInfCount),
        curr: String(cm.nanOrInfCount),
        diff: bm.nanOrInfCount === 0 && cm.nanOrInfCount === 0 ? 'OK (0)' : 'ALERTA',
        cls: bm.nanOrInfCount === 0 && cm.nanOrInfCount === 0 ? 'aud-delta-zero' : 'aud-delta-warn',
      },
    ];

    this.elInspMetricsTbody.textContent = '';
    for (const r of rows) {
      const tr = document.createElement('tr');
      const tdL = document.createElement('td');
      tdL.textContent = r.label;
      const tdB = document.createElement('td');
      tdB.className = 'num mono';
      tdB.textContent = r.base;
      const tdC = document.createElement('td');
      tdC.className = 'num mono';
      tdC.textContent = r.curr;
      const tdD = document.createElement('td');
      tdD.className = `num mono ${r.cls}`;
      tdD.textContent = r.diff;
      tr.append(tdL, tdB, tdC, tdD);
      this.elInspMetricsTbody.appendChild(tr);
    }
  }

  syncReviewUi(caseId) {
    const rev = this.getReview(caseId);
    this.elReviewNotes.value = rev.notes || '';
    this.verdictButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.verdict === rev.verdict));
    });
  }

  ensureAudioContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);

      for (const key of ['original', 'baseline', 'current']) {
        const g = this.ctx.createGain();
        g.gain.value = key === this.activeSource ? 1 : 0;
        g.connect(this.masterGain);
        this.sourceGains[key] = g;
      }
    }
    return this.ctx;
  }

  async fetchAndDecode(relPath) {
    const url = `/${relPath.replace(/^\/+/, '')}`;
    if (this.bufferCache.has(url)) {
      return this.bufferCache.get(url);
    }
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Falha ao carregar ${url} (HTTP ${resp.status})`);
    }
    const arrayBuf = await resp.arrayBuffer();
    const ctx = this.ensureAudioContext();
    const audioBuf = await ctx.decodeAudioData(arrayBuf);
    this.bufferCache.set(url, audioBuf);
    return audioBuf;
  }

  async loadCaseBuffers(c) {
    const gen = ++this.loadGen;
    this.activeBuffers = null;
    this.elBtnPlay.disabled = true;
    this.elInspAudioStatus.textContent = 'Carregando WAVs...';

    try {
      const [original, baseline, current] = await Promise.all([
        this.fetchAndDecode(c.originalWavPath),
        this.fetchAndDecode(c.baselineWavPath),
        this.fetchAndDecode(c.currentWavPath),
      ]);
      if (gen !== this.loadGen) return;

      this.durationSec = Math.min(original.duration, baseline.duration, current.duration);
      this.activeBuffers = { original, baseline, current, duration: this.durationSec };
      this.elScrub.max = this.durationSec.toFixed(2);
      this.elScrub.value = '0';
      this.updateTimeReadout(0);
      this.elBtnPlay.disabled = false;
      this.elInspAudioStatus.textContent = `3 WAVs prontos (${this.durationSec.toFixed(2)}s)`;
    } catch (err) {
      if (gen !== this.loadGen) return;
      this.elInspAudioStatus.textContent = `Erro WAV: ${err.message}`;
    }
  }

  setActiveSource(sourceKey) {
    if (!['original', 'baseline', 'current'].includes(sourceKey)) return;
    this.activeSource = sourceKey;
    this.abButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.source === sourceKey));
    });

    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const key of ['original', 'baseline', 'current']) {
        const g = this.sourceGains[key];
        if (!g) continue;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.linearRampToValueAtTime(key === sourceKey ? 1.0 : 0.0, now + 0.012);
      }
    }
  }

  async togglePlay() {
    if (!this.activeBuffers) return;
    if (this.isPlaying) {
      this.stopPlayback(true);
    } else {
      const ctx = this.ensureAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.startPlayback(this.playOffsetSec >= this.durationSec - 0.02 ? 0 : this.playOffsetSec);
    }
  }

  toggleLoop() {
    this.isLooping = !this.isLooping;
    this.elBtnLoop.setAttribute('aria-pressed', String(this.isLooping));
    this.elBtnLoop.classList.toggle('aud-btn-active', this.isLooping);
    this.elBtnLoop.textContent = `Loop: ${this.isLooping ? 'On' : 'Off'}`;
    for (const key of ['original', 'baseline', 'current']) {
      if (this.sourceNodes[key]) {
        this.sourceNodes[key].loop = this.isLooping;
      }
    }
  }

  startPlayback(offsetSec) {
    if (!this.activeBuffers) return;
    const ctx = this.ensureAudioContext();
    this.stopSourceNodes();

    const startAt = ctx.currentTime + 0.015;
    const clampedOffset = Math.max(0, Math.min(offsetSec, Math.max(0, this.durationSec - 0.01)));

    for (const key of ['original', 'baseline', 'current']) {
      const node = ctx.createBufferSource();
      node.buffer = this.activeBuffers[key];
      node.loop = this.isLooping;
      node.loopStart = 0;
      node.loopEnd = this.durationSec;
      node.connect(this.sourceGains[key]);
      node.start(startAt, clampedOffset);
      this.sourceNodes[key] = node;
    }

    this.sourceNodes.current.onended = () => {
      if (this.isPlaying && !this.isLooping) {
        this.stopPlayback(false);
        this.playOffsetSec = 0;
        this.elScrub.value = '0';
        this.updateTimeReadout(0);
      }
    };

    this.playStartCtxTime = startAt;
    this.playOffsetSec = clampedOffset;
    this.isPlaying = true;
    this.elBtnPlay.textContent = 'Stop';
    this.setActiveSource(this.activeSource);
    this.startProgressLoop();
  }

  stopSourceNodes() {
    for (const key of ['original', 'baseline', 'current']) {
      const node = this.sourceNodes[key];
      if (node) {
        node.onended = null;
        try {
          node.stop();
        } catch {
          // Already stopped
        }
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
        this.sourceNodes[key] = null;
      }
    }
  }

  stopPlayback(preserveOffset = true) {
    if (this.isPlaying && preserveOffset && this.ctx) {
      const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      this.playOffsetSec = this.isLooping
        ? (this.playOffsetSec + elapsed) % this.durationSec
        : Math.min(this.durationSec, this.playOffsetSec + elapsed);
    }
    this.stopSourceNodes();
    this.isPlaying = false;
    this.elBtnPlay.textContent = 'Play';
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  seekTo(targetSec) {
    const clamped = Math.max(0, Math.min(targetSec, this.durationSec));
    this.playOffsetSec = clamped;
    this.updateTimeReadout(clamped);
    if (this.isPlaying) {
      this.startPlayback(clamped);
    }
  }

  updateTimeReadout(sec) {
    this.elDeckTime.textContent = `${sec.toFixed(2)} / ${this.durationSec.toFixed(2)}s`;
  }

  startProgressLoop() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
      const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      const pos = this.isLooping
        ? (this.playOffsetSec + elapsed) % this.durationSec
        : Math.min(this.durationSec, this.playOffsetSec + elapsed);
      this.elScrub.value = pos.toFixed(2);
      this.updateTimeReadout(pos);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  exportReviewJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      baselineSha256: this.comparison?.baselineSha256 || null,
      currentSha256: this.comparison?.currentSha256 || null,
      cases: this.cases.map((c) => ({
        id: c.id,
        name: c.name,
        classification: c.classification,
        delta: c.delta,
        review: this.getReview(c.id),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spectral-lab-m1-audition-review.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

new AuditionApp();
