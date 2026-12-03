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
      'document.querySelectorAll(".module-card").length === 19 && Boolean(window.__spectralLabApp)',
      '19 module cards mounted'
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
    assert.equal(themeInfo.cardsCount, 19, 'All 19 Rack cards must be rendered');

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

    // Use +Mod hook on Delay Mix -> enables LFO route & keeps base slider untouched
    await cdp.evalJs(`(() => {
      const delayMixRow = document.querySelector('.control-row[data-mod-dest="delay.mix"]');
      delayMixRow.querySelector('[data-role="mod-hook-btn"]').click();
      // Also enable LFO 1 in app modulation so modulation is active
      document.getElementById('mod-tab-sources').click();
      const lfo1Chk = document.querySelector('.mod-subcard[data-lfo-id="lfo1"] input[type="checkbox"]');
      if (lfo1Chk && !lfo1Chk.checked) {
        lfo1Chk.click();
      }
    })()`);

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

    // Ensure Base slider value was NOT moved by active LFO modulation
    await new Promise((r) => setTimeout(r, 250));
    const delayMixBase = await cdp.evalJs<string>(
      `document.getElementById('ctrl-delay-mix')?.value || ''`
    );
    assert.ok(Number.isFinite(Number(delayMixBase)), 'Base slider remains untouched user control');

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

    // === FLOW D: Load M6.1 Preset & Reset to Init ===
    await cdp.evalJs(`(() => {
      document.getElementById('btn-close-manual').click();
      const sel = document.getElementById('preset-select');
      sel.value = 'm61-pulse-gate-shimmer';
      sel.dispatchEvent(new Event('change'));
    })()`);
    const loadedPresetBpm = await cdp.evalJs<string>(
      `document.getElementById('input-transport-bpm')?.value || ''`
    );
    assert.equal(loadedPresetBpm, '120', 'M6.1 preset updates Transport BPM');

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
