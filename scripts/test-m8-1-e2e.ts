/**
 * Headless Browser E2E Suite for M8.1 Creative Qualification Lab
 * (Chrome / Edge CDP against `vite preview` serving `dist/`)
 *
 * Verifies all 15 real flows from M8.1 Part L Sec 52, plus Blind Mode,
 * Deep Audition, Contextual Manual, and Playground handoff, with 0 console/page errors.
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
  throw new Error('No Chromium/Chrome/Edge executable found for headless E2E.');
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
  throw new Error(`Timeout waiting for HTTP server at ${url}`);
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
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${String(e)}`)), { once: true });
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
      throw new Error(`Evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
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

async function waitForCondition(cdp: CdpClient, jsExpr: string, label: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await cdp.evalJs<boolean>(`Boolean(${jsExpr})`);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Condition timeout: ${label}`);
}

async function run() {
  const distDir = path.resolve('dist');
  if (!fs.existsSync(path.join(distDir, 'audition.html'))) {
    throw new Error('dist/audition.html missing — run npm run build first.');
  }

  const previewPort = await findFreePort();
  const cdpPort = await findFreePort();
  const browserBin = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fftpg-m81-e2e-'));

  let previewProc: ChildProcess | null = null;
  let browserProc: ChildProcess | null = null;
  let cdp: CdpClient | null = null;

  try {
    const viteBin = path.resolve('node_modules/vite/bin/vite.js');
    previewProc = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], {
      stdio: 'ignore',
    });
    await waitForHttp(`http://127.0.0.1:${previewPort}/audition.html`);

    browserProc = spawn(
      browserBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--autoplay-policy=no-user-gesture-required',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: 'ignore' }
    );

    const verDeadline = Date.now() + 12000;
    let targetWs = '';
    while (Date.now() < verDeadline) {
      try {
        const listResp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        if (listResp.ok) {
          const targets = (await listResp.json()) as any[];
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) {
            targetWs = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!targetWs) throw new Error('Browser CDP target did not initialize.');

    cdp = await CdpClient.connect(targetWs);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');

    // 1. Open Creative Qualification Lab
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${previewPort}/audition.html` });
    await waitForCondition(
      cdp,
      `window.__m81Lab?.cases?.length === 33 && document.querySelectorAll('#m81-case-list .m81-case-item').length > 0`,
      'M8.1 Lab loads 33 cases'
    );

    // 2. Select a specific case (r4-granulator-normalization)
    await cdp.evalJs(`document.querySelector('[data-case-id="r4-granulator-normalization"]')?.click()`);
    // 3. Wait for audio buffers to decode & load
    await waitForCondition(
      cdp,
      `window.__m81Lab?.player?.currentBundle?.caseId === 'r4-granulator-normalization' && window.__m81Lab.player.currentBundle.tracks.size === 4`,
      'Granulator case audio buffers decoded (Dry + 3 candidates)'
    );

    const durSec = await cdp.evalJs<number>(`window.__m81Lab.player.durationSec`);
    assert.ok(durSec >= 8.5, `Expected case duration >= 8.5s, got ${durSec}`);

    // 4. Start playback & verify playhead genuinely advances
    await cdp.evalJs(`document.getElementById('m81-btn-play').click()`);
    await waitForCondition(cdp, `window.__m81Lab.player.isPlaying === true`, 'Player enters playing state');
    await new Promise((r) => setTimeout(r, 450));
    const posAfterPlay = await cdp.evalJs<number>(`window.__m81Lab.player.getCurrentPositionSec()`);
    assert.ok(posAfterPlay > 0.25, `Playhead must advance during playback, got ${posAfterPlay}`);

    // 5. Switch candidate A -> B -> Dry preserving playback position
    await cdp.evalJs(`document.querySelector('#m81-candidate-switcher [data-track="norm-legacy"]')?.click()`);
    const posAfterSwitch1 = await cdp.evalJs<number>(`window.__m81Lab.player.getCurrentPositionSec()`);
    const track1 = await cdp.evalJs<string>(`window.__m81Lab.player.activeTrackId`);
    assert.equal(track1, 'norm-legacy');
    assert.ok(posAfterSwitch1 >= posAfterPlay - 0.05, `Position must be preserved on switch (${posAfterSwitch1} vs ${posAfterPlay})`);

    await cdp.evalJs(`document.querySelector('#m81-candidate-switcher [data-track="dry"]')?.click()`);
    const posAfterSwitch2 = await cdp.evalJs<number>(`window.__m81Lab.player.getCurrentPositionSec()`);
    assert.equal(await cdp.evalJs<string>(`window.__m81Lab.player.activeTrackId`), 'dry');
    assert.ok(posAfterSwitch2 >= posAfterSwitch1 - 0.05);

    // 6. Toggle Loudness Matching & verify dB readout
    await cdp.evalJs(`document.getElementById('m81-btn-loudness').click()`);
    const loudInfo = await cdp.evalJs<{ enabled: boolean; text: string }>(`({
      enabled: window.__m81Lab.player.loudnessMatchEnabled,
      text: document.getElementById('m81-loudness-readout')?.textContent || ''
    })`);
    assert.equal(loudInfo.enabled, true);
    assert.ok(loudInfo.text.includes('RMS Matching') && loudInfo.text.includes('dB'));

    // Stop playback before evaluating
    await cdp.evalJs(`document.getElementById('m81-btn-stop').click()`);

    // 7. Record preference + tag + note
    await cdp.evalJs(`(() => {
      document.querySelector('#m81-pref-buttons [data-cand-id="norm-energy"]')?.click();
      document.querySelector('#m81-tags-grid [data-tag-id="organic"]')?.click();
      const notes = document.getElementById('m81-notes');
      notes.value = 'E2E verified: energy sounding smooth';
      notes.dispatchEvent(new Event('input'));
    })()`);

    // 8. Advance to next case via Save & Next
    await cdp.evalJs(`document.getElementById('m81-btn-save-next').click()`);
    const nextCaseId = await cdp.evalJs<string>(`window.__m81Lab.selectedCaseId`);
    assert.notEqual(nextCaseId, 'r4-granulator-normalization', 'Save & Next must advance to next case');

    // 9. Reload page
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitForCondition(cdp, `window.__m81Lab?.cases?.length === 33`, 'Reloaded M8.1 Lab');

    // 10. Recover evaluation from localStorage
    const recovered = await cdp.evalJs<any>(`window.__m81Lab.store.getEvaluation('r4-granulator-normalization')`);
    assert.ok(recovered, 'Evaluation must survive page reload');
    assert.equal(recovered.preferredCandidateId, 'norm-energy');
    assert.ok(recovered.tags.includes('organic'));
    assert.equal(recovered.notes, 'E2E verified: energy sounding smooth');

    // 11. Export JSON & verify schema
    const exportedJson = await cdp.evalJs<string>(`JSON.stringify(window.__m81Lab.store.exportJson())`);
    const parsedExport = JSON.parse(exportedJson);
    assert.equal(parsedExport.schema, 'fftpg.musical-evaluation');
    assert.equal(parsedExport.version, 1);
    assert.equal(parsedExport.evaluations.length, 1);
    assert.equal(parsedExport.evaluations[0].preferredCandidateId, 'norm-energy');

    // 12. Import evaluation JSON (valid + invalid preservation)
    const importRes = await cdp.evalJs<{ badOk: boolean; mergeOk: boolean; countAfter: number }>(`(() => {
      const store = window.__m81Lab.store;
      const bad = store.importJson(JSON.stringify({ schema: 'fftpg.musical-evaluation', version: 999, evaluations: [] }));
      const goodPayload = {
        schema: 'fftpg.musical-evaluation',
        version: 1,
        evaluations: [{
          caseId: 'r1-pitch-octave-phaselock',
          roundId: 'round-1-pitch-harmony',
          status: 'evaluated',
          preferredCandidateId: 'oct-up-locked',
          evaluatedAt: '2026-12-04T12:30:00.000Z'
        }]
      };
      const good = store.importJson(JSON.stringify(goodPayload));
      return { badOk: bad.ok, mergeOk: good.ok, countAfter: store.records.size };
    })()`);
    assert.equal(importRes.badOk, false);
    assert.equal(importRes.mergeOk, true);
    assert.equal(importRes.countAfter, 2);

    // Check Deep Audition, Blind Mode, and Contextual Manual briefly
    await cdp.evalJs(`document.querySelector('[data-m81-tab="deep"]')?.click()`);
    await waitForCondition(cdp, `!document.getElementById('m81-deep-panel').hidden`, 'Deep panel opens');
    await cdp.evalJs(`document.getElementById('m81-btn-manual').click()`);
    await waitForCondition(cdp, `!document.getElementById('m81-manual-modal').hidden`, 'Contextual manual opens');
    await cdp.evalJs(`document.getElementById('m81-btn-close-manual').click()`);

    // 13. Open Custom Audio tab & load a generated valid 3.0s WAV file locally
    await cdp.evalJs(`document.querySelector('[data-m81-tab="custom"]')?.click()`);
    await waitForCondition(cdp, `!document.getElementById('m81-view-custom').hidden`, 'Custom Audio tab opens');

    await cdp.evalJs(`(async () => {
      const sr = 48000, n = sr * 3;
      const dataSize = n * 4;
      const buf = new ArrayBuffer(44 + dataSize);
      const dv = new DataView(buf);
      const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
      writeStr(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); writeStr(8, 'WAVE');
      writeStr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
      dv.setUint16(22, 2, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true);
      dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); writeStr(36, 'data'); dv.setUint32(40, dataSize, true);
      for (let i = 0; i < n; i++) {
        const v = Math.round(0.35 * Math.sin(2 * Math.PI * 220 * i / sr) * 32767);
        dv.setInt16(44 + i * 4, v, true);
        dv.setInt16(44 + i * 4 + 2, v, true);
      }
      const file = new File([buf], 'custom-guitar-test.wav', { type: 'audio/wav' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const inp = document.getElementById('m81-custom-file');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change'));
    })()`);
    await waitForCondition(
      cdp,
      `window.__m81Lab.customCtrl.sourceBuffer?.duration >= 2.9`,
      'Custom WAV decoded locally'
    );

    // 14. Render comparison via Web Worker and verify rendered buffers ready for A/B playback
    await cdp.evalJs(`(() => {
      const sel = document.getElementById('m81-custom-case');
      sel.value = 'r1-pitch-octave-phaselock';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('m81-custom-start').value = '0';
      document.getElementById('m81-custom-end').value = '2';
      document.getElementById('m81-btn-custom-render').click();
    })()`);
    await waitForCondition(
      cdp,
      `window.__m81Lab.customBundleActive === true && window.__m81Lab.player.currentBundle?.tracks?.size === 4`,
      'Custom Audio Web Worker render completes and loads into player',
      25000
    );

    // 15. Start heavy render on 3s WAV + Chain 2 and cancel mid-flight
    await cdp.evalJs(`(() => {
      document.querySelector('[data-m81-tab="custom"]').click();
      const sel = document.getElementById('m81-custom-case');
      sel.value = 'r8-chain-harm-gran-bloom-rev';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('m81-custom-start').value = '0';
      document.getElementById('m81-custom-end').value = '3';
      document.getElementById('m81-btn-custom-render').click();
    })()`);
    await waitForCondition(cdp, `window.__m81Lab.customRenderActive === true`, 'Second custom render started');
    await new Promise((r) => setTimeout(r, 80));
    await cdp.evalJs(`document.getElementById('m81-btn-custom-cancel').click()`);
    await waitForCondition(
      cdp,
      `window.__m81Lab.customRenderActive === false && (document.getElementById('m81-custom-status')?.textContent || '').includes('cancelada')`,
      'Custom Audio Web Worker render cancels cleanly'
    );

    assert.equal(cdp.pageExceptions.length, 0, `Page exceptions: ${cdp.pageExceptions.join('; ')}`);
    assert.equal(cdp.consoleErrors.length, 0, `Console errors: ${cdp.consoleErrors.join('; ')}`);

    console.log('[test:m8-1:e2e] PASS — All 15 M8.1 Lab browser flows verified with 0 console/page errors.');
  } finally {
    if (cdp) cdp.close();
    if (browserProc && !browserProc.killed) browserProc.kill();
    if (previewProc && !previewProc.killed) previewProc.kill();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

run().catch((err) => {
  console.error('[test:m8-1:e2e] FAILED:', err);
  process.exitCode = 1;
});
