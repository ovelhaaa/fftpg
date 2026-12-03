/**
 * Contextual Interactive Portuguese User Guide Drawer (M6.1 Part K)
 *
 * Renders the single-source data from `src/docs/user-guide-data.js`:
 * - Search across modules, intents, comparisons, modulation & recipes
 * - Direct deep-link via `openTopic('module:<id>')` from any rack card `?` button
 * - Canonical `Carregar Preset` action preserving occupied personal Memory Bank slots
 */

import {
  STFT_LATENCY_TABLE_48KHZ,
  MODULES_GUIDE,
  COMPARISONS_GUIDE,
  MUSICAL_INTENTS_GUIDE,
  MODULATION_TUTORIALS,
  SOUND_RECIPES,
  MEMORY_BANK_GUIDE,
} from '../docs/user-guide-data.js';
import { FACTORY_PRESETS } from '../dsp/presets.js';

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export class ManualDrawerUI {
  constructor(drawerEl, backdropEl, callbacks = {}) {
    this.drawerEl = drawerEl;
    this.backdropEl = backdropEl;
    this.callbacks = callbacks;

    this.isOpen = false;
    this.activeTopic = 'stft';
    this.searchQuery = '';

    if (this.backdropEl) {
      this.backdropEl.addEventListener('click', () => this.close());
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.isOpen) {
          this.close();
        }
      });
    }
  }

  open(topicId = 'stft') {
    this.openTopic(topicId);
  }

  openTopic(topicId = 'stft') {
    this.isOpen = true;
    this.activeTopic = topicId || 'stft';
    this.searchQuery = '';
    if (this.backdropEl) this.backdropEl.hidden = false;
    if (this.drawerEl) this.drawerEl.hidden = false;
    this.render();
  }

  close() {
    this.isOpen = false;
    if (this.backdropEl) this.backdropEl.hidden = true;
    if (this.drawerEl) this.drawerEl.hidden = true;
  }

  _createPresetButton(presetId) {
    const preset = FACTORY_PRESETS.find((p) => p.id === presetId);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-sm';
    btn.dataset.presetId = presetId;
    btn.textContent = preset ? `Carregar Preset: ${preset.name}` : `Carregar Preset: ${presetId}`;
    btn.addEventListener('click', () => {
      this.callbacks.onLoadPreset?.(presetId);
    });
    return btn;
  }

  render() {
    if (!this.drawerEl) return;
    this.drawerEl.innerHTML = '';

    // Header
    const header = document.createElement('div');
    header.className = 'manual-drawer-header';

    const title = document.createElement('h2');
    title.className = 'panel-title';
    title.textContent = 'Guia do FFT Playground (pt-BR)';

    const search = document.createElement('input');
    search.type = 'search';
    search.id = 'manual-search-input';
    search.className = 'manual-search-input';
    search.placeholder = 'Buscar módulo, termo, receita ou intenção…';
    search.value = this.searchQuery;
    search.addEventListener('input', () => {
      this.searchQuery = search.value;
      this._renderContent();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'btn-close-manual';
    closeBtn.className = 'btn-sm';
    closeBtn.textContent = 'Fechar';
    closeBtn.addEventListener('click', () => this.close());

    header.append(title, search, closeBtn);
    this.drawerEl.appendChild(header);

    // Body layout
    const layout = document.createElement('div');
    layout.className = 'manual-drawer-layout';

    const sidebar = document.createElement('nav');
    sidebar.className = 'manual-sidebar';
    sidebar.setAttribute('aria-label', 'Tópicos do Guia');

    const generalTopics = [
      { id: 'stft', label: 'Fundamentos STFT & Latência' },
      { id: 'comparisons', label: '8 Comparativos Práticos' },
      { id: 'intents', label: '14 Intenções Musicais' },
      { id: 'modulation', label: 'Modulação, Transport & MIDI' },
      { id: 'memory', label: 'Memory Bank (M1–M8)' },
      { id: 'recipes', label: 'Receitas Sonoras' },
    ];

    const grp1 = document.createElement('div');
    grp1.className = 'manual-nav-group-title';
    grp1.textContent = 'Guias Principais';
    sidebar.appendChild(grp1);

    for (const t of generalTopics) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `manual-nav-btn${this.activeTopic === t.id ? ' is-active' : ''}`;
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        this.searchQuery = '';
        search.value = '';
        this.activeTopic = t.id;
        this.render();
      });
      sidebar.appendChild(btn);
    }

    const grp2 = document.createElement('div');
    grp2.className = 'manual-nav-group-title';
    grp2.textContent = '19 Módulos Espectrais';
    sidebar.appendChild(grp2);

    for (const mod of MODULES_GUIDE) {
      const topicKey = `module:${mod.id}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `manual-nav-btn${this.activeTopic === topicKey ? ' is-active' : ''}`;
      btn.textContent = mod.name;
      btn.addEventListener('click', () => {
        this.searchQuery = '';
        search.value = '';
        this.activeTopic = topicKey;
        this.render();
      });
      sidebar.appendChild(btn);
    }

    const content = document.createElement('div');
    content.className = 'manual-content';
    this._contentEl = content;

    layout.append(sidebar, content);
    this.drawerEl.appendChild(layout);
    this._renderContent();
  }

  _renderContent() {
    if (!this._contentEl) return;
    this._contentEl.innerHTML = '';

    const q = normText(this.searchQuery).trim();
    if (q) {
      this._renderSearchResults(q);
      return;
    }

    if (this.activeTopic.startsWith('module:')) {
      const modId = this.activeTopic.slice('module:'.length);
      this._renderModuleDetail(modId);
      return;
    }

    switch (this.activeTopic) {
      case 'comparisons':
        this._renderComparisons();
        break;
      case 'intents':
        this._renderIntents();
        break;
      case 'modulation':
        this._renderModulation();
        break;
      case 'memory':
        this._renderMemoryBank();
        break;
      case 'recipes':
        this._renderRecipes();
        break;
      case 'stft':
      default:
        this._renderStft();
        break;
    }
  }

  _renderSearchResults(q) {
    const h = document.createElement('h3');
    h.textContent = `Resultados para "${this.searchQuery}"`;
    this._contentEl.appendChild(h);

    const modMatches = MODULES_GUIDE.filter((m) =>
      normText(`${m.name} ${m.category} ${m.summary} ${m.whenToUse} ${m.controls.join(' ')}`).includes(q)
    );
    const compMatches = COMPARISONS_GUIDE.filter((c) => normText(`${c.title} ${c.summary}`).includes(q));
    const intentMatches = MUSICAL_INTENTS_GUIDE.filter((i) => normText(`${i.intent} ${i.moduleIds.join(' ')}`).includes(q));
    const recipeMatches = SOUND_RECIPES.filter((r) => normText(`${r.title} ${r.description} ${r.tips}`).includes(q));

    if (!modMatches.length && !compMatches.length && !intentMatches.length && !recipeMatches.length) {
      const p = document.createElement('p');
      p.textContent = 'Nenhum tópico encontrado. Tente palavras como "morph", "delay", "latência", "bpm", "memory" ou "lfo".';
      this._contentEl.appendChild(p);
      return;
    }

    for (const m of modMatches) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${m.name}</strong><span>${m.summary}</span>`;
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn-xs';
      openBtn.textContent = 'Abrir Módulo';
      openBtn.addEventListener('click', () => this.openTopic(`module:${m.id}`));
      card.appendChild(openBtn);
      this._contentEl.appendChild(card);
    }
    for (const c of compMatches) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${c.title}</strong><span>${c.summary}</span>`;
      this._contentEl.appendChild(card);
    }
    for (const it of intentMatches) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${it.intent}</strong><span>Módulos: ${it.moduleIds.join(', ')}</span>`;
      if (it.presetId) card.appendChild(this._createPresetButton(it.presetId));
      this._contentEl.appendChild(card);
    }
    for (const r of recipeMatches) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${r.title}</strong><span>${r.description}</span>`;
      card.appendChild(this._createPresetButton(r.presetId));
      this._contentEl.appendChild(card);
    }
  }

  _renderStft() {
    const art = document.createElement('article');
    art.className = 'manual-article';
    art.innerHTML = `
      <h3>Fundamentos de Processamento Espectral STFT</h3>
      <p>O FFT Playground divide o áudio estéreo contínuo em janelas sobrepostas (<em>Short-Time Fourier Transform — WOLA</em>), processa até 19 módulos espectrais em sequência e reconstrói o sinal sem cliques graças à normalização COLA e compensação exata do sinal seco (Dry).</p>
      <h4>Tabela de Latência Algorítmica e Resolução a 48 kHz</h4>
      <p>A latência algorítmica exata do núcleo STFT é sempre <code>fftSize − 1</code> amostras em <code>src/dsp/core/stft.js</code>. Aumentar o <em>Overlap</em> (4x vs 8x) não altera a latência, mas dobra a fluidez temporal dos quadros e o custo de CPU.</p>
    `;

    const table = document.createElement('table');
    table.className = 'manual-table';
    table.innerHTML = `<thead><tr><th>FFT Size</th><th>Amostras (N−1)</th><th>Latência @ 48 kHz</th><th>Resolução / Bin</th><th>Quando Usar</th></tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const row of STFT_LATENCY_TABLE_48KHZ) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="mono-readout">${row.fftSize}</td><td class="mono-readout">${row.latencySamples}</td><td class="mono-readout">${row.latencyMs}</td><td class="mono-readout">${row.binHz}</td><td>${row.useCase}</td>`;
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    art.appendChild(table);
    this._contentEl.appendChild(art);
  }

  _renderModuleDetail(modId) {
    const mod = MODULES_GUIDE.find((m) => m.id === modId) || MODULES_GUIDE[0];
    const art = document.createElement('article');
    art.className = 'manual-article';
    art.innerHTML = `
      <span class="badge-neutral">${mod.category} · ID: <code>${mod.id}</code></span>
      <h3>${mod.name}</h3>
      <p>${mod.summary}</p>
      <h4>Quando usar</h4>
      <p>${mod.whenToUse}</p>
      <h4>Controles no Rack</h4>
      <ul>${mod.controls.map((c) => `<li><code>${c}</code></li>`).join('')}</ul>
    `;

    if (mod.presetIds && mod.presetIds.length) {
      const h4 = document.createElement('h4');
      h4.textContent = 'Presets de Fábrica Relacionados';
      art.appendChild(h4);
      const wrap = document.createElement('div');
      wrap.className = 'transport-group';
      for (const pid of mod.presetIds) {
        wrap.appendChild(this._createPresetButton(pid));
      }
      art.appendChild(wrap);
    }
    this._contentEl.appendChild(art);
  }

  _renderComparisons() {
    const h = document.createElement('h3');
    h.textContent = '8 Comparativos Práticos entre Módulos';
    this._contentEl.appendChild(h);
    for (const comp of COMPARISONS_GUIDE) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${comp.title}</strong><p style="margin:0">${comp.summary}</p>`;
      this._contentEl.appendChild(card);
    }
  }

  _renderIntents() {
    const h = document.createElement('h3');
    h.textContent = '14 Intenções Musicais — O Que Usar Primeiro?';
    this._contentEl.appendChild(h);
    for (const it of MUSICAL_INTENTS_GUIDE) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${it.intent}</strong><span class="panel-meta">Módulos sugeridos: ${it.moduleIds.join(' · ')}</span>`;
      if (it.presetId) {
        const actions = document.createElement('div');
        actions.className = 'transport-group';
        actions.appendChild(this._createPresetButton(it.presetId));
        card.appendChild(actions);
      }
      this._contentEl.appendChild(card);
    }
  }

  _renderModulation() {
    const h = document.createElement('h3');
    h.textContent = '7 Guias de Modulação, Transport, Sequencers & MIDI';
    this._contentEl.appendChild(h);
    for (const tut of MODULATION_TUTORIALS) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${tut.title}</strong><ul style="margin:4px 0 0 18px;padding:0">${tut.steps.map((s) => `<li>${s}</li>`).join('')}</ul>`;
      this._contentEl.appendChild(card);
    }
  }

  _renderMemoryBank() {
    const art = document.createElement('article');
    art.className = 'manual-article';
    art.innerHTML = `
      <h3>Spectral Memory Bank (M1–M8)</h3>
      <p>${MEMORY_BANK_GUIDE.overview}</p>
      <h4>Pontos e Modos de Captura</h4>
      <p>${MEMORY_BANK_GUIDE.capturePoints}</p>
      <h4>Proteção de Slots Pessoais</h4>
      <p>${MEMORY_BANK_GUIDE.personalProtection}</p>
    `;
    this._contentEl.appendChild(art);
  }

  _renderRecipes() {
    const h = document.createElement('h3');
    h.textContent = 'Receitas Sonoras Prontas para Experimentar';
    this._contentEl.appendChild(h);
    for (const r of SOUND_RECIPES) {
      const card = document.createElement('div');
      card.className = 'recipe-card';
      card.innerHTML = `<strong>${r.title}</strong><p style="margin:0">${r.description}</p><span class="panel-meta">${r.tips}</span>`;
      const row = document.createElement('div');
      row.className = 'transport-group';
      row.appendChild(this._createPresetButton(r.presetId));
      card.appendChild(row);
      this._contentEl.appendChild(card);
    }
  }
}
