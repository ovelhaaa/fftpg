/**
 * Versioned Human Musical Evaluation Store, Blind Comparison Mapper & JSON/Markdown I/O.
 *
 * Implements M8.1 Part D Sec 14, 16-22:
 * - Versioned localStorage persistence with quota/availability fallback
 * - Associates evaluations with caseId, manifestVersion, dspCoreSha256, audioHashes, effectiveConfig, fixture, date
 * - Detects stale evaluations when candidate code or audio changes without discarding historical data
 * - Session-scoped Blind Mode randomization (never mislabeled as formal ABX)
 * - JSON export (full or by round) + strict schema import with non-duplicating merge & rollback on error
 * - Markdown summary export (P1)
 */

export const EVALUATION_SCHEMA = 'fftpg.musical-evaluation';
export const EVALUATION_SCHEMA_VERSION = 1;
export const EVALUATION_STORAGE_KEY = 'fftpg-m81-musical-evaluations-v1';

export const QUICK_PREFERENCES = Object.freeze([
  { id: 'prefer_a', label: 'Prefiro A' },
  { id: 'prefer_b', label: 'Prefiro B' },
  { id: 'prefer_c', label: 'Prefiro C' },
  { id: 'prefer_d', label: 'Prefiro D' },
  { id: 'all_useful', label: 'Todos úteis' },
  { id: 'indifferent', label: 'Indiferente' },
  { id: 'none_good', label: 'Nenhum agrada' },
  { id: 'review_later', label: 'Avaliar depois' },
]);

export const QUICK_RATINGS = Object.freeze([
  { id: 'excellent', label: 'Excelente' },
  { id: 'good', label: 'Bom' },
  { id: 'interesting_needs_work', label: 'Interessante, mas precisa melhorar' },
  { id: 'limited', label: 'Pouco útil' },
  { id: 'unsuitable', label: 'Inadequado' },
]);

export const DEEP_CRITERIA = Object.freeze([
  { id: 'musicality', label: 'Musicalidade' },
  { id: 'usefulness', label: 'Utilidade' },
  { id: 'naturalness', label: 'Naturalidade' },
  { id: 'definition', label: 'Definição' },
  { id: 'dynamics', label: 'Dinâmica' },
  { id: 'texture', label: 'Textura' },
  { id: 'control', label: 'Controle' },
  { id: 'artifactFreedom', label: 'Ausência de artefatos' },
]);

export const QUICK_TAGS = Object.freeze([
  { id: 'organic', label: 'Orgânico', kind: 'desirable' },
  { id: 'musical', label: 'Musical', kind: 'desirable' },
  { id: 'warm', label: 'Quente', kind: 'desirable' },
  { id: 'bright', label: 'Brilhante', kind: 'desirable' },
  { id: 'defined', label: 'Definido', kind: 'desirable' },
  { id: 'atmospheric', label: 'Atmosférico', kind: 'desirable' },
  { id: 'liquid', label: 'Líquido', kind: 'desirable' },
  { id: 'preservesDynamics', label: 'Preserva dinâmica', kind: 'desirable' },
  { id: 'goodSpatiality', label: 'Boa espacialidade', kind: 'desirable' },
  { id: 'metallic', label: 'Metálico', kind: 'context' },
  { id: 'harsh', label: 'Estridente', kind: 'defect' },
  { id: 'grainy', label: 'Granulado', kind: 'context' },
  { id: 'artificial', label: 'Artificial', kind: 'defect' },
  { id: 'muddy', label: 'Embolado', kind: 'defect' },
  { id: 'unstable', label: 'Instável', kind: 'defect' },
  { id: 'overDiffused', label: 'Excessivamente difuso', kind: 'defect' },
  { id: 'losesAttacks', label: 'Perde ataques', kind: 'defect' },
  { id: 'pitchInaccurate', label: 'Afinação imprecisa', kind: 'defect' },
  { id: 'lowDifferentiation', label: 'Pouca diferenciação', kind: 'defect' },
  { id: 'audibleSeam', label: 'Emenda perceptível', kind: 'defect' },
  { id: 'pumping', label: 'Pumping', kind: 'defect' },
  { id: 'clicks', label: 'Clicks', kind: 'defect' },
]);

function hashStringSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function createMulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Session-scoped Blind slot mapper. Randomizes candidate order to slots A/B/C/D
 * while preserving the real candidate ID for evaluation recording and export.
 */
export class BlindSessionMapper {
  constructor(sessionSeed = Date.now()) {
    this.sessionSeed = sessionSeed >>> 0;
    this.caseMappings = new Map();
    this.revealedCases = new Set();
  }

  getSlots(caseObj) {
    if (!caseObj || !Array.isArray(caseObj.candidates)) return [];
    if (!this.caseMappings.has(caseObj.caseId)) {
      const rng = createMulberry(this.sessionSeed ^ hashStringSeed(caseObj.caseId));
      const cands = caseObj.candidates.slice();
      for (let i = cands.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [cands[i], cands[j]] = [cands[j], cands[i]];
      }
      const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
      const mapping = cands.map((c, idx) => ({
        slot: labels[idx] || `C${idx + 1}`,
        candidateId: c.id,
        candidate: c,
      }));
      this.caseMappings.set(caseObj.caseId, mapping);
    }
    return this.caseMappings.get(caseObj.caseId);
  }

  resolveRealCandidateId(caseObj, slotOrId) {
    const slots = this.getSlots(caseObj);
    const bySlot = slots.find((s) => s.slot === slotOrId);
    if (bySlot) return bySlot.candidateId;
    return slotOrId;
  }

  isRevealed(caseId) {
    return this.revealedCases.has(caseId);
  }

  reveal(caseId) {
    this.revealedCases.add(caseId);
  }
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

export class EvaluationStore {
  constructor(options = {}) {
    this.storage = options.storage || (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());
    this.storageStatus = 'ok';
    this.lastError = null;
    this.records = new Map(); // caseId -> evaluation record
    this.history = []; // historical evaluations preserved when candidates/revisions change
    this.load();
  }

