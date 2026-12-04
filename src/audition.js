/**
 * Spectral Lab — M1.1 A/B Audition Lab Engine & Inspector
 * Loads ./regression-audio/comparison.json using subpath-safe relative URLs and provides:
 *   - Synchronized glitch-free A/B switching (Original Dry / Pre-M1 Baseline / Current M1.1)
 *   - Audition-only latency compensation & loudness matching (strictly playback-only)
 *   - 10 priority audition cases + transition audition cases
 *   - Provenance & mismatch verification
 *   - 6-option manual human evaluation taxonomy (never auto-assigned)
 */

import { M81CreativeLabUI } from './audition/m8-1-lab-ui.js';

const STORAGE_KEY = 'spectral-lab-m1-1-audition-notes-v2';

export const PRIORITY_CASE_IDS = new Set([
  'preset-liquid-mirror-arp',
  'preset-broken-codec-lofi',
  'preset-shimmering-drone',
  'preset-tubular-bell-stretch',
  'mod-pitch',
  'mod-warp',
  'mod-vocoder-stereo',
  'mod-pan',
  'mod-blur',
  'mod-delay',
]);

export const HUMAN_VERDICT_META = {
  not_evaluated: { label: 'Não avaliado', short: 'Não avaliado', cls: 'aud-tag-pending' },
  baseline_preferred: { label: 'Baseline preferida', short: 'Baseline pref.', cls: 'aud-tag-smooth' },
  current_preferred: { label: 'Versão atual preferida', short: 'Atual pref.', cls: 'aud-tag-unchanged' },
  equivalent: { label: 'Equivalentes', short: 'Equivalentes', cls: 'aud-tag-bugfix' },
  interesting_different: {
    label: 'Diferença interessante, mas não necessariamente melhor',
    short: 'Diferente',
    cls: 'aud-tag-priority',
  },
  perceptual_regression: { label: 'Regressão perceptual', short: 'Regressão', cls: 'aud-tag-review' },
  m3_musically_interesting: { label: 'Musicalmente interessante', short: 'Musical ★', cls: 'aud-tag-unchanged' },
  m3_needs_refinement: { label: 'Interessante, mas necessita refinamento', short: 'Refinar', cls: 'aud-tag-priority' },
  m3_niche_useful: { label: 'Útil apenas em aplicações específicas', short: 'Específico', cls: 'aud-tag-smooth' },
  m3_redundant: { label: 'Redundante com outro modo', short: 'Redundante', cls: 'aud-tag-pending' },
  m3_unstable: { label: 'Instável ou desagradável', short: 'Instável', cls: 'aud-tag-review' },
};

function toRelativeAssetUrl(relPath) {
  if (!relPath) return null;
  const cleaned = String(relPath).replace(/^\/+/, '');
  return `./${cleaned}`;
}

