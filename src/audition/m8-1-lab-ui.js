/**
 * M8.1 Creative Qualification Lab UI Controller
 *
 * Mounts inside audition.html alongside the preserved M1–M7 Regression & Demos workspace.
 * Connects:
 * - public/audition-m8-1/manifest.generated.json (with fallback to regression manifest schema if needed)
 * - SyncAuditionPlayer (synchronized Dry/A/B/C switching, RMS matching, loop region, sequential)
 * - AuditionWaveformView (real waveform, playhead, loop region, spectrum/spectrogram)
 * - EvaluationStore + BlindSessionMapper (localStorage persistence, JSON/Markdown I/O, stale tracking)
 * - CustomAuditionController (local file decoding + Web Worker offline rendering)
 * - Contextual Manual modal (src/docs/user-guide-data.js)
 * - Open in Playground handoff (localStorage fftpg-playground-handoff-v1 -> ./index.html?handoff=m81)
 */

import { SyncAuditionPlayer } from './sync-player.js';
import { AuditionWaveformView } from './waveform-view.js';
import {
  BlindSessionMapper,
  DEEP_CRITERIA,
  EvaluationStore,
  QUICK_PREFERENCES,
  QUICK_RATINGS,
  QUICK_TAGS,
} from './evaluation-store.js';
import { CustomAuditionController } from './custom-audition.js';
import { MODULES_GUIDE, STFT_LATENCY_TABLE_48KHZ } from '../docs/user-guide-data.js';
import { VALID_MODULE_IDS } from '../dsp/registry/parameter-schema.js';

export const PLAYGROUND_HANDOFF_KEY = 'fftpg-playground-handoff-v1';

function formatTimeSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class M81CreativeLabUI {
  constructor(rootEl, options = {}) {
    this.rootEl = rootEl;
    this.manifest = null;
    this.cases = [];
    this.rounds = [];
    this.filteredCases = [];
    this.selectedCaseId = null;

    this.subTab = 'quick'; // 'progress' | 'quick' | 'deep' | 'custom'
    this.filterRound = 'all';
    this.filterModule = 'all';
    this.filterFixture = 'all';
    this.filterStatus = 'all';

    this.blindMode = false;
    this.blindMapper = new BlindSessionMapper(Date.now());
    this.store = new EvaluationStore();
    this.player = new SyncAuditionPlayer({
      onStateChange: () => this.renderPlayerState(),
      onTimeUpdate: (pos, dur) => this.renderTimeUpdate(pos, dur),
    });
    this.waveformView = null;
    this.customCtrl = new CustomAuditionController({
      getAudioContext: () => this.player._ensureContext(),
      onProgress: (msg) => this.renderCustomProgress(msg),
      onStatus: (text) => this.setCustomStatus(text),
    });

    this.customRenderActive = false;
    this.customBundleActive = false;
    this.draft = null; // working evaluation draft for current case
    this._onExternalModeCheck = options.isM8Active || (() => true);

    this.init();
  }

  async init() {
    this.renderShell();
    this.bindStaticEvents();
    await this.loadManifest();
  }

  async loadManifest() {
    try {
      const resp = await fetch('./audition-m8-1/manifest.generated.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      this.manifest = data;
      this.rounds = Array.isArray(data.rounds) ? data.rounds : [];
      this.cases = Array.isArray(data.cases) ? data.cases : [];
      this.populateFilterDropdowns();
      this.applyFilters();
      if (this.filteredCases.length > 0) {
        await this.selectCase(this.filteredCases[0].caseId);
      }
      this.renderProgressDashboard();
      this.renderCustomCaseSelect();
    } catch (err) {
      const alertEl = this.rootEl.querySelector('#m81-manifest-error');
      if (alertEl) {
        alertEl.hidden = false;
        alertEl.innerHTML = `<strong>Manifesto M8.1 não encontrado</strong> (<code>./audition-m8-1/manifest.generated.json</code>). Execute <code>npm run render:m8-1</code> antes de abrir. Erro: ${escapeHtml(err.message)}`;
      }
    }
  }

  renderShell() {
    this.rootEl.innerHTML = `
      <div id="m81-manifest-error" class="m81-alert" hidden></div>

      <nav class="m81-subnav" aria-label="Navegação do Laboratório M8.1">
        <div class="m81-subtabs" role="tablist">
          <button type="button" class="m81-tab" data-m81-tab="progress" aria-selected="false">Progress</button>
          <button type="button" class="m81-tab is-active" data-m81-tab="quick" aria-selected="true">Quick Audition</button>
          <button type="button" class="m81-tab" data-m81-tab="deep" aria-selected="false">Deep Audition</button>
          <button type="button" class="m81-tab" data-m81-tab="custom" aria-selected="false">Custom Audio</button>
        </div>
        <div class="m81-subnav-meta mono">
          <span id="m81-progress-pill">0 / 0 avaliados</span>
          <span id="m81-storage-pill" class="m81-pill-muted">Armazenamento: local</span>
        </div>
      </nav>

      <!-- PROGRESS DASHBOARD -->
      <section id="m81-view-progress" class="m81-view" hidden>
        <div class="m81-card">
          <div class="m81-card-head">
            <h2>Progresso da Qualificação Musical (M8.1)</h2>
            <div class="m81-actions-row">
              <select id="m81-export-round-select" class="m81-select" aria-label="Rodada para exportar"></select>
              <button type="button" id="m81-btn-export-round" class="m81-btn">Exportar Rodada JSON</button>
              <button type="button" id="m81-btn-export-json" class="m81-btn m81-btn-accent">Exportar Sessão JSON</button>
              <button type="button" id="m81-btn-export-md" class="m81-btn">Exportar Markdown</button>
              <label class="m81-btn m81-file-btn">
                Importar JSON
                <input type="file" id="m81-input-import-json" accept=".json,application/json" hidden />
              </label>
            </div>
          </div>
          <div id="m81-import-status" class="m81-status-msg" hidden></div>
          <div id="m81-progress-stats" class="m81-stats-grid"></div>
          <div id="m81-rounds-progress" class="m81-rounds-grid"></div>
          <div id="m81-progress-table-wrap" class="m81-table-wrap"></div>
        </div>
      </section>

      <!-- CUSTOM AUDIO WORKFLOW -->
      <section id="m81-view-custom" class="m81-view" hidden>
        <div class="m81-card">
          <div class="m81-card-head">
            <h2>Custom Audition — Suas Próprias Gravações (100% Local)</h2>
            <span class="m81-badge">Processamento Offline em Web Worker · Zero Upload</span>
          </div>
          <div class="m81-custom-grid">
            <div class="m81-field">
              <label for="m81-custom-file">1. Arquivo principal (WAV, FLAC, MP3, OGG)</label>
              <input type="file" id="m81-custom-file" accept="audio/*,.wav,.flac,.mp3,.ogg" class="m81-input" />
              <div id="m81-custom-file-info" class="m81-hint mono">Nenhum arquivo selecionado</div>
            </div>
            <div class="m81-field">
              <label for="m81-custom-sidechain">Entrada B / Sidechain (opcional — Math/Morph/Vocoder)</label>
              <input type="file" id="m81-custom-sidechain" accept="audio/*,.wav,.flac,.mp3,.ogg" class="m81-input" />
              <div id="m81-custom-sc-info" class="m81-hint mono">Opcional (usa fixture se omitido)</div>
            </div>
            <div class="m81-field">
              <label for="m81-custom-case">2. Caso / Efeito para comparar</label>
              <select id="m81-custom-case" class="m81-select"></select>
            </div>
            <div class="m81-field">
              <label>3. Trecho (máx 20 s)</label>
              <div class="m81-trim-row">
                <input type="number" id="m81-custom-start" class="m81-input mono" min="0" step="0.5" value="0" aria-label="Início em segundos" />
                <span>até</span>
                <input type="number" id="m81-custom-end" class="m81-input mono" min="0.5" step="0.5" value="10" aria-label="Fim em segundos" />
                <span>s</span>
              </div>
            </div>
          </div>
          <div id="m81-custom-cands" class="m81-custom-cands"></div>
          <div id="m81-custom-prep" class="m81-prep-box" hidden></div>
          <div class="m81-custom-controls">
            <button type="button" id="m81-btn-custom-render" class="m81-btn m81-btn-accent">Renderizar Comparação</button>
            <button type="button" id="m81-btn-custom-cancel" class="m81-btn m81-btn-danger" disabled>Cancelar Renderização</button>
            <div class="m81-progress-bar-wrap">
              <div id="m81-custom-progress-fill" class="m81-progress-fill" style="width: 0%"></div>
            </div>
            <span id="m81-custom-status" class="m81-hint mono">Pronto para carregar arquivo local.</span>
          </div>
        </div>
      </section>

      <!-- QUICK + DEEP WORKSPACE -->
      <section id="m81-view-audition" class="m81-audition-layout">
        <!-- Sidebar: Rounds & Case Filter -->
        <aside class="m81-sidebar" aria-label="Navegação por rodadas e casos">
          <div class="m81-rounds-pills" id="m81-rounds-pills"></div>
          <div class="m81-filters-stack">
            <select id="m81-filter-module" class="m81-select" aria-label="Filtrar por efeito">
              <option value="all">Todos os 24 efeitos</option>
            </select>
            <select id="m81-filter-fixture" class="m81-select" aria-label="Filtrar por fonte musical">
              <option value="all">Todas as fontes</option>
            </select>
            <select id="m81-filter-status" class="m81-select" aria-label="Filtrar por estado">
              <option value="all">Todos os estados</option>
              <option value="pending">Pendentes</option>
              <option value="evaluated">Avaliados</option>
              <option value="favorite">Favoritos</option>
              <option value="needs_refinement">Necessita refinamento</option>
              <option value="experimental">Experimental (Rodada 7)</option>
            </select>
          </div>
          <div id="m81-case-list" class="m81-case-list" role="listbox" aria-label="Lista de casos"></div>
        </aside>

        <!-- Main Audition Stage -->
        <div class="m81-stage">
          <div class="m81-case-header">
            <div>
              <div id="m81-case-round-label" class="m81-round-kicker mono">—</div>
              <h2 id="m81-case-title" class="m81-case-title">Carregando casos...</h2>
              <p id="m81-case-question" class="m81-question">—</p>
            </div>
            <div class="m81-header-tools">
              <button type="button" id="m81-btn-manual" class="m81-btn">Manual do Efeito</button>
              <button type="button" id="m81-btn-open-playground" class="m81-btn">Open in Playground</button>
            </div>
          </div>

          <!-- Synchronized Comparison Deck -->
          <div class="m81-deck">
            <div class="m81-deck-top">
              <div id="m81-candidate-switcher" class="m81-cand-switcher" role="group" aria-label="Alternar Dry e Candidatos"></div>
              <div class="m81-deck-modes">
                <button type="button" id="m81-btn-blind" class="m81-btn" aria-pressed="false">Blind: Off</button>
                <button type="button" id="m81-btn-reveal" class="m81-btn" hidden>Revelar Identidades</button>
                <button type="button" id="m81-btn-seq" class="m81-btn" aria-pressed="false" title="Alterna automaticamente entre candidatos durante a reprodução">Sequencial: Off</button>
              </div>
            </div>

            <div class="m81-canvas-wrap">
              <canvas id="m81-waveform-canvas" width="900" height="132" aria-label="Forma de onda e playhead"></canvas>
              <div class="m81-canvas-bar">
                <div class="m81-view-modes" id="m81-canvas-view-modes">
                  <button type="button" class="m81-btn-xs is-active" data-view-mode="waveform">Waveform</button>
                  <button type="button" class="m81-btn-xs" data-view-mode="spectrum">Espectro</button>
                  <button type="button" class="m81-btn-xs" data-view-mode="spectrogram">Espectrograma</button>
                </div>
                <span id="m81-align-badge" class="mono m81-hint">—</span>
              </div>
            </div>

            <div class="m81-transport-row">
              <button type="button" id="m81-btn-play" class="m81-btn m81-btn-play">PLAY</button>
              <button type="button" id="m81-btn-stop" class="m81-btn">STOP</button>
              <button type="button" id="m81-btn-loop" class="m81-btn is-active" aria-pressed="true">LOOP: ON</button>
              <span id="m81-timecode" class="m81-timecode mono">00:00.000 / 00:00.000</span>
              <div class="m81-loop-region mono">
                <label>Loop <input type="number" id="m81-loop-start" min="0" step="0.25" value="0" class="m81-num-sm" />–<input type="number" id="m81-loop-end" min="0.5" step="0.25" value="8" class="m81-num-sm" />s</label>
              </div>
              <div class="m81-vol-box">
                <label for="m81-master-vol" class="mono">Vol</label>
                <input type="range" id="m81-master-vol" min="0" max="1" step="0.02" value="0.85" />
              </div>
            </div>

            <div class="m81-loudness-row">
              <button type="button" id="m81-btn-loudness" class="m81-btn" aria-pressed="false">Loudness Matching (RMS): Off</button>
              <span id="m81-loudness-readout" class="mono m81-hint">Volumes originais sem compensação</span>
              <span id="m81-headroom-warn" class="m81-warn-badge" hidden>Headroom comum atenuado (sem clipping)</span>
            </div>
          </div>

          <!-- Quick Evaluation Panel -->
          <div class="m81-eval-card">
            <div class="m81-eval-head">
              <h3>Qual versão soa melhor?</h3>
              <span id="m81-eval-status-badge" class="m81-badge">Pendente</span>
            </div>

            <div id="m81-pref-buttons" class="m81-pref-row" role="group" aria-label="Escolha de preferência"></div>

            <div class="m81-eval-secondary">
              <div class="m81-rating-row">
                <span class="m81-label-sm">Classificação opcional:</span>
                <div id="m81-rating-buttons" class="m81-chip-row"></div>
              </div>
              <div class="m81-flags-row">
                <button type="button" id="m81-flag-fav" class="m81-chip" aria-pressed="false">★ Favorito</button>
                <button type="button" id="m81-flag-ref" class="m81-chip" aria-pressed="false">⚑ Necessita refinamento</button>
                <button type="button" id="m81-flag-exp" class="m81-chip" aria-pressed="false">⚗ Experimental</button>
              </div>
            </div>

            <div class="m81-tags-block">
              <div class="m81-label-sm">Tags rápidas (características &amp; defeitos percebidos):</div>
              <div id="m81-tags-grid" class="m81-tags-grid"></div>
            </div>

            <div class="m81-notes-block">
              <label for="m81-notes" class="m81-label-sm">Observações:</label>
              <textarea id="m81-notes" class="m81-textarea" placeholder="Ex.: A é mais natural nos acordes; B perdeu ataque; emenda perceptível em 0.5x..."></textarea>
            </div>

            <!-- Deep Audition Technical & Criteria Extension -->
            <div id="m81-deep-panel" class="m81-deep-panel" hidden>
              <h3>Critérios Contextuais (1 a 5 ou N/A)</h3>
              <div id="m81-deep-criteria" class="m81-criteria-grid"></div>

              <h3>Métricas Técnicas Medidas &amp; Recursos (Real)</h3>
              <div id="m81-deep-metrics" class="m81-table-wrap"></div>

              <div class="m81-deep-cols">
                <div>
                  <h4>Parâmetros Solicitados vs Efetivos</h4>
                  <pre id="m81-deep-params" class="m81-code mono"></pre>
                </div>
                <div>
                  <h4>Limitações &amp; Hipóteses M8.2</h4>
                  <div id="m81-deep-notes" class="m81-notes-list"></div>
                </div>
              </div>
            </div>

            <div class="m81-nav-footer">
              <button type="button" id="m81-btn-prev" class="m81-btn">← Anterior</button>
              <span class="m81-hint mono">Atalhos: Espaço=Play · 1/2/3=Candidatos · D=Dry · L=Loop · ←/→=Navegar</span>
              <button type="button" id="m81-btn-save-next" class="m81-btn m81-btn-accent">Salvar &amp; Próximo →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- Contextual Manual Modal -->
      <div id="m81-manual-modal" class="m81-modal-backdrop" hidden>
        <div class="m81-modal" role="dialog" aria-modal="true" aria-labelledby="m81-manual-title">
          <div class="m81-modal-head">
            <h3 id="m81-manual-title">Manual Contextual</h3>
            <button type="button" id="m81-btn-close-manual" class="m81-btn">Fechar</button>
          </div>
          <div id="m81-manual-body" class="m81-modal-body"></div>
        </div>
      </div>
    `;
  }

  bindStaticEvents() {
    this.rootEl.querySelectorAll('[data-m81-tab]').forEach((btn) => {
      btn.addEventListener('click', () => this.setSubTab(btn.dataset.m81Tab));
    });

    this.rootEl.querySelector('#m81-filter-module')?.addEventListener('change', (e) => {
      this.filterModule = e.target.value;
      this.applyFilters();
    });
    this.rootEl.querySelector('#m81-filter-fixture')?.addEventListener('change', (e) => {
      this.filterFixture = e.target.value;
      this.applyFilters();
    });
    this.rootEl.querySelector('#m81-filter-status')?.addEventListener('change', (e) => {
      this.filterStatus = e.target.value;
      this.applyFilters();
    });

    this.rootEl.querySelector('#m81-btn-play')?.addEventListener('click', () => this.player.togglePlay());
    this.rootEl.querySelector('#m81-btn-stop')?.addEventListener('click', () => this.player.stop());
    this.rootEl.querySelector('#m81-btn-loop')?.addEventListener('click', () => {
      this.player.setLooping(!this.player.isLooping);
    });
    this.rootEl.querySelector('#m81-btn-loudness')?.addEventListener('click', () => {
      this.player.setLoudnessMatching(!this.player.loudnessMatchEnabled);
    });
    this.rootEl.querySelector('#m81-btn-seq')?.addEventListener('click', () => {
      this.player.setSequentialMode(!this.player.sequentialEnabled, 4.0);
    });
    this.rootEl.querySelector('#m81-btn-blind')?.addEventListener('click', () => {
      this.toggleBlindMode();
    });
    this.rootEl.querySelector('#m81-btn-reveal')?.addEventListener('click', () => {
      const c = this.getCurrentCase();
      if (!c) return;
      this.blindMapper.reveal(c.caseId);
      this.renderCaseDeck();
      this.renderCaseList();
      this.renderEvaluationForm();
      this.renderDeepDetails();
      this.renderProgressDashboard();
    });
    this.rootEl.querySelector('#m81-master-vol')?.addEventListener('input', (e) => {
      this.player.setMasterVolume(Number(e.target.value) || 0);
    });

    const applyLoopRegion = () => {
      const s = Number(this.rootEl.querySelector('#m81-loop-start')?.value) || 0;
      const e = Number(this.rootEl.querySelector('#m81-loop-end')?.value) || this.player.durationSec;
      this.player.setLoopRegion(s, e);
    };
    this.rootEl.querySelector('#m81-loop-start')?.addEventListener('change', applyLoopRegion);
    this.rootEl.querySelector('#m81-loop-end')?.addEventListener('change', applyLoopRegion);

    const canvas = this.rootEl.querySelector('#m81-waveform-canvas');
    this.waveformView = new AuditionWaveformView(canvas, {
      onSeek: (sec) => this.player.seekTo(sec),
    });
    this.rootEl.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.rootEl.querySelectorAll('[data-view-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
        this.waveformView.setViewMode(btn.dataset.viewMode);
      });
    });

    this.rootEl.querySelector('#m81-flag-fav')?.addEventListener('click', () => {
      if (!this.draft) return;
      this.draft.favorite = !this.draft.favorite;
      this.persistDraft(this.draft.status === 'review_later' ? 'review_later' : 'evaluated');
      this.renderEvaluationForm();
    });
    this.rootEl.querySelector('#m81-flag-ref')?.addEventListener('click', () => {
      if (!this.draft) return;
      this.draft.needsRefinement = !this.draft.needsRefinement;
      this.persistDraft(this.draft.status === 'review_later' ? 'review_later' : 'evaluated');
      this.renderEvaluationForm();
    });
    this.rootEl.querySelector('#m81-flag-exp')?.addEventListener('click', () => {
      if (!this.draft) return;
      this.draft.experimentalFlag = !this.draft.experimentalFlag;
      this.persistDraft(this.draft.status === 'review_later' ? 'review_later' : 'evaluated');
      this.renderEvaluationForm();
    });
    this.rootEl.querySelector('#m81-notes')?.addEventListener('input', (e) => {
      if (!this.draft) return;
      this.draft.notes = e.target.value;
      this.persistDraft(this.draft.status || 'evaluated');
    });

    this.rootEl.querySelector('#m81-btn-prev')?.addEventListener('click', () => this.navigateCase(-1));
    this.rootEl.querySelector('#m81-btn-save-next')?.addEventListener('click', () => {
      if (this.draft) {
        this.persistDraft(this.draft.preferenceChoice === 'review_later' ? 'review_later' : 'evaluated');
      }
      this.navigateCase(1);
    });

    // Progress Export / Import
    this.rootEl.querySelector('#m81-btn-export-json')?.addEventListener('click', () => {
      this.downloadFile(
        `fftpg-m81-evaluations-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(this.store.exportJson(), null, 2),
        'application/json'
      );
    });
    this.rootEl.querySelector('#m81-btn-export-round')?.addEventListener('click', () => {
      const roundId = this.rootEl.querySelector('#m81-export-round-select')?.value;
      if (!roundId) return;
      this.downloadFile(
        `fftpg-m81-${roundId}.json`,
        JSON.stringify(this.store.exportJson({ roundId }), null, 2),
        'application/json'
      );
    });
    this.rootEl.querySelector('#m81-btn-export-md')?.addEventListener('click', () => {
      this.downloadFile(
        `fftpg-m81-summary-${new Date().toISOString().slice(0, 10)}.md`,
        this.store.exportMarkdownSummary(this.cases, this.manifest || {}),
        'text/markdown'
      );
    });
    this.rootEl.querySelector('#m81-input-import-json')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const res = this.store.importJson(text);
      const statusEl = this.rootEl.querySelector('#m81-import-status');
      if (statusEl) {
        statusEl.hidden = false;
        if (res.ok) {
          statusEl.className = 'm81-status-msg is-ok';
          statusEl.textContent = `Importação concluída: ${res.added} adicionadas, ${res.updated} atualizadas, ${res.archived} arquivadas (total: ${res.total}).`;
        } else {
          statusEl.className = 'm81-status-msg is-err';
          statusEl.textContent = `Erro na importação (avaliações existentes preservadas): ${res.error}`;
        }
      }
      this.renderProgressDashboard();
      this.renderCaseList();
      if (this.selectedCaseId) {
        const cur = this.getCurrentCase();
        this.loadDraftForCase(cur);
        this.renderCaseDeck();
        this.renderEvaluationForm();
        if (this.subTab === 'deep') this.renderDeepDetails();
      }
      e.target.value = '';
    });

    // Manual & Open in Playground
    this.rootEl.querySelector('#m81-btn-manual')?.addEventListener('click', () => this.openContextualManual());
    this.rootEl.querySelector('#m81-btn-close-manual')?.addEventListener('click', () => {
      this.rootEl.querySelector('#m81-manual-modal').hidden = true;
    });
    this.rootEl.querySelector('#m81-btn-open-playground')?.addEventListener('click', () => this.openInPlayground());

    // Custom Audio handlers
    this.rootEl.querySelector('#m81-custom-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const info = await this.customCtrl.loadMainAudioFile(file);
        if (!info || info.superseded) return;
        this.rootEl.querySelector('#m81-custom-file-info').textContent =
          `${info.fileName} · ${info.durationSec.toFixed(2)} s · ${info.sampleRate} Hz · ${info.channels}ch`;
        const endInput = this.rootEl.querySelector('#m81-custom-end');
        if (endInput) endInput.value = String(Math.min(10, Number(info.durationSec.toFixed(1))));
        this.updateCustomPrepWarnings();
      } catch (err) {
        this.setCustomStatus(`Erro ao decodificar áudio: ${err.message}`);
      }
    });
    this.rootEl.querySelector('#m81-custom-sidechain')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const info = await this.customCtrl.loadSidechainAudioFile(file);
        if (!info || info.superseded) return;
        this.rootEl.querySelector('#m81-custom-sc-info').textContent =
          `${info.fileName} · ${info.durationSec.toFixed(2)} s · ${info.sampleRate} Hz`;
        this.updateCustomPrepWarnings();
      } catch (err) {
        this.setCustomStatus(`Erro ao decodificar Sidechain B: ${err.message}`);
      }
    });
    this.rootEl.querySelector('#m81-custom-case')?.addEventListener('change', () => {
      this.renderCustomCandidateCheckboxes();
      this.updateCustomPrepWarnings();
    });
    this.rootEl.querySelector('#m81-btn-custom-render')?.addEventListener('click', () => this.runCustomRender());
    this.rootEl.querySelector('#m81-btn-custom-cancel')?.addEventListener('click', () => {
      this.customCtrl.cancelRender(); // finally restores controls after the Promise settles
    });

    // Keyboard shortcuts (strictly ignored inside INPUT/TEXTAREA/SELECT)
    window.addEventListener('keydown', (e) => {
      if (!this._onExternalModeCheck()) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!this.rootEl.querySelector('#m81-manual-modal')?.hidden) {
        if (e.key === 'Escape') {
          this.rootEl.querySelector('#m81-manual-modal').hidden = true;
        }
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        this.player.togglePlay();
      } else if (e.key.toLowerCase() === 'd') {
        e.preventDefault();
        this.player.setActiveTrack('dry');
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        this.player.setLooping(!this.player.isLooping);
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        const slots = this.getDisplayedSlots();
        if (slots[idx]) {
          e.preventDefault();
          this.player.setActiveTrack(slots[idx].candidateId);
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.navigateCase(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.navigateCase(-1);
      }
    });
  }

  setSubTab(tab) {
    this.subTab = tab;
    this.rootEl.querySelectorAll('[data-m81-tab]').forEach((b) => {
      const active = b.dataset.m81Tab === tab;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    this.rootEl.querySelector('#m81-view-progress').hidden = tab !== 'progress';
    this.rootEl.querySelector('#m81-view-custom').hidden = tab !== 'custom';
    this.rootEl.querySelector('#m81-view-audition').hidden = tab === 'progress' || tab === 'custom';
    const deepPanel = this.rootEl.querySelector('#m81-deep-panel');
    if (deepPanel) deepPanel.hidden = tab !== 'deep';

    if (tab === 'progress') {
      this.renderProgressDashboard();
    } else if (tab === 'deep') {
      this.renderDeepDetails();
    }
  }

  populateFilterDropdowns() {
    const roundsBox = this.rootEl.querySelector('#m81-rounds-pills');
    if (roundsBox) {
      roundsBox.innerHTML = `<button type="button" class="m81-pill is-active" data-round="all">Todas (8)</button>` +
        this.rounds.map((r) => `<button type="button" class="m81-pill" data-round="${escapeHtml(r.id)}">R${r.order}: ${escapeHtml(r.name.replace(/^Rodada \d+ — /, ''))}</button>`).join('');
      roundsBox.querySelectorAll('[data-round]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.filterRound = btn.dataset.round;
          roundsBox.querySelectorAll('[data-round]').forEach((b) => b.classList.toggle('is-active', b === btn));
          this.applyFilters();
        });
      });
    }

    const modSel = this.rootEl.querySelector('#m81-filter-module');
    if (modSel) {
      modSel.innerHTML = `<option value="all">Todos os 24 efeitos</option>` +
        VALID_MODULE_IDS.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    }

    const fixSel = this.rootEl.querySelector('#m81-filter-fixture');
    if (fixSel) {
      const fixtures = Array.from(new Set(this.cases.map((c) => c.fixture))).sort();
      fixSel.innerHTML = `<option value="all">Todas as fontes (${fixtures.length})</option>` +
        fixtures.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join('');
    }

    const expRoundSel = this.rootEl.querySelector('#m81-export-round-select');
    if (expRoundSel) {
      expRoundSel.innerHTML = this.rounds.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('');
    }
  }

  applyFilters() {
    this.filteredCases = this.cases.filter((c) => {
      if (this.filterRound !== 'all' && c.roundId !== this.filterRound) return false;
      if (this.filterModule !== 'all') {
        const matchesMod = c.module === this.filterModule || (Array.isArray(c.chain) && c.chain.includes(this.filterModule));
        if (!matchesMod) return false;
      }
      if (this.filterFixture !== 'all' && c.fixture !== this.filterFixture) return false;

      const ev = this.store.getEvaluation(c.caseId);
      if (this.filterStatus === 'pending' && ev && ev.status === 'evaluated') return false;
      if (this.filterStatus === 'evaluated' && (!ev || ev.status !== 'evaluated')) return false;
      if (this.filterStatus === 'favorite' && !ev?.favorite) return false;
      if (this.filterStatus === 'needs_refinement' && !ev?.needsRefinement) return false;
      if (this.filterStatus === 'experimental' && c.roundId !== 'round-7-experimental' && !ev?.experimentalFlag) return false;
      return true;
    });

    this.renderCaseList();
    if (this.filteredCases.length > 0 && !this.filteredCases.some((c) => c.caseId === this.selectedCaseId)) {
      this.selectCase(this.filteredCases[0].caseId);
    }
  }

  isBlindUnrevealed(caseObj) {
    return Boolean(caseObj && this.blindMode && !this.blindMapper.isRevealed(caseObj.caseId));
  }

  preferenceLabel(caseObj, evaluation, fallback = 'Avaliado') {
    if (!evaluation?.preferredCandidateId) return fallback;
    if (this.isBlindUnrevealed(caseObj)) return fallback;
    return evaluation.preferredCandidateId;
  }

  renderCaseList() {
    const listEl = this.rootEl.querySelector('#m81-case-list');
    if (!listEl) return;
    if (this.filteredCases.length === 0) {
      listEl.innerHTML = `<div class="m81-empty-list">Nenhum caso corresponde ao filtro.</div>`;
      return;
    }

    listEl.innerHTML = this.filteredCases.map((c) => {
      const ev = this.store.getEvaluation(c.caseId);
      const stale = this.store.isEvaluationStale(ev, c, this.manifest || {});
      const isSelected = c.caseId === this.selectedCaseId;
      const badgeText = !ev || ev.status === 'pending'
        ? 'Pendente'
        : stale
          ? 'Revisão alterada'
          : ev.status === 'review_later'
            ? 'Depois'
            : this.preferenceLabel(c, ev);
      const badgeCls = !ev || ev.status === 'pending' ? 'is-pending' : stale ? 'is-stale' : 'is-done';
      const target = c.module || (Array.isArray(c.chain) ? c.chain.join('→') : '');
      return `
        <button type="button" class="m81-case-item ${isSelected ? 'is-selected' : ''}" data-case-id="${escapeHtml(c.caseId)}" role="option" aria-selected="${isSelected}">
          <div class="m81-case-item-top">
            <span class="mono m81-mod-tag">${escapeHtml(target)}</span>
            <span class="m81-case-badge ${badgeCls}">${ev?.favorite ? '★ ' : ''}${escapeHtml(badgeText)}</span>
          </div>
          <div class="m81-case-item-title">${escapeHtml(c.title)}</div>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('[data-case-id]').forEach((btn) => {
      btn.addEventListener('click', () => this.selectCase(btn.dataset.caseId));
    });
  }

  getCurrentCase() {
    if (this.customBundleActive && this.player.currentCase) return this.player.currentCase;
    return this.cases.find((c) => c.caseId === this.selectedCaseId) || null;
  }

  async selectCase(caseId) {
    this.customBundleActive = false;
    this.selectedCaseId = caseId;
    const caseObj = this.cases.find((c) => c.caseId === caseId);
    if (!caseObj) return;

    this.renderCaseList();
    this.loadDraftForCase(caseObj);
    this.waveformView?.setBlindMaskVisuals(this.isBlindUnrevealed(caseObj));
    this.renderCaseDeck();
    this.renderEvaluationForm();
    if (this.subTab === 'deep') this.renderDeepDetails();

    try {
      await this.player.loadCaseFromUrls(caseObj, './');
      this.renderCaseDeck();
      this.renderDeepDetails();
    } catch (err) {
      const badge = this.rootEl.querySelector('#m81-align-badge');
      if (badge) badge.textContent = `Erro carregando áudio: ${err.message}`;
    }
  }

  navigateCase(delta) {
    if (this.filteredCases.length === 0) return;
    const idx = this.filteredCases.findIndex((c) => c.caseId === this.selectedCaseId);
    const nextIdx = (idx + delta + this.filteredCases.length) % this.filteredCases.length;
    this.selectCase(this.filteredCases[nextIdx].caseId);
  }

  getDisplayedSlots(caseObj = this.getCurrentCase()) {
    if (!caseObj) return [];
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
    if (this.blindMode) {
      return this.blindMapper.getSlots(caseObj);
    }
    return caseObj.candidates.map((c, idx) => ({
      slot: labels[idx] || `C${idx + 1}`,
      candidateId: c.id,
      candidate: c,
    }));
  }

  toggleBlindMode() {
    this.blindMode = !this.blindMode;
    const btn = this.rootEl.querySelector('#m81-btn-blind');
    if (btn) {
      btn.textContent = this.blindMode ? 'Blind: On' : 'Blind: Off';
      btn.setAttribute('aria-pressed', String(this.blindMode));
      btn.classList.toggle('is-active', this.blindMode);
    }
    this.renderCaseDeck();
    this.renderCaseList();
    this.renderEvaluationForm();
    this.renderDeepDetails();
    this.renderProgressDashboard();
  }

  renderCaseDeck() {
    const c = this.getCurrentCase();
    if (!c) return;
    const round = this.rounds.find((r) => r.id === c.roundId);
    const roundLbl = this.rootEl.querySelector('#m81-case-round-label');
    const titleEl = this.rootEl.querySelector('#m81-case-title');
    const qEl = this.rootEl.querySelector('#m81-case-question');
    const alignEl = this.rootEl.querySelector('#m81-align-badge');

    if (roundLbl) {
      roundLbl.textContent = `${round ? round.name.toUpperCase() : c.roundId} · ${c.mode === 'deep' ? 'DEEP' : 'QUICK'} · Fonte: ${c.fixture}`;
    }
    if (titleEl) {
      titleEl.textContent = this.blindMode && !this.blindMapper.isRevealed(c.caseId)
        ? `Comparação Blind — ${c.caseId}`
        : c.title;
    }
    if (qEl) qEl.textContent = c.question;
    if (alignEl) {
      const policyLabel = c.alignmentPolicy === 'stftLatencyCompensated'
        ? `Latência STFT compensada (${(c.stft.fftSize - 1)} samp)`
        : c.alignmentPolicy === 'looperPlaybackWindow'
          ? 'Janela Looper preservada'
          : 'Atraso criativo preservado';
      alignEl.textContent = `${policyLabel} · FFT ${c.stft.fftSize} · ov=${c.stft.overlap}`;
    }

    const revealed = !this.isBlindUnrevealed(c);
    this.waveformView?.setBlindMaskVisuals(!revealed);
    const revealBtn = this.rootEl.querySelector('#m81-btn-reveal');
    if (revealBtn) {
      revealBtn.hidden = !(this.blindMode && !revealed && Boolean(this.draft?.preferenceChoice));
    }

    const switcher = this.rootEl.querySelector('#m81-candidate-switcher');
    if (switcher) {
      const slots = this.getDisplayedSlots(c);
      const activeId = this.player.activeTrackId;
      switcher.innerHTML =
        `<button type="button" class="m81-ab-btn ${activeId === 'dry' ? 'is-active' : ''}" data-track="dry"><span class="m81-kbd">D</span> DRY</button>` +
        slots.map((s, idx) => {
          const isAct = activeId === s.candidateId;
          const desc = revealed ? s.candidate.label : `Candidato ${s.slot} (Oculto)`;
          return `<button type="button" class="m81-ab-btn ${isAct ? 'is-active' : ''}" data-track="${escapeHtml(s.candidateId)}" title="${escapeHtml(desc)}"><span class="m81-kbd">${idx + 1}</span> ${escapeHtml(s.slot)}${revealed ? ` · ${escapeHtml(s.candidate.label)}` : ''}</button>`;
        }).join('');

      switcher.querySelectorAll('[data-track]').forEach((btn) => {
        btn.addEventListener('click', () => this.player.setActiveTrack(btn.dataset.track));
      });
    }

    const loopEndIn = this.rootEl.querySelector('#m81-loop-end');
    if (loopEndIn && this.player.durationSec) {
      loopEndIn.value = String(Number(this.player.loopEndSec.toFixed(2)));
    }
    this.renderPlayerState();
  }

  renderPlayerState() {
    const snap = this.player.getSnapshot();
    const playBtn = this.rootEl.querySelector('#m81-btn-play');
    const loopBtn = this.rootEl.querySelector('#m81-btn-loop');
    const loudBtn = this.rootEl.querySelector('#m81-btn-loudness');
    const seqBtn = this.rootEl.querySelector('#m81-btn-seq');
    const readEl = this.rootEl.querySelector('#m81-loudness-readout');
    const warnEl = this.rootEl.querySelector('#m81-headroom-warn');

    if (playBtn) playBtn.textContent = snap.isPlaying ? 'PAUSE' : 'PLAY';
    if (loopBtn) {
      loopBtn.textContent = snap.isLooping ? 'LOOP: ON' : 'LOOP: OFF';
      loopBtn.classList.toggle('is-active', snap.isLooping);
      loopBtn.setAttribute('aria-pressed', String(snap.isLooping));
    }
    if (loudBtn) {
      loudBtn.textContent = snap.loudnessMatchEnabled ? 'Loudness Matching (RMS): On' : 'Loudness Matching (RMS): Off';
      loudBtn.classList.toggle('is-active', snap.loudnessMatchEnabled);
      loudBtn.setAttribute('aria-pressed', String(snap.loudnessMatchEnabled));
    }
    if (seqBtn) {
      seqBtn.textContent = snap.sequentialEnabled ? 'Sequencial: On' : 'Sequencial: Off';
      seqBtn.classList.toggle('is-active', snap.sequentialEnabled);
      seqBtn.setAttribute('aria-pressed', String(snap.sequentialEnabled));
    }

    // Sync active track highlight
    this.rootEl.querySelectorAll('#m81-candidate-switcher .m81-ab-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.track === snap.activeTrackId);
    });

    if (readEl && snap.rmsMatch) {
      if (this.isBlindUnrevealed(this.getCurrentCase())) {
        readEl.textContent = snap.loudnessMatchEnabled ? 'RMS Matching ativo · detalhes ocultos' : 'RMS Matching desativado · detalhes ocultos';
        if (warnEl) warnEl.hidden = true;
      } else if (snap.loudnessMatchEnabled) {
        const parts = Object.values(snap.rmsMatch.tracks).map((t) => {
          const sign = t.appliedGainDb >= 0 ? '+' : '';
          return `${t.id === 'dry' ? 'DRY' : t.id}: ${sign}${t.appliedGainDb.toFixed(1)} dB`;
        });
        readEl.textContent = `RMS Matching · ${parts.join(' · ')}`;
        if (warnEl) warnEl.hidden = !snap.rmsMatch.headroomWarning;
      } else {
        readEl.textContent = `RMS originais sem compensação (Alvo Dry: ${snap.rmsMatch.targetRmsDb.toFixed(1)} dBFS)`;
        if (warnEl) warnEl.hidden = true;
      }
    }

    this.renderTimeUpdate(snap.positionSec, snap.durationSec);
  }

  renderTimeUpdate(pos, dur) {
    const tc = this.rootEl.querySelector('#m81-timecode');
    if (tc) tc.textContent = `${formatTimeSec(pos)} / ${formatTimeSec(dur)}`;
    if (this.waveformView) {
      this.waveformView.setState({
        bundle: this.player.currentBundle,
        activeTrackId: this.player.activeTrackId,
        positionSec: pos,
        durationSec: dur,
        loopStartSec: this.player.loopStartSec,
        loopEndSec: this.player.loopEndSec,
      });
    }
  }

  loadDraftForCase(caseObj) {
    if (!caseObj) return;
    const existing = this.store.getEvaluation(caseObj.caseId);
    const stale = this.store.isEvaluationStale(existing, caseObj, this.manifest || {});
    const candIds = new Set((caseObj.candidates || []).map((c) => c.id));
    const missingPreferred = Boolean(existing?.preferredCandidateId && !candIds.has(existing.preferredCandidateId));

    if (existing && !stale && !missingPreferred) {
      this.draft = structuredClone(existing);
    } else {
      this.draft = {
        status: 'pending',
        preferenceChoice: null,
        preferredCandidateId: null,
        quickRating: null,
        scores: {},
        tags: [],
        notes: '',
        favorite: false,
        needsRefinement: false,
        experimentalFlag: false,
      };
    }
  }

  persistDraft(status = 'evaluated') {
    const c = this.getCurrentCase();
    if (!c || !this.draft) return;
    this.draft.status = status;
    // Monotonic even when several controls save within the same millisecond.
    const previousTime = Date.parse(this.store.getEvaluation(c.caseId)?.evaluatedAt || '') || 0;
    const evaluatedAt = new Date(Math.max(Date.now(), previousTime + 1)).toISOString();
    const saved = this.store.saveEvaluation(
      c,
      {
        ...this.draft,
        evaluatedAt,
        loudnessMatching: this.player.loudnessMatchEnabled,
        blindModeUsed: this.blindMode,
      },
      this.manifest || {}
    );
    this.draft.evaluatedAt = saved.evaluatedAt;
    this.renderCaseList();
    this.renderProgressSummaryPill();
    this.renderEvaluationStatusBadge();
  }

  renderEvaluationStatusBadge() {
    const badge = this.rootEl.querySelector('#m81-eval-status-badge');
    if (!badge || !this.draft) return;
    const c = this.getCurrentCase();
    const existing = c ? this.store.getEvaluation(c.caseId) : null;
    const stale = this.store.isEvaluationStale(existing, c, this.manifest || {});
    badge.textContent = stale
      ? 'Revisão alterada (reavaliar)'
      : this.draft.status === 'evaluated'
        ? `Avaliado${this.draft.preferredCandidateId && !this.isBlindUnrevealed(c) ? `: ${this.draft.preferredCandidateId}` : ''}`
        : this.draft.status === 'review_later'
          ? 'Avaliar depois'
          : 'Pendente';
  }

  renderEvaluationForm() {
    const c = this.getCurrentCase();
    if (!c || !this.draft) return;
    this.renderEvaluationStatusBadge();

    const slots = this.getDisplayedSlots(c);
    const prefBox = this.rootEl.querySelector('#m81-pref-buttons');
    if (prefBox) {
      const slotPrefs = slots.map((s) => ({
        choiceId: `prefer_${s.slot.toLowerCase()}`,
        label: `Prefiro ${s.slot}`,
        realCandidateId: s.candidateId,
      }));
      const commonPrefs = QUICK_PREFERENCES.filter((p) => !p.id.startsWith('prefer_')).map((p) => ({
        choiceId: p.id,
        label: p.label,
        realCandidateId: null,
      }));

      prefBox.innerHTML = [...slotPrefs, ...commonPrefs]
        .map((p) => {
          const isActive = p.realCandidateId
            ? this.draft.preferredCandidateId === p.realCandidateId
            : this.draft.preferenceChoice === p.choiceId;
          return `<button type="button" class="m81-pref-btn ${isActive ? 'is-selected' : ''}" data-pref="${escapeHtml(p.choiceId)}" data-cand-id="${escapeHtml(p.realCandidateId || '')}">${escapeHtml(p.label)}</button>`;
        })
        .join('');

      prefBox.querySelectorAll('[data-pref]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choice = btn.dataset.pref;
          const realId = btn.dataset.candId || null;
          this.draft.preferenceChoice = choice;
          this.draft.preferredCandidateId = realId;
          this.persistDraft(choice === 'review_later' ? 'review_later' : 'evaluated');
          this.renderEvaluationForm();
          this.renderCaseDeck();
        });
      });
    }

    const rateBox = this.rootEl.querySelector('#m81-rating-buttons');
    if (rateBox) {
      rateBox.innerHTML = QUICK_RATINGS.map((r) => `
        <button type="button" class="m81-chip ${this.draft.quickRating === r.id ? 'is-selected' : ''}" data-rating="${escapeHtml(r.id)}">${escapeHtml(r.label)}</button>
      `).join('');
      rateBox.querySelectorAll('[data-rating]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.draft.quickRating = this.draft.quickRating === btn.dataset.rating ? null : btn.dataset.rating;
          this.persistDraft(this.draft.status === 'review_later' ? 'review_later' : 'evaluated');
          this.renderEvaluationForm();
        });
      });
    }

    const favBtn = this.rootEl.querySelector('#m81-flag-fav');
    const refBtn = this.rootEl.querySelector('#m81-flag-ref');
    const expBtn = this.rootEl.querySelector('#m81-flag-exp');
    if (favBtn) {
      favBtn.classList.toggle('is-selected', Boolean(this.draft.favorite));
      favBtn.setAttribute('aria-pressed', String(Boolean(this.draft.favorite)));
    }
    if (refBtn) {
      refBtn.classList.toggle('is-selected', Boolean(this.draft.needsRefinement));
      refBtn.setAttribute('aria-pressed', String(Boolean(this.draft.needsRefinement)));
    }
    if (expBtn) {
      expBtn.classList.toggle('is-selected', Boolean(this.draft.experimentalFlag));
      expBtn.setAttribute('aria-pressed', String(Boolean(this.draft.experimentalFlag)));
    }

    const tagsGrid = this.rootEl.querySelector('#m81-tags-grid');
    if (tagsGrid) {
      tagsGrid.innerHTML = QUICK_TAGS.map((t) => {
        const active = Array.isArray(this.draft.tags) && this.draft.tags.includes(t.id);
        return `<button type="button" class="m81-tag-btn kind-${t.kind} ${active ? 'is-selected' : ''}" data-tag-id="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`;
      }).join('');
      tagsGrid.querySelectorAll('[data-tag-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.tagId;
          const set = new Set(this.draft.tags || []);
          if (set.has(id)) set.delete(id);
          else set.add(id);
          this.draft.tags = Array.from(set);
          this.persistDraft(this.draft.status === 'review_later' ? 'review_later' : 'evaluated');
          this.renderEvaluationForm();
        });
      });
    }

    const notesEl = this.rootEl.querySelector('#m81-notes');
    if (notesEl) notesEl.value = this.draft.notes || '';
  }

  renderDeepDetails() {
    const c = this.getCurrentCase();
    if (!c) return;
    const critBox = this.rootEl.querySelector('#m81-deep-criteria');
    const metricsBox = this.rootEl.querySelector('#m81-deep-metrics');
    const paramsEl = this.rootEl.querySelector('#m81-deep-params');
    const notesEl = this.rootEl.querySelector('#m81-deep-notes');

    if (critBox && this.draft) {
      critBox.innerHTML = DEEP_CRITERIA.map((cr) => {
        const cur = this.draft.scores?.[cr.id] ?? 'na';
        const vals = ['na', 1, 2, 3, 4, 5];
        return `
          <div class="m81-crit-row">
            <span>${escapeHtml(cr.label)}</span>
            <div class="m81-crit-btns">
              ${vals.map((v) => `<button type="button" class="m81-btn-xs ${String(cur) === String(v) ? 'is-active' : ''}" data-crit="${escapeHtml(cr.id)}" data-val="${v}">${v === 'na' ? 'N/A' : v}</button>`).join('')}
            </div>
          </div>
        `;
      }).join('');

      critBox.querySelectorAll('[data-crit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.val === 'na' ? 'na' : Number(btn.dataset.val);
          this.draft.scores = { ...(this.draft.scores || {}), [btn.dataset.crit]: val };
          this.persistDraft('evaluated');
          this.renderDeepDetails();
        });
      });
    }

    const hideDetails = this.blindMode && !this.blindMapper.isRevealed(c.caseId);
    if (metricsBox) {
      if (hideDetails) {
        metricsBox.innerHTML = `<div class="m81-hint">Métricas e parâmetros ocultos no Modo Blind até você registrar e revelar identidades.</div>`;
      } else {
        const rows = c.candidates.map((cand) => {
          const m = cand.metrics || this.player.currentBundle?.tracks?.get(cand.id)?.metrics;
          if (!m) return `<tr><td>${escapeHtml(cand.id)}</td><td colspan="7">Carregando...</td></tr>`;
          return `
            <tr>
              <td class="mono">${escapeHtml(cand.id)}</td>
              <td class="mono">${m.activeRmsDb?.toFixed(1) ?? '—'} dB</td>
              <td class="mono">${m.peakDb?.toFixed(1) ?? '—'} dB</td>
              <td class="mono">${m.crestFactorDb?.toFixed(1) ?? '—'} dB</td>
              <td class="mono">${m.spectralCentroidHz ? Math.round(m.spectralCentroidHz) + ' Hz' : '—'}</td>
              <td class="mono">${m.stereoCorrelation?.toFixed(2) ?? '—'}</td>
              <td class="mono">${m.meanProcessingMs !== undefined ? `${m.meanProcessingMs.toFixed(3)} / ${m.p95ProcessingMs.toFixed(3)} ms` : 'N/D'}</td>
              <td class="mono">${m.memoryAllocatedBytes !== undefined ? `${(m.memoryAllocatedBytes / 1024).toFixed(1)} KB` : 'N/D'}</td>
            </tr>
          `;
        }).join('');
        metricsBox.innerHTML = `
          <table class="m81-table">
            <thead>
              <tr><th>Candidato</th><th>Active RMS</th><th>Peak</th><th>Crest</th><th>Centroide</th><th>Corr L/R</th><th>Mean/P95 (medido)</th><th>Memória alocada</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          <div class="m81-hint mono">Nota: True Peak = N/D (não calculado); métricas do render original. Atenuação PCM comum: ${Number.isFinite(c.pcmExportGainDb) ? c.pcmExportGainDb.toFixed(2) + ' dB' : 'N/D'}.</div>
        `;
      }
    }

    if (paramsEl) {
      paramsEl.textContent = hideDetails
        ? '// Oculto no Modo Blind'
        : JSON.stringify(
            c.candidates.map((cand) => ({
              id: cand.id,
              requested: cand.params || cand.modules || {},
              internalPolicies: cand.internalPolicies || null,
              effective: cand.effectiveParams || null,
            })),
            null,
            2
          );
    }

    if (notesEl) {
      const lims = (c.limitations || []).map((l) => `<li>${escapeHtml(l)}</li>`).join('');
      const hyps = (c.refinementHypotheses || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('');
      notesEl.innerHTML = `<div><strong>Limitações conhecidas:</strong><ul>${lims || '<li>Nenhuma registrada</li>'}</ul></div><div><strong>Hipóteses M8.2:</strong><ul>${hyps || '<li>A definir após audição</li>'}</ul></div>`;
    }
  }

  renderProgressSummaryPill() {
    const sum = this.store.getProgressSummary(this.cases, this.rounds, this.manifest || {});
    const pill = this.rootEl.querySelector('#m81-progress-pill');
    if (pill) {
      pill.textContent = `${sum.evaluated} / ${sum.totalCases} avaliados · ${sum.completedRounds}/8 rodadas`;
    }
    const stor = this.rootEl.querySelector('#m81-storage-pill');
    if (stor) {
      stor.textContent = this.store.storageStatus === 'ok' ? 'Armazenamento: local OK' : `Armazenamento: ${this.store.storageStatus}`;
    }
  }

  renderProgressDashboard() {
    const sum = this.store.getProgressSummary(this.cases, this.rounds, this.manifest || {});
    this.renderProgressSummaryPill();

    const statsEl = this.rootEl.querySelector('#m81-progress-stats');
    if (statsEl) {
      statsEl.innerHTML = `
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.evaluated}/${sum.totalCases}</div><div class="m81-stat-lbl">Casos Avaliados</div></div>
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.pending}</div><div class="m81-stat-lbl">Pendentes</div></div>
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.favorites}</div><div class="m81-stat-lbl">Favoritos</div></div>
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.needsRefinement}</div><div class="m81-stat-lbl">Precisam Refino</div></div>
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.completedRounds}/${sum.totalRounds}</div><div class="m81-stat-lbl">Rodadas Concluídas</div></div>
        <div class="m81-stat-box"><div class="m81-stat-num">${sum.stale}</div><div class="m81-stat-lbl">Revisões Antigas</div></div>
      `;
    }

    const roundsEl = this.rootEl.querySelector('#m81-rounds-progress');
    if (roundsEl) {
      roundsEl.innerHTML = sum.roundProgress.map((r) => `
        <div class="m81-round-prog ${r.completed ? 'is-complete' : ''}">
          <div class="m81-round-prog-head"><span>${escapeHtml(r.name)}</span><span class="mono">${r.evaluated}/${r.total}</span></div>
          <div class="m81-progress-bar-wrap"><div class="m81-progress-fill" style="width:${r.total ? Math.round((r.evaluated / r.total) * 100) : 0}%"></div></div>
        </div>
      `).join('');
    }

    const tableEl = this.rootEl.querySelector('#m81-progress-table-wrap');
    if (tableEl) {
      const rows = this.cases.map((c) => {
        const ev = this.store.getEvaluation(c.caseId);
        return `
          <tr>
            <td class="mono">${escapeHtml(c.caseId)}</td>
            <td>${escapeHtml(c.module || c.chain?.join(' → ') || '')}</td>
            <td>${escapeHtml(ev?.status || 'pending')}</td>
            <td class="mono">${escapeHtml(this.isBlindUnrevealed(c) ? (ev?.preferredCandidateId ? 'Avaliado' : '—') : (ev?.preferredCandidateId || ev?.preferenceChoice || '—'))}</td>
            <td>${escapeHtml(ev?.quickRating || '—')}</td>
            <td>${escapeHtml((ev?.tags || []).join(', ') || '—')}</td>
          </tr>
        `;
      }).join('');
      tableEl.innerHTML = `<table class="m81-table"><thead><tr><th>Caso</th><th>Efeito</th><th>Status</th><th>Preferência</th><th>Classificação</th><th>Tags</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
  }

  renderCustomCaseSelect() {
    const sel = this.rootEl.querySelector('#m81-custom-case');
    if (!sel) return;
    sel.innerHTML = this.cases.map((c) => `<option value="${escapeHtml(c.caseId)}">${escapeHtml(c.title)} (${escapeHtml(c.module || c.chain?.join('→'))})</option>`).join('');
    this.renderCustomCandidateCheckboxes();
    this.updateCustomPrepWarnings();
  }

  renderCustomCandidateCheckboxes() {
    const box = this.rootEl.querySelector('#m81-custom-cands');
    const cid = this.rootEl.querySelector('#m81-custom-case')?.value;
    const c = this.cases.find((x) => x.caseId === cid);
    if (!box || !c) return;
    box.innerHTML = c.candidates.map((cand) => `
      <label class="m81-cand-check">
        <input type="checkbox" value="${escapeHtml(cand.id)}" checked />
        <span>${escapeHtml(cand.label)}</span>
      </label>
    `).join('');
  }

  updateCustomPrepWarnings() {
    const box = this.rootEl.querySelector('#m81-custom-prep');
    const cid = this.rootEl.querySelector('#m81-custom-case')?.value;
    const c = this.cases.find((x) => x.caseId === cid);
    const prep = this.customCtrl.getPreparationStatus(c);
    if (!box) return;
    if (prep.warnings.length === 0) {
      box.hidden = true;
      box.innerHTML = '';
    } else {
      box.hidden = false;
      box.innerHTML = prep.warnings.map((w) => `<div>• ${escapeHtml(w)}</div>`).join('');
    }
  }

  renderCustomProgress(msg) {
    const fill = this.rootEl.querySelector('#m81-custom-progress-fill');
    if (fill) fill.style.width = `${msg.overallPercent}%`;
    this.setCustomStatus(`Renderizando candidato ${msg.candidateIndex + 1}/${msg.totalCandidates} (${msg.candidateId}): ${msg.candidatePercent}%`);
  }

  setCustomStatus(text) {
    const el = this.rootEl.querySelector('#m81-custom-status');
    if (el) el.textContent = text;
  }

  async runCustomRender() {
    if (this.customRenderActive) return;
    const cid = this.rootEl.querySelector('#m81-custom-case')?.value;
    const c = this.cases.find((x) => x.caseId === cid);
    const selectedIds = Array.from(this.rootEl.querySelectorAll('#m81-custom-cands input:checked')).map((i) => i.value);
    const startSec = Number(this.rootEl.querySelector('#m81-custom-start')?.value) || 0;
    const endSec = Number(this.rootEl.querySelector('#m81-custom-end')?.value) || 10;

    const btnRender = this.rootEl.querySelector('#m81-btn-custom-render');
    const btnCancel = this.rootEl.querySelector('#m81-btn-custom-cancel');
    if (btnRender) btnRender.disabled = true;
    if (btnCancel) btnCancel.disabled = false;
    this.customRenderActive = true;
    this.setCustomStatus('Iniciando Web Worker de renderização offline...');

    try {
      const result = await this.customCtrl.renderComparison({ caseObj: c, candidateIds: selectedIds, startSec, endSec });
      this.customBundleActive = true;
      this.player.loadDecodedBundle(result.caseObj, result.decodedEntries);
      this.loadDraftForCase(result.caseObj);
      this.setSubTab('quick');
      this.renderCaseDeck();
      this.renderEvaluationForm();
      this.setCustomStatus(`Renderização concluída (${result.results.length} candidatos prontos para comparação).`);
    } catch (err) {
      this.setCustomStatus(err.message || 'Erro na renderização.');
    } finally {
      this.customRenderActive = false;
      if (btnRender) btnRender.disabled = false;
      if (btnCancel) btnCancel.disabled = true;
    }
  }

  openContextualManual() {
    const c = this.getCurrentCase();
    if (!c) return;
    const modIds = Array.isArray(c.chain) && c.chain.length > 0 ? c.chain : [c.module];
    const body = this.rootEl.querySelector('#m81-manual-body');
    const title = this.rootEl.querySelector('#m81-manual-title');
    if (title) title.textContent = `Manual Contextual — ${modIds.join(' → ')}`;

    if (body) {
      const articles = modIds.map((id) => {
        const g = MODULES_GUIDE.find((m) => m.id === id);
        if (!g) return `<p>Módulo <code>${escapeHtml(id)}</code>.</p>`;
        return `
          <article class="m81-manual-article">
            <h4>${escapeHtml(g.name)} <span class="mono">(${escapeHtml(g.id)})</span></h4>
            <p>${escapeHtml(g.summary)}</p>
            <p><strong>Controles:</strong> ${escapeHtml((g.controls || []).join(' · '))}</p>
            <p><strong>Aplicação musical:</strong> ${escapeHtml(g.whenToUse)}</p>
          </article>
        `;
      }).join('');

      const stftRow = STFT_LATENCY_TABLE_48KHZ.find((r) => r.fftSize === c.stft?.fftSize);
      const stftHtml = stftRow
        ? `<div class="m81-prep-box"><strong>STFT atual (FFT ${stftRow.fftSize} @ 48 kHz):</strong> latência ${stftRow.latencyMs}, resolução ${stftRow.binHz}. ${escapeHtml(stftRow.useCase)}</div>`
        : '';
      const limsHtml = c.limitations?.length
        ? `<div><strong>Limitações deste caso:</strong><ul>${c.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>`
        : '';

      body.innerHTML = `${articles}${stftHtml}${limsHtml}`;
    }

    this.rootEl.querySelector('#m81-manual-modal').hidden = false;
  }

  openInPlayground() {
    const c = this.getCurrentCase();
    if (!c) return;
    const activeId = this.player.activeTrackId;
    const cand = c.candidates.find((x) => x.id === activeId) || c.candidates[0];
    if (!cand) return;

    const baseParams = cand.initialEffectiveParams || cand.effectiveParams;
    const modules = baseParams
      ? structuredClone(baseParams)
      : (cand.modules ? structuredClone(cand.modules) : { [c.module]: { bypass: false, ...(cand.params || {}) } });
    for (const modId of Object.keys(modules)) {
      if (modules[modId].bypass === undefined) modules[modId].bypass = false;
    }

    const explicitSeeds = {
      scrambler: (cand.modules?.scrambler?.seed !== undefined) || (c.module === 'scrambler' && cand.params?.seed !== undefined),
      granulator: (cand.modules?.granulator?.seed !== undefined) || (c.module === 'granulator' && cand.params?.seed !== undefined),
    };

    const prepNotes = [];
    if (c.sidechainFixture) {
      prepNotes.push(`Este caso utiliza Entrada B / Sidechain (${c.sidechainFixture}). Conecte um áudio ou sintetizador na Entrada B do Playground.`);
    }
    if ((cand.events ?? c.events ?? []).length) {
      prepNotes.push('Eventos temporais do caso não são disparados automaticamente; reproduza-os manualmente.');
    }
    if (c.module === 'looper' || c.chain?.includes('looper')) {
      prepNotes.push('Acione REC no módulo Looper para capturar uma frase antes de comparar a reprodução.');
    }

    const payload = {
      schema: 'fftpg.playground-handoff',
      version: 1,
      caseId: c.caseId,
      candidateId: cand.id,
      label: cand.label,
      stft: { ...c.stft, ...cand.stft },
      internalPolicies: cand.initialEffectiveInternalPolicies || cand.effectiveInternalPolicies || cand.internalPolicies || {},
      explicitSeeds,
      chainOrder: Array.isArray(c.chain) && c.chain.length > 0 ? [...c.chain, ...VALID_MODULE_IDS.filter((id) => !c.chain.includes(id))] : VALID_MODULE_IDS.slice(),
      modules,
      seed: cand.seed ?? c.seed,
      prepNotes,
      createdAt: new Date().toISOString(),
    };

    try {
      localStorage.setItem(PLAYGROUND_HANDOFF_KEY, JSON.stringify(payload));
      window.open('./index.html?handoff=m81', '_blank', 'noopener');
    } catch (err) {
      alert(`Não foi possível abrir o Playground: ${err.message}`);
    }
  }

  downloadFile(filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
