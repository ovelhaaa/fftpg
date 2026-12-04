/**
 * Headless Browser E2E Suite (Chrome / Edge CDP against `vite preview` serving `dist/`)
 *
 * Verifies real production bundle (`dist/`), live AudioWorklet load & execution,
 * studio theme styling, Transport/Macros/Modulation Lab/Rack overlays/+Mod/Manual Drawer (Flows A-D),
 * and Audition Lab M5/M6 rendering with zero uncaught exceptions or console errors.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function findBrowserExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Nenhum navegador Chromium/Chrome/Edge encontrado para E2E headless.');
}

async function waitForHttp(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout aguardando servidor HTTP em ${url}`);
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public consoleErrors: string[] = [];
  public pageExceptions: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown Runtime.exceptionThrown';
        this.pageExceptions.push(desc);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const args = (msg.params.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(args);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        const u = msg.params.entry.url ? ` (${msg.params.entry.url})` : '';
        this.consoleErrors.push(`${msg.params.entry.text || 'Log.entryAdded error'}${u}`);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${String(e)}`)), {
        once: true,
      });
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, any> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForCondition(cdp: CdpClient, jsExpr: string, label: string, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await cdp.evalJs<boolean>(`Boolean(${jsExpr})`);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timeout aguardando condição "${label}": ${jsExpr}`);
}

async function run() {
  if (!fs.existsSync(path.resolve('dist/index.html'))) {
    throw new Error('dist/index.html ausente. Execute `npm run build` antes de rodar test-browser-e2e.ts.');
  }

  const browserPath = findBrowserExecutable();
  const previewPort = await findFreePort();
  const cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fftpg-e2e-profile-'));

  let previewProc: ChildProcess | null = null;
  let browserProc: ChildProcess | null = null;
  let cdp: CdpClient | null = null;

  try {
    const viteBin = path.resolve('node_modules/vite/bin/vite.js');
    previewProc = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], {
      stdio: 'pipe',
    });
    await waitForHttp(`http://127.0.0.1:${previewPort}/`);

    browserProc = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--autoplay-policy=no-user-gesture-required',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${previewPort}/`,
      ],
      { stdio: 'pipe' }
    );

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`);
    const targetsResp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    const targets = (await targetsResp.json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Nenhum target CDP de página disponível.');
    }

    cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    // === FLOW A: App loads, Theme, Rack & Worklet Startup ===
    await waitForCondition(
      cdp,
      'document.querySelectorAll(".module-card").length === 24 && Boolean(window.__spectralLabApp)',
      '24 module cards mounted'
    );

    const themeInfo = await cdp.evalJs<{ bg: string; macrosCount: number; cardsCount: number }>(`(() => {
      return {
        bg: getComputedStyle(document.body).backgroundColor,
        macrosCount: document.querySelectorAll('.macro-card').length,
        cardsCount: document.querySelectorAll('.module-card').length,
      };
    })()`);
    assert.equal(themeInfo.bg, 'rgb(243, 241, 236)', 'Canvas background must be off-white #f3f1ec');
    assert.equal(themeInfo.macrosCount, 4, '4 Performance Macro cards must be mounted');
    assert.equal(themeInfo.cardsCount, 24, 'All 24 Rack cards must be rendered');

    // Start AudioWorklet
    await cdp.evalJs(`document.getElementById('btn-audio-toggle').click()`);
    await waitForCondition(
      cdp,
      `document.body.getAttribute('data-audio-state') === 'running'`,
      'AudioWorklet enters running state'
    );

    // === FLOW B: Transport, Macros (Physical Units), 5-Tab Mod Lab & +Mod Base-vs-Effective ===
    await cdp.evalJs(`(() => {
      const bpm = document.getElementById('input-transport-bpm');
      bpm.value = '138';
      bpm.dispatchEvent(new Event('change'));
      document.getElementById('btn-tap-tempo').click();
      document.getElementById('btn-transport-play').click();
      document.getElementById('btn-transport-play').click();
    })()`);

    // Open Macro 1 Editor + Add Target + verify physical units
    const macroPhysText = await cdp.evalJs<string>(`(() => {
      const card = document.querySelector('.macro-card[data-macro-id="macro1"]');
      card.querySelectorAll('button').forEach((b) => { if (b.textContent === 'Alvos') b.click(); });
      const addBtn = Array.from(document.querySelectorAll('.macro-assign-editor button')).find((b) => b.textContent.includes('Adicionar Alvo'));
      addBtn.click();
      return document.querySelector('.macro-assign-editor').textContent || '';
    })()`);
    assert.ok(macroPhysText.includes('Mín:') && macroPhysText.includes('Máx:'), 'Macro editor must render physical unit readouts');

    // Record base delay.mix BEFORE modulation
    const baseDelayMixBefore = await cdp.evalJs<number>(
      `Number(document.getElementById('ctrl-delay-mix')?.value)`
    );
    assert.ok(Number.isFinite(baseDelayMixBefore), 'Base delay.mix slider must be finite');

    // Use +Mod hook on Delay Mix -> enables LFO 1 in 'free' mode @ 4 Hz & keeps base slider untouched
    await cdp.evalJs(`(() => {
      const delayMixRow = document.querySelector('.control-row[data-mod-dest="delay.mix"]');
      delayMixRow.querySelector('[data-role="mod-hook-btn"]').click();
      document.getElementById('mod-tab-sources').click();
      let lfo1Card = document.querySelector('.mod-subcard[data-lfo-id="lfo1"]');
      const rmSel = lfo1Card.querySelector('select[aria-label="Modo de Taxa"]');
      if (rmSel && rmSel.value !== 'free') {
        rmSel.value = 'free';
        rmSel.dispatchEvent(new Event('change'));
      }
      lfo1Card = document.querySelector('.mod-subcard[data-lfo-id="lfo1"]');
      const lfo1Chk = lfo1Card.querySelector('input[type="checkbox"]');
      if (lfo1Chk && !lfo1Chk.checked) {
        lfo1Chk.click();
      }
      lfo1Card = document.querySelector('.mod-subcard[data-lfo-id="lfo1"]');
      const rateInp = lfo1Card.querySelector('input[type="number"]');
      if (rateInp) {
        rateInp.value = '4.0';
        rateInp.dispatchEvent(new Event('change'));
      }
    })()`);

    // Sample live AudioWorklet modulation telemetry across ~450 ms and verify real effective variation + untouched base
    await waitForCondition(
      cdp,
      `Boolean(window.__spectralLabApp?.engine?.latestModulationTelemetry?.effectiveDestinations?.['delay.mix'])`,
      'delay.mix effective telemetry active'
    );
    const effSamples: number[] = [];
    for (let s = 0; s < 6; s++) {
      await new Promise((r) => setTimeout(r, 85));
      const snap = await cdp.evalJs<{ base: number; effective: number; markerVisible: boolean; sliderBase: number }>(`(() => {
        const app = window.__spectralLabApp;
        const d = app?.engine?.latestModulationTelemetry?.effectiveDestinations?.['delay.mix'];
        const marker = document.querySelector('.control-row[data-mod-dest="delay.mix"] [data-role="mod-marker"]');
        return {
          base: d ? d.base : NaN,
          effective: d ? d.effective : NaN,
          markerVisible: Boolean(marker && marker.classList.contains('is-visible')),
          sliderBase: Number(document.getElementById('ctrl-delay-mix')?.value),
        };
      })()`);
      if (Number.isFinite(snap.effective)) effSamples.push(snap.effective);
      assert.ok(Math.abs(snap.sliderBase - baseDelayMixBefore) < 1e-6, 'Base slider must stay untouched during active modulation');
    }
    assert.ok(effSamples.length >= 2, 'Live worklet telemetry must report delay.mix effectiveDestinations');
    const effSpread = Math.max(...effSamples) - Math.min(...effSamples);
    assert.ok(effSpread > 0.05, `Effective delay.mix must actually vary under LFO modulation (spread=${effSpread.toFixed(4)})`);

    // Remove the modulation route via UI and verify base value restoration
    await cdp.evalJs(`(() => {
      document.getElementById('mod-tab-matrix').click();
      const rmBtn = Array.from(document.querySelectorAll('.mod-route-row button')).find((b) => b.textContent === 'Remover');
      if (rmBtn) rmBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `!window.__spectralLabApp?.engine?.latestModulationTelemetry?.effectiveDestinations?.['delay.mix']`,
      'Removed route clears delay.mix from effectiveDestinations'
    );
    const restoredInfo = await cdp.evalJs<{ markerVisible: boolean; badgeText: string; sliderBase: number }>(`(() => {
      const row = document.querySelector('.control-row[data-mod-dest="delay.mix"]');
      return {
        markerVisible: Boolean(row?.querySelector('[data-role="mod-marker"]')?.classList.contains('is-visible')),
        badgeText: row?.querySelector('[data-role="mod-eff-badge"]')?.textContent || '',
        sliderBase: Number(document.getElementById('ctrl-delay-mix')?.value),
      };
    })()`);
    assert.equal(restoredInfo.markerVisible, false, 'Effective marker must hide after route removal');
    assert.equal(restoredInfo.badgeText, '', 'Effective badge must clear after route removal');
    assert.ok(Math.abs(restoredInfo.sliderBase - baseDelayMixBefore) < 1e-6, 'Base value preserved after route removal');

    // Memory Bank Capture (M1 then M2 sequentially) -> Memory Sequencer -> morph.source = 'memSeq'
    await cdp.evalJs(`(() => {
      const capBtns = Array.from(document.querySelectorAll('#mem-slots-list .mem-slot-row button')).filter((b) => b.textContent === 'Cap');
      if (capBtns[0]) capBtns[0].click();
    })()`);
    await waitForCondition(
      cdp,
      `(window.__spectralLabApp?.memoryBankSummary?.memory?.occupiedSlots || 0) >= 1`,
      'Memory Bank M1 captured'
    );
    await cdp.evalJs(`(() => {
      const capBtns = Array.from(document.querySelectorAll('#mem-slots-list .mem-slot-row button')).filter((b) => b.textContent === 'Cap');
      if (capBtns[1]) capBtns[1].click();
    })()`);
    await waitForCondition(
      cdp,
      `(window.__spectralLabApp?.memoryBankSummary?.memory?.occupiedSlots || 0) >= 2`,
      'Memory Bank M1 & M2 captured'
    );
    await cdp.evalJs(`(() => {
      const morphSrc = document.getElementById('ctrl-morph-source');
      if (morphSrc) {
        morphSrc.value = 'memSeq';
        morphSrc.dispatchEvent(new Event('change'));
      }
      document.getElementById('mod-tab-sequencers').click();
      const msTitle = Array.from(document.querySelectorAll('#modulation-lab h3')).find((h) => h.textContent.includes('Memory Sequencer'));
      const msCard = msTitle?.nextElementSibling;
      const msChk = msCard?.querySelector('input[type="checkbox"]');
      if (msChk && !msChk.checked) msChk.click();
      // Set fast division 1/16 and length 2 so sequence advances visibly
      const sels = msCard ? Array.from(msCard.querySelectorAll('select')) : [];
      if (sels[0]) { sels[0].value = '1/16'; sels[0].dispatchEvent(new Event('change')); }
      const nums = msCard ? Array.from(msCard.querySelectorAll('input[type="number"]')) : [];
      if (nums[0]) { nums[0].value = '2'; nums[0].dispatchEvent(new Event('change')); }
    })()`);
    await waitForCondition(
      cdp,
      `String(window.__spectralLabApp?.engine?.latestModulationTelemetry?.memorySequencer?.sourceIdentity || '').startsWith('memSeq:M')`,
      'Memory Sequencer activates memSeq:M* source'
    );
    const morphSrcVal = await cdp.evalJs<string>(`document.getElementById('ctrl-morph-source')?.value || ''`);
    assert.equal(morphSrcVal, 'memSeq', 'Morph source must switch to memSeq');

    // Switch through all 5 Modulation Lab tabs & verify MIDI graceful status (denied OR 0 physical devices)
    for (const tabId of ['sources', 'matrix', 'sequencers', 'triggers', 'midi']) {
      await cdp.evalJs(`document.getElementById('mod-tab-${tabId}').click()`);
    }
    await cdp.evalJs(`document.getElementById('btn-init-midi')?.click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.getElementById('midi-unavailable-banner') || document.getElementById('midi-no-device-banner'))`,
      'MIDI graceful fallback status shown'
    );
    const midiBannerText = await cdp.evalJs<string>(
      `(document.getElementById('midi-unavailable-banner') || document.getElementById('midi-no-device-banner'))?.textContent || ''`
    );
    assert.ok(
      midiBannerText.length > 10,
      'Headless browser without hardware MIDI must render graceful fallback banner cleanly'
    );

    // === FLOW C: Contextual Manual Drawer, Search, Card ? Help, Canonical Preset Loader ===
    await cdp.evalJs(`document.getElementById('btn-open-manual').click()`);
    await waitForCondition(cdp, `!document.getElementById('manual-drawer').hidden`, 'Manual drawer opens');
    await cdp.evalJs(`(() => {
      const inp = document.getElementById('manual-search-input');
      inp.value = 'resonator';
      inp.dispatchEvent(new Event('input'));
    })()`);
    const searchHits = await cdp.evalJs<number>(
      `document.querySelectorAll('#manual-drawer .recipe-card').length`
    );
    assert.ok(searchHits >= 1, 'Manual search should find Resonator');

    // Deep-link from Rack card '?' button & click Carregar Preset inside Manual
    await cdp.evalJs(`(() => {
      document.getElementById('btn-close-manual').click();
      const resHelpBtn = document.querySelector('.module-card[data-module-id="resonator"] [data-role="help-btn"]');
      resHelpBtn.click();
    })()`);
    const modManualTitle = await cdp.evalJs<string>(
      `document.querySelector('#manual-drawer .manual-article h3')?.textContent || ''`
    );
    assert.ok(modManualTitle.includes('Harmonic Resonator'), 'Rack ? deep-link opens exact module doc');

    // === FLOW D: Full Preset Recall Convergence (M6.1 + M6 Timbre Sequencer) ===
    await cdp.evalJs(`(() => {
      document.getElementById('btn-close-manual').click();
      const sel = document.getElementById('preset-select');
      sel.value = 'm61-pulse-gate-shimmer';
      sel.dispatchEvent(new Event('change'));
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.bloom?.bypass === false && window.__spectralLabApp?.engine?.effectiveRevision === window.__spectralLabApp?.engine?.stateRevision`,
      'M6.1 full preset recall converges'
    );
    const recallCheck = await cdp.evalJs<{ bpm: string; bloomBypass: boolean; effBpm: number; revMatch: boolean }>(`(() => {
      const app = window.__spectralLabApp;
      return {
        bpm: document.getElementById('input-transport-bpm')?.value || '',
        bloomBypass: app.engine.effectiveState.modules.bloom.bypass,
        effBpm: app.engine.effectiveState.modulation?.transport?.bpm || 0,
        revMatch: app.engine.effectiveRevision === app.engine.stateRevision,
      };
    })()`);
    assert.equal(recallCheck.bpm, '120', 'M6.1 preset updates Transport BPM');
    assert.equal(recallCheck.bloomBypass, false, 'M6.1 preset enables Bloom in worklet');
    assert.equal(recallCheck.effBpm, 120);
    assert.equal(recallCheck.revMatch, true);

    // === FLOW F: M7 Preset Recall, 5 New Cards & End-to-End Worklet Verification ===
    await cdp.evalJs(`(() => {
      const sel = document.getElementById('preset-select');
      sel.value = 'm7-spectral-tape-loop';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.looper?.bypass === false && window.__spectralLabApp?.engine?.effectiveRevision === window.__spectralLabApp?.engine?.stateRevision`,
      'M7 preset recall converges'
    );
    const m7Check = await cdp.evalJs<{ hasCards: boolean; looperEnabled: boolean }>(`(() => {
      const ids = ['granulator', 'looper', 'smear', 'scrambler', 'harmonizer'];
      return {
        hasCards: ids.every((id) => Boolean(document.querySelector('.module-card[data-module-id="' + id + '"]'))),
        looperEnabled: !window.__spectralLabApp.engine.effectiveState.modules.looper.bypass,
      };
    })()`);
    assert.equal(m7Check.hasCards, true, 'All 5 M7 cards must exist in Rack');
    assert.equal(m7Check.looperEnabled, true, 'M7 looper preset activates looper in worklet');

    // Looper: disable quantize for immediate deterministic transition, REC -> PLAY -> speed=0.5 -> OVD -> CLR
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="looper"]');
      const qSel = card.querySelector('#ctrl-loop-quantize');
      if (qSel) { qSel.value = 'off'; qSel.dispatchEvent(new Event('change')); }
      const recBtn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === 'REC');
      if (recBtn) recBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `(window.__spectralLabApp?.engine?.latestModulationTelemetry?.looper?.recordedFrames || 0) >= 6`,
      'Looper records frames cleanly in worklet'
    );
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="looper"]');
      const playBtn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === 'PLAY');
      if (playBtn) playBtn.click();
      const sp = card.querySelector('#ctrl-loop-speed');
      if (sp) { sp.value = '0.5'; sp.dispatchEvent(new Event('input')); sp.dispatchEvent(new Event('change')); }
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.latestModulationTelemetry?.looper?.state === 'PLAYING' && Math.abs((window.__spectralLabApp?.engine?.effectiveState?.modules?.looper?.speed || 0) - 0.5) < 0.05`,
      'Looper switches to PLAY at 0.5x speed'
    );
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="looper"]');
      const ovdBtn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === 'OVD');
      if (ovdBtn) ovdBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.latestModulationTelemetry?.looper?.state === 'OVERDUBBING'`,
      'Looper enters OVERDUB state cleanly'
    );
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="looper"]');
      const clrBtn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === 'CLR');
      if (clrBtn) clrBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.latestModulationTelemetry?.looper?.state === 'EMPTY' && (window.__spectralLabApp?.engine?.latestModulationTelemetry?.looper?.recordedFrames || 0) === 0`,
      'Looper clears logically to EMPTY'
    );

    // Granulator: enable -> activeVoices -> Hold History -> switch profile to compact
    await cdp.evalJs(`(() => {
      if (window.__spectralLabApp.engine.effectiveState.modules.granulator.bypass) {
        document.querySelector('.flow-node[data-module-id="granulator"]')?.click();
      }
    })()`);
    await waitForCondition(
      cdp,
      `(window.__spectralLabApp?.engine?.latestModulationTelemetry?.granulator?.occupiedFrames || 0) >= 2 && (window.__spectralLabApp?.engine?.latestModulationTelemetry?.granulator?.activeVoices || 0) >= 1`,
      'Granulator allocates timeline and activates voices'
    );
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="granulator"]');
      const holdBtn = Array.from(card.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Hold'));
      if (holdBtn) holdBtn.click();
      const profSel = card.querySelector('#ctrl-gran-profile');
      if (profSel) { profSel.value = 'compact'; profSel.dispatchEvent(new Event('change')); }
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.granulator?.holdHistory === true && window.__spectralLabApp?.engine?.latestModulationTelemetry?.granulator?.profile === 'compact'`,
      'Granulator Hold History and compact profile switch converge'
    );

    // Harmonizer: enable + toggle v2, adjust v1 semitones/gain/pan
    await cdp.evalJs(`(() => {
      if (window.__spectralLabApp.engine.effectiveState.modules.harmonizer.bypass) {
        document.querySelector('.flow-node[data-module-id="harmonizer"]')?.click();
      }
      const card = document.querySelector('.module-card[data-module-id="harmonizer"]');
      const v2En = card.querySelector('#ctrl-harm-v2-en');
      if (v2En) { v2En.checked = true; v2En.dispatchEvent(new Event('change')); }
      const v1Semi = card.querySelector('#ctrl-harm-v1-semi');
      if (v1Semi) { v1Semi.value = '7'; v1Semi.dispatchEvent(new Event('input')); v1Semi.dispatchEvent(new Event('change')); }
      const v1Gain = card.querySelector('#ctrl-harm-v1-gain');
      if (v1Gain) { v1Gain.value = '0.65'; v1Gain.dispatchEvent(new Event('input')); v1Gain.dispatchEvent(new Event('change')); }
      const v1Pan = card.querySelector('#ctrl-harm-v1-pan');
      if (v1Pan) { v1Pan.value = '-0.5'; v1Pan.dispatchEvent(new Event('input')); v1Pan.dispatchEvent(new Event('change')); }
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.harmonizer?.bypass === false && window.__spectralLabApp?.engine?.effectiveState?.modules?.harmonizer?.v2Enabled === true && Number(window.__spectralLabApp?.engine?.effectiveState?.modules?.harmonizer?.v1Semitones) === 7`,
      'Harmonizer voice controls converge in worklet'
    );

    // Scrambler: enable, set amount & evolution, click Reseed Permutation
    const scrBeforeGen = await cdp.evalJs<number>(`(() => {
      if (window.__spectralLabApp.engine.effectiveState.modules.scrambler.bypass) {
        document.querySelector('.flow-node[data-module-id="scrambler"]')?.click();
      }
      const card = document.querySelector('.module-card[data-module-id="scrambler"]');
      const amt = card.querySelector('#ctrl-scr-amount');
      if (amt) { amt.value = '0.85'; amt.dispatchEvent(new Event('input')); amt.dispatchEvent(new Event('change')); }
      const evol = card.querySelector('#ctrl-scr-evol');
      if (evol) { evol.value = 'free'; evol.dispatchEvent(new Event('change')); }
      return window.__spectralLabApp?.engine?.latestModulationTelemetry?.scrambler?.mapGeneration ?? 0;
    })()`);
    await cdp.evalJs(`(() => {
      const card = document.querySelector('.module-card[data-module-id="scrambler"]');
      const reseedBtn = Array.from(card.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Reseed'));
      if (reseedBtn) reseedBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.scrambler?.bypass === false && (window.__spectralLabApp?.engine?.latestModulationTelemetry?.scrambler?.mapGeneration ?? 0) > ${scrBeforeGen}`,
      'Scrambler amount, evolution, and Reseed converge'
    );

    // Smear: enable, adjust width/direction/phaseMode, add + remove LFO -> smear.amount route
    await cdp.evalJs(`(() => {
      if (window.__spectralLabApp.engine.effectiveState.modules.smear.bypass) {
        document.querySelector('.flow-node[data-module-id="smear"]')?.click();
      }
      const card = document.querySelector('.module-card[data-module-id="smear"]');
      const fw = card.querySelector('#ctrl-smear-fwidth');
      if (fw) { fw.value = '0.6'; fw.dispatchEvent(new Event('input')); fw.dispatchEvent(new Event('change')); }
      const dir = card.querySelector('#ctrl-smear-dir');
      if (dir) { dir.value = 'upward'; dir.dispatchEvent(new Event('change')); }
      const ph = card.querySelector('#ctrl-smear-phase');
      if (ph) { ph.value = 'coherentSpread'; ph.dispatchEvent(new Event('change')); }
      const smearRow = document.querySelector('.control-row[data-mod-dest="smear.amount"]');
      smearRow?.querySelector('[data-role="mod-hook-btn"]')?.click();
    })()`);
    await waitForCondition(
      cdp,
      `window.__spectralLabApp?.engine?.effectiveState?.modules?.smear?.direction === 'upward' && Boolean(window.__spectralLabApp?.engine?.latestModulationTelemetry?.effectiveDestinations?.['smear.amount'])`,
      'Smear params and LFO modulation route become active'
    );
    await cdp.evalJs(`(() => {
      document.getElementById('mod-tab-matrix').click();
      const rows = Array.from(document.querySelectorAll('.mod-route-row'));
      const smearRoute = rows.find((r) => (r.textContent || '').includes('smear.amount') || r.querySelector('select')?.value === 'smear.amount');
      const rmBtn = Array.from((smearRoute || rows[rows.length - 1])?.querySelectorAll('button') || []).find((b) => b.textContent === 'Remover');
      if (rmBtn) rmBtn.click();
    })()`);
    await waitForCondition(
      cdp,
      `!window.__spectralLabApp?.engine?.latestModulationTelemetry?.effectiveDestinations?.['smear.amount']`,
      'Smear LFO modulation route removal restores state cleanly'
    );

    // Stop AudioWorklet cleanly
    await cdp.evalJs(`document.getElementById('btn-audio-toggle').click()`);

    // === AUDITION LAB CHECK ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${previewPort}/audition.html` });
    await waitForCondition(
      cdp,
      `document.querySelectorAll('#cases-tbody .aud-case-row').length > 0`,
      'Audition Lab comparison cases loaded'
    );
    const m6DemoCount = await cdp.evalJs<number>(`(() => {
      const btnM6 = document.querySelector('[data-cat="m6-modulation-sequencing"]');
      btnM6.click();
      return document.querySelectorAll('#cases-tbody .aud-case-row').length;
    })()`);
    assert.equal(m6DemoCount, 10, 'Audition Lab must filter all 10 M6 modulation demos');
    const m7DemoCount = await cdp.evalJs<number>(`(() => {
      const btnM7 = document.querySelector('[data-cat="m7-spectral-time-transformation"]');
      btnM7.click();
      return document.querySelectorAll('#cases-tbody .aud-case-row').length;
    })()`);
    assert.equal(m7DemoCount, 10, 'Audition Lab must filter all 10 M7 temporal demos');

    assert.equal(
      cdp.pageExceptions.length,
      0,
      `Uncaught page exceptions occurred: ${cdp.pageExceptions.join('; ')}`
    );
    assert.equal(
      cdp.consoleErrors.length,
      0,
      `Browser console errors occurred: ${cdp.consoleErrors.join('; ')}`
    );

    console.log(
      '[test:e2e] PASS — Flows A–D (Worklet running, Transport/Macros/ModLab 5 tabs/Base-vs-Effective/Manual/? Help/Presets) & Audition Lab (10 M6 demos) verified with 0 console/page errors.'
    );
  } finally {
    if (cdp) cdp.close();
    if (browserProc && !browserProc.killed) {
      browserProc.kill();
    }
    if (previewProc && !previewProc.killed) {
      previewProc.kill();
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore Windows locked temp profile cleanup
    }
  }
}

run().catch((err) => {
  console.error('[test:e2e] FAILED:', err);
  process.exitCode = 1;
});