  load() {
    try {
      const raw = this.storage.getItem(EVALUATION_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.schema !== EVALUATION_SCHEMA || parsed.version !== EVALUATION_SCHEMA_VERSION) {
        this.storageStatus = 'incompatible-stored-data';
        return;
      }
      if (Array.isArray(parsed.evaluations)) {
        for (const ev of parsed.evaluations) {
          if (ev && typeof ev.caseId === 'string') {
            this.records.set(ev.caseId, ev);
          }
        }
      }
      if (Array.isArray(parsed.history)) {
        this.history = parsed.history.slice();
      }
    } catch (err) {
      this.storageStatus = 'read-error';
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  _persist() {
    const payload = {
      schema: EVALUATION_SCHEMA,
      version: EVALUATION_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      evaluations: Array.from(this.records.values()),
      history: this.history,
    };
    try {
      this.storage.setItem(EVALUATION_STORAGE_KEY, JSON.stringify(payload));
      this.storageStatus = 'ok';
      this.lastError = null;
      return true;
    } catch (err) {
      this.storageStatus = 'quota-or-write-error';
      this.lastError = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  getEvaluation(caseId) {
    return this.records.get(caseId) || null;
  }

  /**
   * Checks whether an existing evaluation was made against a different DSP revision or audio hash.
   * @param {any} evalRecord
   * @param {any} caseObj
   * @param {{ manifestVersion?: number, dspCoreSha256?: string|null }} [manifestMeta]
   */
  isEvaluationStale(evalRecord, caseObj, manifestMeta = {}) {
    if (!evalRecord || !caseObj) return false;
    if (manifestMeta.dspCoreSha256 && evalRecord.dspCoreSha256 && evalRecord.dspCoreSha256 !== manifestMeta.dspCoreSha256) {
      return true;
    }
    if (manifestMeta.manifestVersion != null && evalRecord.manifestVersion !== manifestMeta.manifestVersion) return true;
    if (caseObj.dryAudioSha256 && evalRecord.audioHashes?.dry !== caseObj.dryAudioSha256) return true;
    if (caseObj.candidates) {
      for (const cand of caseObj.candidates) {
        if (cand.audioSha256 && evalRecord.audioHashes?.[cand.id] !== cand.audioSha256) return true;
      }
      const ids = new Set(caseObj.candidates.map(c => c.id));
      if (Object.keys(evalRecord.audioHashes || {}).some(id => id !== 'dry' && !ids.has(id))) return true;
    }
    return false;
  }

  /**
   * @param {any} caseObj
   * @param {any} data
   * @param {{ manifestVersion?: number, dspCoreSha256?: string|null }} [manifestMeta]
   */
  saveEvaluation(caseObj, data, manifestMeta = {}) {
    const prev = this.records.get(caseObj.caseId);
    if (prev && this.isEvaluationStale(prev, caseObj, manifestMeta)) {
      // Preserve historical evaluation before recording new revision evaluation
      this.history.push({ ...prev, archivedAt: new Date().toISOString(), reason: 'revision-changed' });
    }

    const audioHashes = {};
    if (caseObj.dryAudioSha256) audioHashes.dry = caseObj.dryAudioSha256;
    for (const c of caseObj.candidates || []) {
      if (c.audioSha256) audioHashes[c.id] = c.audioSha256;
    }

    const record = {
      caseId: caseObj.caseId,
      roundId: caseObj.roundId,
      module: caseObj.module || null,
      chain: caseObj.chain || null,
      manifestVersion: manifestMeta.manifestVersion ?? 2,
      dspCoreSha256: manifestMeta.dspCoreSha256 || null,
      audioHashes,
      effectiveConfig: caseObj.candidates.map((c) => ({
        id: c.id,
        params: c.effectiveParams || c.params || c.modules || {},
        stft: { ...caseObj.stft, ...c.stft },
        internalPolicies: c.effectiveInternalPolicies || c.internalPolicies || {},
        seed: c.seed ?? caseObj.seed,
        events: c.events ?? caseObj.events ?? [],
      })),
      fixture: caseObj.fixture,
      customSource: caseObj.customSource ? structuredClone(caseObj.customSource) : null,
      status: data.status || 'evaluated',
      preferenceChoice: data.preferenceChoice || null,
      preferredCandidateId: data.preferredCandidateId || null,
      quickRating: data.quickRating || null,
      scores: data.scores ? { ...data.scores } : {},
      tags: Array.isArray(data.tags) ? Array.from(new Set(data.tags)) : [],
      notes: typeof data.notes === 'string' ? data.notes : '',
      favorite: Boolean(data.favorite),
      needsRefinement: Boolean(data.needsRefinement),
      experimentalFlag: Boolean(data.experimentalFlag),
      loudnessMatching: Boolean(data.loudnessMatching),
      blindModeUsed: Boolean(data.blindModeUsed),
      evaluatedAt: data.evaluatedAt || new Date().toISOString(),
    };

    this.records.set(caseObj.caseId, record);
    this._persist();
    return record;
  }

  /**
   * @param {{ roundId?: string|null, caseIds?: string[]|null }} [opts]
   */
  exportJson({ roundId = null, caseIds = null } = {}) {
    let evals = Array.from(this.records.values());
    if (roundId) evals = evals.filter((e) => e.roundId === roundId);
    if (caseIds) {
      const set = new Set(caseIds);
      evals = evals.filter((e) => set.has(e.caseId));
    }
    return {
      schema: EVALUATION_SCHEMA,
      version: EVALUATION_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      scope: roundId ? `round:${roundId}` : 'full-session',
      evaluations: evals,
      history: this.history.filter((h) => !roundId || h.roundId === roundId),
    };
  }

  /**
   * Imports JSON evaluations with strict schema validation and non-duplicating merge.
   * Preserves all existing evaluations untouched if validation fails.
   */
  importJson(jsonOrString) {
    let parsed;
    try {
      parsed = typeof jsonOrString === 'string' ? JSON.parse(jsonOrString) : jsonOrString;
    } catch (err) {
      return { ok: false, error: `JSON inválido: ${err instanceof Error ? err.message : String(err)}` };
    }

    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'Payload deve ser um objeto JSON' };
    }
    if (parsed.schema !== EVALUATION_SCHEMA) {
      return { ok: false, error: `Schema incompatível: "${String(parsed.schema)}"` };
    }
    if (parsed.version !== EVALUATION_SCHEMA_VERSION) {
      return { ok: false, error: `Versão incompatível: ${String(parsed.version)} (esperada: ${EVALUATION_SCHEMA_VERSION})` };
    }
    if (!Array.isArray(parsed.evaluations)) {
      return { ok: false, error: 'Campo "evaluations" deve ser um array' };
    }

    const allowedRatings = new Set(QUICK_RATINGS.map((r) => r.id));
    const allowedStatuses = new Set(['evaluated', 'review_later', 'pending']);
    const validateEvalEntry = (ev, label) => {
      if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
        return `${label} inválido (objeto esperado)`;
      }
      if (typeof ev.caseId !== 'string' || !ev.caseId.trim()) {
        return `${label} inválido (caseId ausente)`;
      }
      if (ev.status !== undefined && !allowedStatuses.has(ev.status)) {
        return `${label}.status inválido: ${String(ev.status)}`;
      }
      if (ev.roundId !== undefined && ev.roundId !== null && typeof ev.roundId !== 'string') {
        return `${label}.roundId inválido`;
      }
      if (ev.preferenceChoice !== undefined && ev.preferenceChoice !== null && typeof ev.preferenceChoice !== 'string') {
        return `${label}.preferenceChoice inválido`;
      }
      if (ev.preferredCandidateId !== undefined && ev.preferredCandidateId !== null && typeof ev.preferredCandidateId !== 'string') {
        return `${label}.preferredCandidateId inválido`;
      }
      if (ev.quickRating !== undefined && ev.quickRating !== null && !allowedRatings.has(ev.quickRating)) {
        return `${label}.quickRating inválido: ${String(ev.quickRating)}`;
      }
      if (ev.notes !== undefined && typeof ev.notes !== 'string') {
        return `${label}.notes deve ser string`;
      }
      if (ev.tags !== undefined && (!Array.isArray(ev.tags) || ev.tags.some((t) => typeof t !== 'string'))) {
        return `${label}.tags deve ser um array de strings`;
      }
      if (ev.scores !== undefined) {
        if (!ev.scores || typeof ev.scores !== 'object' || Array.isArray(ev.scores)) {
          return `${label}.scores deve ser um objeto`;
        }
        for (const [sk, sv] of Object.entries(ev.scores)) {
          if (sv !== 'na' && (!Number.isInteger(sv) || sv < 1 || sv > 5)) {
            return `${label}.scores.${sk} inválido (esperado 1..5 ou 'na')`;
          }
        }
      }
      for (const bKey of ['favorite', 'needsRefinement', 'experimentalFlag', 'loudnessMatching', 'blindModeUsed']) {
        if (ev[bKey] !== undefined && typeof ev[bKey] !== 'boolean') {
          return `${label}.${bKey} deve ser boolean`;
        }
      }
      if (ev.evaluatedAt !== undefined && (typeof ev.evaluatedAt !== 'string' || Number.isNaN(Date.parse(ev.evaluatedAt)))) {
        return `${label}.evaluatedAt deve ser data ISO válida`;
      }
      return null;
    };

    for (let i = 0; i < parsed.evaluations.length; i++) {
      const err = validateEvalEntry(parsed.evaluations[i], `evaluations[${i}]`);
      if (err) return { ok: false, error: err };
    }
    if (parsed.history !== undefined) {
      if (!Array.isArray(parsed.history)) {
        return { ok: false, error: 'Campo "history" deve ser um array' };
      }
      for (let i = 0; i < parsed.history.length; i++) {
        const err = validateEvalEntry(parsed.history[i], `history[${i}]`);
        if (err) return { ok: false, error: err };
      }
    }

    // Snapshot before merge for rollback safety
    const backupRecords = new Map(this.records);
    const backupHistory = this.history.slice();

    try {
      let added = 0;
      let updated = 0;
      let archived = 0;
      const historyKeys = new Set(this.history.map((h) => `${h.caseId}::${h.evaluatedAt}`));

      for (const incoming of parsed.evaluations) {
        const existing = this.records.get(incoming.caseId);
        if (!existing) {
          this.records.set(incoming.caseId, incoming);
          added++;
        } else {
          const inTime = Date.parse(incoming.evaluatedAt || '') || 0;
          const exTime = Date.parse(existing.evaluatedAt || '') || 0;
          if (inTime > exTime) {
            const hk = `${existing.caseId}::${existing.evaluatedAt}`;
            if (!historyKeys.has(hk)) {
              this.history.push({ ...existing, archivedAt: new Date().toISOString(), reason: 'merged-older' });
              historyKeys.add(hk);
              archived++;
            }
            this.records.set(incoming.caseId, incoming);
            updated++;
          } else if (inTime < exTime) {
            const hk = `${incoming.caseId}::${incoming.evaluatedAt}`;
            if (!historyKeys.has(hk)) {
              this.history.push({ ...incoming, archivedAt: new Date().toISOString(), reason: 'imported-older' });
              historyKeys.add(hk);
              archived++;
            }
          }
          // Identical caseId + timestamp => skip without duplicating
        }
      }

      if (Array.isArray(parsed.history)) {
        for (const h of parsed.history) {
          if (h && typeof h.caseId === 'string') {
            const hk = `${h.caseId}::${h.evaluatedAt}`;
            if (!historyKeys.has(hk)) {
              this.history.push(h);
              historyKeys.add(hk);
            }
          }
        }
      }

      this._persist();
      return { ok: true, added, updated, archived, total: this.records.size };
    } catch (err) {
      this.records = backupRecords;
      this.history = backupHistory;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * @param {any[]} [cases]
   * @param {{ manifestVersion?: number, dspCoreSha256?: string|null }} [manifestMeta]
   */
  exportMarkdownSummary(cases = [], manifestMeta = {}) {
    const lines = [
      '# FFTPG — M8.1 Musical Audition Summary',
      '',
      `- Generated: ${new Date().toISOString()}`,
      `- Manifest Version: ${manifestMeta.manifestVersion ?? 2}`,
      `- DSP Core SHA-256: \`${manifestMeta.dspCoreSha256 || 'n/a'}\``,
      '',
      '| Case ID | Module / Chain | Status | Preferred Candidate | Rating | Tags | Notes |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ];
    for (const c of cases) {
      const ev = this.records.get(c.caseId);
      const target = c.module || (Array.isArray(c.chain) ? c.chain.join(' -> ') : '');
      const status = ev ? ev.status : 'pending';
      const pref = ev?.preferredCandidateId || ev?.preferenceChoice || '—';
      const rating = ev?.quickRating || '—';
      const tags = ev?.tags?.length ? ev.tags.join(', ') : '—';
      const notes = ev?.notes ? ev.notes.replace(/\|/g, '/').replace(/\r?\n/g, ' ') : '—';
      lines.push(`| \`${c.caseId}\` | ${target} | ${status} | ${pref} | ${rating} | ${tags} | ${notes} |`);
    }
    return lines.join('\n');
  }

  getProgressSummary(cases = [], rounds = [], manifestMeta = {}) {
    let evaluated = 0;
    let pending = 0;
    let reviewLater = 0;
    let stale = 0;
    let favorites = 0;
    let needsRefinement = 0;
    const preferredByCase = [];

    for (const c of cases) {
      const ev = this.records.get(c.caseId);
      if (!ev || ev.status === 'pending') {
        pending++;
      } else if (ev.status === 'review_later') {
        reviewLater++;
        pending++;
      } else {
        evaluated++;
        if (this.isEvaluationStale(ev, c, manifestMeta)) stale++;
        if (ev.preferredCandidateId) {
          preferredByCase.push({ caseId: c.caseId, module: c.module || c.chain?.join('->'), preferredCandidateId: ev.preferredCandidateId });
        }
      }
      if (ev?.favorite) favorites++;
      if (ev?.needsRefinement) needsRefinement++;
    }

    const roundProgress = rounds.map((r) => {
      const rCases = cases.filter((c) => c.roundId === r.id);
      const rEval = rCases.filter((c) => {
        const ev = this.records.get(c.caseId);
        return ev && ev.status === 'evaluated';
      }).length;
      return {
        roundId: r.id,
        name: r.name,
        total: rCases.length,
        evaluated: rEval,
        completed: rCases.length > 0 && rEval === rCases.length,
      };
    });

    return {
      totalCases: cases.length,
      evaluated,
      pending,
      reviewLater,
      stale,
      favorites,
      needsRefinement,
      completedRounds: roundProgress.filter((r) => r.completed).length,
      totalRounds: roundProgress.length,
      roundProgress,
      preferredByCase,
    };
  }
}