function computeBufferRms(audioBuffer) {
  if (!audioBuffer || audioBuffer.length === 0) return 0;
  const channels = audioBuffer.numberOfChannels;
  let sumSq = 0;
  let count = 0;
  for (let ch = 0; ch < channels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      sumSq += s * s;
    }
    count += data.length;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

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

    // Audition-only listening assists (never modify WAVs or objective metrics)
    this.latencyCompEnabled = false;
    this.loudnessMatchEnabled = false;
    this.sourceTrimGains = { original: 1, baseline: 1, current: 1 };
    this.sourceTrimDb = { original: 0, baseline: 0, current: 0 };

    // Web Audio synchronized A/B engine
    this.ctx = null;
    this.masterGain = null;
    this.sourceGains = { original: null, baseline: null, current: null };
    this.sourceNodes = { original: null, baseline: null, current: null };
    this.bufferCache = new Map();
    this.activeBuffers = null; // { original, baseline, current, duration, latencySec }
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
    this.elMismatchBanner = document.getElementById('aud-mismatch-banner');
    this.elEmpty = document.getElementById('aud-empty-state');
    this.elEmptyMsg = document.getElementById('aud-empty-message');
    this.elDeck = document.getElementById('aud-deck');
    this.elMain = document.getElementById('aud-main');

    this.elMetaBaseSha = document.getElementById('meta-base-sha');
    this.elMetaCurrSha = document.getElementById('meta-curr-sha');
    this.elMetaPrecision = document.getElementById('meta-precision');
    this.elMetaReviewCount = document.getElementById('meta-review-count');

    this.elDeckCaseName = document.getElementById('deck-case-name');
    this.elDeckPriorityBadge = document.getElementById('deck-priority-badge');
    this.elDeckCaseSub = document.getElementById('deck-case-sub');
    this.elBtnPlay = document.getElementById('btn-play-toggle');
    this.elBtnLoop = document.getElementById('btn-loop-toggle');
    this.elScrub = document.getElementById('input-scrub');
    this.elDeckTime = document.getElementById('deck-time');
    this.elVol = document.getElementById('input-vol');
    this.elBtnExport = document.getElementById('btn-export-review');

    this.elBtnLatencyComp = document.getElementById('btn-latency-comp');
    this.elBtnLoudnessMatch = document.getElementById('btn-loudness-match');
    this.elListenAssistNote = document.getElementById('listen-assist-note');
    this.elDlOriginal = document.getElementById('dl-original');
    this.elDlBaseline = document.getElementById('dl-baseline');
    this.elDlCurrent = document.getElementById('dl-current');

    this.elCasesCount = document.getElementById('cases-count-label');
    this.elCasesTbody = document.getElementById('cases-tbody');
    this.elSelectDelta = document.getElementById('select-delta-filter');
    this.elSearch = document.getElementById('input-search');

    this.elInspAudioStatus = document.getElementById('inspector-audio-status');
    this.elInspClass = document.getElementById('insp-classification');
    this.elInspNote = document.getElementById('insp-expected-note');
    this.elInspCaseWarning = document.getElementById('insp-case-warning');
    this.elInspSignal = document.getElementById('insp-signal');
    this.elInspSidechain = document.getElementById('insp-sidechain');
    this.elInspStft = document.getElementById('insp-stft');
    this.elInspFilesDetail = document.getElementById('insp-files-detail');
    this.elInspMetricsTbody = document.getElementById('insp-metrics-tbody');

    this.elInspVerdictBadge = document.getElementById('insp-verdict-badge');
    this.elSelectVerdict = document.getElementById('select-human-verdict');
    this.elReviewNotes = document.getElementById('input-review-notes');
    this.elReviewSavedStatus = document.getElementById('review-saved-status');

    this.abButtons = Array.from(document.querySelectorAll('.aud-ab-btn'));
    this.catButtons = Array.from(document.querySelectorAll('.aud-seg-btn[data-cat]'));
  }

  bindEvents() {
    this.abButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!btn.disabled) this.setActiveSource(btn.dataset.source);
      });
    });

    this.catButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filterCategory = btn.dataset.cat || 'all';
        this.catButtons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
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

    this.elBtnLatencyComp.addEventListener('click', () => this.toggleLatencyCompensation());
    this.elBtnLoudnessMatch.addEventListener('click', () => this.toggleLoudnessMatching());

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

    this.elSelectVerdict.addEventListener('change', () => {
      if (!this.selectedCaseId) return;
      const verdict = this.elSelectVerdict.value;
      if (HUMAN_VERDICT_META[verdict]) {
        this.updateReview(this.selectedCaseId, { verdict });
      }
    });

    this.elReviewNotes.addEventListener('input', () => {
      if (!this.selectedCaseId) return;
      this.updateReview(this.selectedCaseId, { notes: this.elReviewNotes.value });
    });

    this.elBtnExport.addEventListener('click', () => this.exportReviewJson());

    window.addEventListener('keydown', (e) => {
      if (document.body.classList.contains('mode-m81')) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      if (e.key === '1') {
        e.preventDefault();
        this.setActiveSource('original');
      } else if (e.key === '2') {
        const bBtn = this.abButtons.find((b) => b.dataset.source === 'baseline');
        if (bBtn && !bBtn.disabled) {
          e.preventDefault();
          this.setActiveSource('baseline');
        }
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
      const resp = await fetch('./regression-audio/comparison.json', { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      this.comparison = await resp.json();
      const comparedCases = Array.isArray(this.comparison.cases) ? this.comparison.cases : [];
      const transitionCases = Array.isArray(this.comparison.transitionCases)
        ? this.comparison.transitionCases
        : [];
      const m3CreativeCases = Array.isArray(this.comparison.m3CreativeCases)
        ? this.comparison.m3CreativeCases
        : [];
      const m4MemoryCases = Array.isArray(this.comparison.m4MemoryCases)
        ? this.comparison.m4MemoryCases
        : [];
      const m5ResonanceSpaceCases = Array.isArray(this.comparison.m5ResonanceSpaceCases)
        ? this.comparison.m5ResonanceSpaceCases
        : [];
      const m6ModulationCases = Array.isArray(this.comparison.m6ModulationCases)
        ? this.comparison.m6ModulationCases
        : [];
      const m7TemporalCases = Array.isArray(this.comparison.m7TemporalCases)
        ? this.comparison.m7TemporalCases
        : [];
      this.cases = [...comparedCases, ...transitionCases, ...m3CreativeCases, ...m4MemoryCases, ...m5ResonanceSpaceCases, ...m6ModulationCases, ...m7TemporalCases];

      if (this.cases.length === 0) {
        throw new Error('Nenhum caso encontrado em comparison.json');
      }

      const baseLabel = this.comparison.baselineProvenance?.dspCommit
        ? `${this.comparison.baselineSha256} (${this.comparison.baselineProvenance.dspCommit.slice(0, 7)})`
        : this.comparison.baselineSha256 || '—';
      const currLabel = this.comparison.currentProvenance?.dspCommit
        ? `${this.comparison.currentSha256} (${this.comparison.currentProvenance.dspCommit.slice(0, 7)})`
        : this.comparison.currentSha256 || '—';

      this.elMetaBaseSha.textContent = baseLabel;
      this.elMetaCurrSha.textContent = currLabel;
      this.elMetaPrecision.textContent =
        this.comparison.comparisonPrecision === 'float32'
          ? 'Float32 + PCM16'
          : 'PCM16 fallback (baseline pré-M1 sem .f32)';

      this.renderGlobalMismatchBanner();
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
      this.elEmptyMsg.textContent = `Não foi possível carregar ./regression-audio/comparison.json (${err.message}).`;
    }
  }

  renderGlobalMismatchBanner() {
    const warnings = [];
    const errors = [];

    const rawErrors = Array.isArray(this.comparison.compatibilityErrors)
      ? this.comparison.compatibilityErrors
      : [];
    const missingCount = this.cases.filter((c) => c.status === 'missing').length;
    const mismatchCount = this.cases.filter((c) => c.status === 'incompatible').length;

    if (missingCount > 0) {
      errors.push(`${missingCount} caso(s) com WAV de baseline ausente neste ambiente (sem diff numérico fabricado)`);
    }
    if (mismatchCount > 0) {
      errors.push(`${mismatchCount} caso(s) com incompatibilidade de configuração/comprimento`);
    }
    if (rawErrors.length > 0 && missingCount === 0 && mismatchCount === 0) {
      errors.push(...rawErrors.slice(0, 2));
      if (rawErrors.length > 2) {
        errors.push(`+${rawErrors.length - 2} erro(s) adicional(is)`);
      }
    } else if (rawErrors.length > 0) {
      const sample = rawErrors.slice(0, 2).join('; ');
      const rest = rawErrors.length > 2 ? ` (+${rawErrors.length - 2} no inspetor)` : '';
      errors.push(`Ex.: ${sample}${rest}`);
    }
    if (this.comparison.comparisonPrecision === 'pcm16-fallback') {
      warnings.push(
        'Comparação contra baseline pré-M1 usando WAV PCM16 (artefato imutável pré-M1 não possui .f32); o build atual gera .f32 + .wav.'
      );
    }

    if (errors.length > 0) {
      this.elMismatchBanner.hidden = false;
      this.elMismatchBanner.className = 'aud-mismatch-banner is-error';
      this.elMismatchBanner.textContent = `Incompatibilidade / Integridade: ${errors.join(' · ')}. Em um clone git, execute npm run regression:all para regenerar Baseline + Atual.`;
    } else if (warnings.length > 0) {
      this.elMismatchBanner.hidden = false;
      this.elMismatchBanner.className = 'aud-mismatch-banner';
      this.elMismatchBanner.textContent = `Aviso de Proveniência: ${warnings.join(' · ')}`;
    } else {
      this.elMismatchBanner.hidden = true;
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
    const r = this.reviews[caseId];
    if (!r || !HUMAN_VERDICT_META[r.verdict]) {
      return { verdict: 'not_evaluated', notes: r?.notes || '', updatedAt: r?.updatedAt || null };
    }
    return r;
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
    this.elReviewSavedStatus.textContent = `Avaliação salva localmente (${new Date().toLocaleTimeString('pt-BR')})`;
  }

  updateReviewSummary() {
    const total = this.cases.length;
    let evaluated = 0;
    let regressions = 0;
    for (const c of this.cases) {
      const v = this.getReview(c.id).verdict;
      if (v !== 'not_evaluated') evaluated++;
      if (v === 'perceptual_regression') regressions++;
    }
    this.elMetaReviewCount.textContent =
      regressions > 0
        ? `${evaluated}/${total} avaliados · ${regressions} regr.`
        : `${evaluated}/${total} avaliados`;
  }

  applyFilters() {
    this.filteredCases = this.cases.filter((c) => {
      if (this.filterCategory === 'priority') {
        if (c.category === 'transition') return false;
        if (!PRIORITY_CASE_IDS.has(c.id) && !c.priority) return false;
      } else if (this.filterCategory !== 'all' && c.category !== this.filterCategory) {
        return false;
      }

      const maxDiff = c.delta?.maxAbsDiff;
      const hasIssue = c.status === 'missing' || c.status === 'incompatible';
      if (this.filterDelta === 'changed' && (maxDiff === 0 || maxDiff === null || maxDiff === undefined)) {
        return false;
      }
      if (this.filterDelta === 'identical' && maxDiff !== 0) {
        return false;
      }
      if (this.filterDelta === 'issues' && !hasIssue) {
        return false;
      }

      if (this.searchQuery) {
        const hay = `${c.id} ${c.name} ${c.signalId} ${c.classification || ''}`.toLowerCase();
        if (!hay.includes(this.searchQuery)) return false;
      }
      return true;
    });

    this.elCasesCount.textContent = `${this.filteredCases.length} de ${this.cases.length} casos`;
    this.renderCasesTable();
  }

  classifyBadge(c) {
    if (c.status === 'missing') return { label: 'Ausente', cls: 'aud-tag-review' };
    if (c.status === 'incompatible') return { label: 'Incompatível', cls: 'aud-tag-review' };
    if (c.category === 'transition') return { label: 'Transição M1.1', cls: 'aud-tag-priority' };
    if (c.category === 'm3-creative') return { label: 'M3 Criativo', cls: 'aud-tag-smooth' };
    if (c.category === 'm4-memory-bloom') return { label: 'M4 Memory/Bloom', cls: 'aud-tag-smooth' };
    if (c.category === 'm5-resonance-space') return { label: 'M5 Resonance/Space', cls: 'aud-tag-smooth' };
    if (c.category === 'm6-modulation-sequencing') return { label: 'M6 Modulação', cls: 'aud-tag-priority' };
    if (c.category === 'm7-spectral-time-transformation') return { label: 'M7 Tempo/Transf.', cls: 'aud-tag-priority' };

    const maxDiff = c.delta?.maxAbsDiff;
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

      const nameRow = document.createElement('span');
      nameRow.className = 'aud-case-name-row';

      const spanName = document.createElement('span');
      spanName.className = 'aud-case-name';
      spanName.textContent = c.name;
      nameRow.appendChild(spanName);

      if (PRIORITY_CASE_IDS.has(c.id) || c.priority) {
        const pTag = document.createElement('span');
        pTag.className = 'aud-tag aud-tag-priority';
        pTag.textContent = 'P1';
        nameRow.appendChild(pTag);
      }

      const spanId = document.createElement('span');
      spanId.className = 'aud-case-id mono';
      spanId.textContent = `${c.id} · ${c.signalId}`;

      btn.appendChild(nameRow);
      btn.appendChild(spanId);
      tdName.appendChild(btn);

      const tdRms = document.createElement('td');
      tdRms.className = 'num mono';
      const rmsD = c.delta?.rmsDeltaDb;
      tdRms.textContent =
        typeof rmsD === 'number' && Number.isFinite(rmsD)
          ? `${rmsD > 0 ? '+' : ''}${rmsD.toFixed(2)} dB`
          : '—';

      const tdMax = document.createElement('td');
      tdMax.className = 'num mono';
      const maxD = c.delta?.maxAbsDiff;
      tdMax.textContent =
        typeof maxD === 'number' && Number.isFinite(maxD) ? maxD.toFixed(4) : '—';

      const tdClass = document.createElement('td');
      const badge = this.classifyBadge(c);
      const spanClass = document.createElement('span');
      spanClass.className = `aud-tag ${badge.cls}`;
      spanClass.textContent = badge.label;
      tdClass.appendChild(spanClass);

      const tdStatus = document.createElement('td');
      const rev = this.getReview(c.id);
      const vMeta = HUMAN_VERDICT_META[rev.verdict] || HUMAN_VERDICT_META.not_evaluated;
      const spanStatus = document.createElement('span');
      spanStatus.className = `aud-tag ${vMeta.cls}`;
      spanStatus.textContent = vMeta.short;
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
    this.updateDownloadLinks(found);

    const hasBaseline = Boolean(found.baselineWavPath);
    const baselineBtn = this.abButtons.find((b) => b.dataset.source === 'baseline');
    if (baselineBtn) {
      baselineBtn.disabled = !hasBaseline;
      if (!hasBaseline && this.activeSource === 'baseline') {
        this.activeSource = 'current';
      }
    }

    this.elDeckCaseName.textContent = found.name;
    this.elDeckPriorityBadge.hidden = !(PRIORITY_CASE_IDS.has(found.id) || found.priority);
    this.elDeckCaseSub.textContent = `${found.signalDescription || found.signalId} · FFT ${found.config.fftSize} · ${found.config.overlap}x · ${found.config.windowType}`;

    await this.loadCaseBuffers(found);
    if (wasPlaying && this.selectedCaseId === caseId && this.activeBuffers && !document.body.classList.contains('mode-m81')) {
      this.startPlayback(0);
    }
  }

  updateDownloadLinks(c) {
    const setLink = (el, relPath, suffix) => {
      if (relPath) {
        el.href = toRelativeAssetUrl(relPath);
        el.download = `${c.id}-${suffix}.wav`;
        el.classList.remove('is-disabled');
        el.removeAttribute('aria-disabled');
      } else {
        el.href = '#';
        el.classList.add('is-disabled');
        el.setAttribute('aria-disabled', 'true');
      }
    };
    setLink(this.elDlOriginal, c.originalWavPath, 'dry');
    setLink(this.elDlBaseline, c.baselineWavPath, 'baseline-pre-m1');
    setLink(this.elDlCurrent, c.currentWavPath, 'current-m1-1');
  }

  renderInspector(c) {
    this.elInspClass.textContent = c.classification || 'Classificação';
    this.elInspNote.textContent = c.expectedChangeNote || '—';
    this.elInspSignal.textContent = `${c.signalId} (${c.signalDescription || ''})`;
    this.elInspSidechain.textContent = c.sidechainId || 'Nenhum';
    this.elInspStft.textContent = `N=${c.config.fftSize} · ${c.config.overlap}x · ${c.config.windowType} · DW ${Math.round((c.config.dryWet ?? 1) * 100)}% · lat=${c.config.latencySamples ?? c.config.fftSize - 1} smp`;

    if (c.status === 'missing' || c.status === 'incompatible') {
      this.elInspCaseWarning.hidden = false;
      this.elInspCaseWarning.textContent = `Atenção (${c.status}): ${c.errorMessage || 'Arquivo ausente ou configuração incompatível.'}`;
    } else {
      this.elInspCaseWarning.hidden = true;
    }

    const filesLines = [
      `Dry: ${c.originalWavPath || '—'}`,
      `Baseline: ${c.baselineWavPath || 'N/A (caso exclusivo de transição M1.1)'}`,
      `Atual: ${c.currentWavPath || '—'}`,
      `Precisão de diff: ${c.comparisonPrecision || this.comparison?.comparisonPrecision || 'N/A'}`,
    ];
    this.elInspFilesDetail.textContent = filesLines.join(' | ');

    const bm = c.baselineMetrics;
    const cm = c.currentMetrics;
    const d = c.delta;

    const fmt = (val, digits = 2, suffix = '') =>
      typeof val === 'number' && Number.isFinite(val) ? `${val.toFixed(digits)}${suffix}` : '—';

    const rows = [
      {
        label: 'RMS Total (dB)',
        base: bm ? fmt(bm.rmsDb, 2, ' dB') : '—',
        curr: cm ? fmt(cm.rmsDb, 2, ' dB') : '—',
        diff:
          d && typeof d.rmsDeltaDb === 'number'
            ? `${d.rmsDeltaDb > 0 ? '+' : ''}${d.rmsDeltaDb.toFixed(2)} dB`
            : '—',
        cls:
          !d || d.rmsDeltaDb === null
            ? ''
            : Math.abs(d.rmsDeltaDb) < 0.05
              ? 'aud-delta-zero'
              : 'aud-delta-changed',
      },
      {
        label: 'Pico (Linear L / R)',
        base: bm ? `${bm.peakL.toFixed(4)} / ${bm.peakR.toFixed(4)}` : '—',
        curr: cm ? `${cm.peakL.toFixed(4)} / ${cm.peakR.toFixed(4)}` : '—',
        diff:
          bm && cm && bm.peak === 0 && cm.peak > 0
            ? '+∞ dB (era mudo)'
            : d && typeof d.peakDeltaDb === 'number'
              ? `${d.peakDeltaDb > 0 ? '+' : ''}${d.peakDeltaDb.toFixed(2)} dB`
              : '—',
        cls:
          bm && cm && bm.peak === 0 && cm.peak > 0
            ? 'aud-delta-changed'
            : d && typeof d.peakDeltaDb === 'number' && Math.abs(d.peakDeltaDb) < 0.05
              ? 'aud-delta-zero'
              : 'aud-delta-changed',
      },
      {
        label: 'Crest Factor (dB)',
        base: bm ? fmt(bm.crestFactorDb, 2, ' dB') : '—',
        curr: cm ? fmt(cm.crestFactorDb, 2, ' dB') : '—',
        diff: bm && cm ? `${(cm.crestFactorDb - bm.crestFactorDb).toFixed(2)} dB` : '—',
        cls: '',
      },
      {
        label: 'Stereo Diff RMS (L−R)',
        base: bm ? bm.stereoDiffRms.toFixed(6) : '—',
        curr: cm ? cm.stereoDiffRms.toFixed(6) : '—',
        diff: bm && cm ? `${(cm.stereoDiffRms - bm.stereoDiffRms).toFixed(6)}` : '—',
        cls:
          bm && cm
            ? Math.abs(cm.stereoDiffRms - bm.stereoDiffRms) < 1e-4
              ? 'aud-delta-zero'
              : 'aud-delta-changed'
            : '',
      },
      {
        label: 'Diff Float32 Bruto',
        base: '—',
        curr: '—',
        diff: c.float32Diff
          ? `max=${c.float32Diff.maxAbsDiff.toFixed(6)} · RMS=${c.float32Diff.diffRmsDb.toFixed(1)} dB`
          : 'N/A (PCM16 fallback / sem .f32)',
        cls: c.float32Diff
          ? c.float32Diff.maxAbsDiff === 0
            ? 'aud-delta-zero'
            : 'aud-delta-changed'
          : 'aud-delta-warn',
      },
      {
        label: 'Diff WAV PCM16',
        base: '—',
        curr: '—',
        diff:
          d && typeof d.maxAbsDiff === 'number'
            ? `max=${d.maxAbsDiff.toFixed(6)} · RMS=${d.diffRmsDb.toFixed(1)} dB`
            : '—',
        cls:
          !d || d.maxAbsDiff === null
            ? 'aud-delta-err'
            : d.maxAbsDiff === 0
              ? 'aud-delta-zero'
              : 'aud-delta-changed',
      },
      {
        label: 'Amostras NaN / Inf',
        base: bm ? String(bm.nanOrInfCount) : '—',
        curr: cm ? String(cm.nanOrInfCount) : '—',
        diff:
          (!bm || bm.nanOrInfCount === 0) && (!cm || cm.nanOrInfCount === 0) ? 'OK (0)' : 'ALERTA',
        cls:
          (!bm || bm.nanOrInfCount === 0) && (!cm || cm.nanOrInfCount === 0)
            ? 'aud-delta-zero'
            : 'aud-delta-err',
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
    this.elSelectVerdict.value = rev.verdict;
    this.elReviewNotes.value = rev.notes || '';
    const vMeta = HUMAN_VERDICT_META[rev.verdict] || HUMAN_VERDICT_META.not_evaluated;
    this.elInspVerdictBadge.className = `aud-tag ${vMeta.cls}`;
    this.elInspVerdictBadge.textContent = vMeta.label;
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
    if (!relPath) return null;
    const url = toRelativeAssetUrl(relPath);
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

  computeLoudnessTrims() {
    this.sourceTrimGains = { original: 1, baseline: 1, current: 1 };
    this.sourceTrimDb = { original: 0, baseline: 0, current: 0 };
    if (!this.activeBuffers || !this.loudnessMatchEnabled) {
      this.updateListenAssistNote();
      return;
    }

    const refBuf = this.activeBuffers.current || this.activeBuffers.original;
    const targetRms = computeBufferRms(refBuf);
    if (targetRms < 1e-6) {
      this.updateListenAssistNote();
      return;
    }

    const maxGain = Math.pow(10, 12 / 20); // +12 dB clamp
    const minGain = Math.pow(10, -12 / 20); // -12 dB clamp
    for (const key of ['original', 'baseline', 'current']) {
      const buf = this.activeBuffers[key];
      if (!buf) continue;
      const rms = computeBufferRms(buf);
      if (rms > 1e-6) {
        const rawGain = targetRms / rms;
        const clamped = Math.max(minGain, Math.min(maxGain, rawGain));
        this.sourceTrimGains[key] = clamped;
        this.sourceTrimDb[key] = 20 * Math.log10(clamped);
      }
    }
    this.updateListenAssistNote();
  }

  updateListenAssistNote() {
    const parts = [];
    if (this.latencyCompEnabled && this.activeBuffers) {
      parts.push(`Latência -${(this.activeBuffers.latencySec * 1000).toFixed(1)} ms em Wet`);
    }
    if (this.loudnessMatchEnabled) {
      const d = this.sourceTrimDb;
      parts.push(
        `Trim RMS: Dry ${d.original >= 0 ? '+' : ''}${d.original.toFixed(1)} dB · Base ${d.baseline >= 0 ? '+' : ''}${d.baseline.toFixed(1)} dB · Atual ${d.current >= 0 ? '+' : ''}${d.current.toFixed(1)} dB`
      );
    }
    this.elListenAssistNote.textContent =
      parts.length > 0
        ? `[Somente escuta] ${parts.join(' | ')}`
        : 'Somente escuta (não altera WAVs nem métricas objetivas)';
  }

  toggleLatencyCompensation() {
    this.latencyCompEnabled = !this.latencyCompEnabled;
    this.elBtnLatencyComp.setAttribute('aria-pressed', String(this.latencyCompEnabled));
    this.elBtnLatencyComp.classList.toggle('aud-btn-active', this.latencyCompEnabled);
    this.elBtnLatencyComp.textContent = `Compensar Latência: ${this.latencyCompEnabled ? 'On' : 'Off'}`;
    this.updateListenAssistNote();
    if (this.isPlaying) {
      const pos = this.getCurrentPlayPos();
      this.startPlayback(pos);
    }
  }

  toggleLoudnessMatching() {
    this.loudnessMatchEnabled = !this.loudnessMatchEnabled;
    this.elBtnLoudnessMatch.setAttribute('aria-pressed', String(this.loudnessMatchEnabled));
    this.elBtnLoudnessMatch.classList.toggle('aud-btn-active', this.loudnessMatchEnabled);
    this.elBtnLoudnessMatch.textContent = `Igualar Loudness: ${this.loudnessMatchEnabled ? 'On' : 'Off'}`;
    this.computeLoudnessTrims();
    this.setActiveSource(this.activeSource);
  }

  async loadCaseBuffers(c) {
    const gen = ++this.loadGen;
    this.activeBuffers = null;
    this.elBtnPlay.disabled = true;
    this.elInspAudioStatus.textContent = 'Carregando WAVs...';

    const baselineBtn = this.abButtons.find((b) => b.dataset.source === 'baseline');

    try {
      const fetchOptional = async (relPath) => {
        if (!relPath) return null;
        try {
          return await this.fetchAndDecode(relPath);
        } catch {
          return null;
        }
      };

      const [original, baseline, current] = await Promise.all([
        fetchOptional(c.originalWavPath),
        fetchOptional(c.baselineWavPath),
        fetchOptional(c.currentWavPath),
      ]);
      if (gen !== this.loadGen) return;

      if (baselineBtn) {
        baselineBtn.disabled = !baseline;
        if (!baseline && this.activeSource === 'baseline') {
          this.activeSource = current ? 'current' : 'original';
        }
      }

      const available = [original, baseline, current].filter(Boolean);
      if (available.length === 0) {
        throw new Error('Nenhum arquivo WAV disponível');
      }
      this.durationSec = Math.min(...available.map((b) => b.duration));
      const sr = c.config?.sampleRate || current?.sampleRate || 48000;
      const latSamples = c.config?.latencySamples ?? ((c.config?.fftSize || 2048) - 1);
      const latencySec = Math.max(0, Math.min(latSamples / sr, this.durationSec * 0.25));

      this.activeBuffers = { original, baseline, current, duration: this.durationSec, latencySec };
      this.computeLoudnessTrims();

      this.elScrub.max = this.durationSec.toFixed(2);
      this.elScrub.value = '0';
      this.updateTimeReadout(0);
      this.elBtnPlay.disabled = false;
      this.elInspAudioStatus.textContent = baseline
        ? `3 WAVs prontos (${this.durationSec.toFixed(2)}s)`
        : `${available.length} WAVs prontos (Baseline ausente neste ambiente)`;
    } catch (err) {
      if (gen !== this.loadGen) return;
      this.elInspAudioStatus.textContent = `Erro WAV: ${err.message}`;
    }
  }

  setActiveSource(sourceKey) {
    if (!['original', 'baseline', 'current'].includes(sourceKey)) return;
    if (sourceKey === 'baseline' && this.activeBuffers && !this.activeBuffers.baseline) return;

    this.activeSource = sourceKey;
    this.abButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.source === sourceKey));
    });

    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const key of ['original', 'baseline', 'current']) {
        const g = this.sourceGains[key];
        if (!g) continue;
        const targetGain = key === sourceKey ? (this.sourceTrimGains[key] ?? 1.0) : 0.0;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.linearRampToValueAtTime(targetGain, now + 0.012);
      }
    }
  }

  getCurrentPlayPos() {
    if (!this.isPlaying || !this.ctx) return this.playOffsetSec;
    const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
    const loopLen = this.getEffectiveLoopDuration();
    return this.isLooping
      ? (this.playOffsetSec + elapsed) % loopLen
      : Math.min(loopLen, this.playOffsetSec + elapsed);
  }

  getEffectiveLoopDuration() {
    if (!this.activeBuffers) return this.durationSec;
    return this.latencyCompEnabled
      ? Math.max(0.1, this.durationSec - this.activeBuffers.latencySec)
      : this.durationSec;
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
      const maxPos = this.getEffectiveLoopDuration();
      this.startPlayback(this.playOffsetSec >= maxPos - 0.02 ? 0 : this.playOffsetSec);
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
    const loopLen = this.getEffectiveLoopDuration();
    const clampedOffset = Math.max(0, Math.min(offsetSec, Math.max(0, loopLen - 0.01)));
    const latOffset = this.latencyCompEnabled ? this.activeBuffers.latencySec : 0;

    for (const key of ['original', 'baseline', 'current']) {
      const buf = this.activeBuffers[key];
      if (!buf) continue;
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.loop = this.isLooping;
      const isWet = key !== 'original';
      const loopStart = isWet ? latOffset : 0;
      const loopEnd = Math.min(buf.duration, loopStart + loopLen);
      node.loopStart = loopStart;
      node.loopEnd = loopEnd;
      node.connect(this.sourceGains[key]);
      const srcOffset = Math.min(Math.max(0, loopEnd - 0.005), loopStart + clampedOffset);
      node.start(startAt, srcOffset);
      this.sourceNodes[key] = node;
    }

    const primaryNode = this.sourceNodes.current || this.sourceNodes.original;
    if (primaryNode) {
      primaryNode.onended = () => {
        if (this.isPlaying && !this.isLooping) {
          this.stopPlayback(false);
          this.playOffsetSec = 0;
          this.elScrub.value = '0';
          this.updateTimeReadout(0);
        }
      };
    }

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
      this.playOffsetSec = this.getCurrentPlayPos();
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
    const loopLen = this.getEffectiveLoopDuration();
    const clamped = Math.max(0, Math.min(targetSec, loopLen));
    this.playOffsetSec = clamped;
    this.updateTimeReadout(clamped);
    if (this.isPlaying) {
      this.startPlayback(clamped);
    }
  }

  updateTimeReadout(sec) {
    const loopLen = this.getEffectiveLoopDuration();
    this.elDeckTime.textContent = `${sec.toFixed(2)} / ${loopLen.toFixed(2)}s`;
  }

  startProgressLoop() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
      const pos = this.getCurrentPlayPos();
      this.elScrub.value = pos.toFixed(2);
      this.updateTimeReadout(pos);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  exportReviewJson() {
    const payload = {
      schemaVersion: 'm1.1-audition-review-v2',
      exportedAt: new Date().toISOString(),
      comparisonPrecision: this.comparison?.comparisonPrecision || null,
      baselineSha256: this.comparison?.baselineSha256 || null,
      currentSha256: this.comparison?.currentSha256 || null,
      baselineProvenance: this.comparison?.baselineProvenance || null,
      currentProvenance: this.comparison?.currentProvenance || null,
      humanQualificationNote:
        'Avaliações perceptuais abaixo foram inseridas manualmente por um revisor humano; campos não preenchidos permanecem como not_evaluated.',
      cases: this.cases.map((c) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        priority: PRIORITY_CASE_IDS.has(c.id) || Boolean(c.priority),
        status: c.status || 'ok',
        classification: c.classification,
        delta: c.delta,
        float32Diff: c.float32Diff || null,
        review: this.getReview(c.id),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spectral-lab-m1-1-audition-review.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

window.__auditionApp = new AuditionApp();

const m81Workspace = document.getElementById('m81-workspace');
const m17Workspace = document.getElementById('m1-m7-workspace');
const btnModeM81 = document.getElementById('btn-mode-m81');
const btnModeM17 = document.getElementById('btn-mode-m17');
const metaStrip = document.getElementById('aud-meta-strip');
const btnExportReview = document.getElementById('btn-export-review');

function setLabMode(mode) {
  const isM8 = mode === 'm81';
  document.body.classList.toggle('mode-m81', isM8);
  document.body.classList.toggle('mode-legacy', !isM8);
  if (m81Workspace) m81Workspace.hidden = !isM8;
  if (m17Workspace) m17Workspace.hidden = isM8;
  if (metaStrip) metaStrip.hidden = isM8;
  if (btnExportReview) btnExportReview.hidden = isM8;
  if (btnModeM81) {
    btnModeM81.classList.toggle('is-active', isM8);
    btnModeM81.setAttribute('aria-selected', String(isM8));
  }
  if (btnModeM17) {
    btnModeM17.classList.toggle('is-active', !isM8);
    btnModeM17.setAttribute('aria-selected', String(!isM8));
  }
  if (isM8) {
    window.__auditionApp?.stopPlayback?.(true);
  } else {
    window.__m81Lab?.player?.pause?.();
  }
}

if (m81Workspace) {
  window.__m81Lab = new M81CreativeLabUI(m81Workspace, {
    isM8Active: () => document.body.classList.contains('mode-m81'),
  });
}
btnModeM81?.addEventListener('click', () => setLabMode('m81'));
btnModeM17?.addEventListener('click', () => setLabMode('legacy'));
setLabMode('m81');
