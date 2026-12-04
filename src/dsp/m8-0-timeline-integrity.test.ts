/**
 * M8.0 Qualification — SpectralTimeline Logical Indexing, Import, Round-Trip, IF Reliability & Clear
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SpectralTimeline,
  TIMELINE_READ_OK,
  TIMELINE_READ_UNDERRUN,
  TIMELINE_READ_OVERWRITTEN,
  TIMELINE_READ_INVALID,
} from './core/spectral-timeline.js';
import { TWO_PI, radPerHopToRadPerSample, radPerSampleToRadPerHop, resolveValidIf } from './core/math.js';

function makeMarkerFrame(K: number, markerL: number, markerR: number, phaseOffset = 0) {
  const magL = new Float32Array(K);
  const phaseL = new Float32Array(K);
  const magR = new Float32Array(K);
  const phaseR = new Float32Array(K);
  for (let k = 1; k < K - 1; k++) {
    magL[k] = markerL + k * 0.001;
    phaseL[k] = ((phaseOffset + k * 0.13) % Math.PI) - Math.PI * 0.5;
    magR[k] = markerR + k * 0.001;
    phaseR[k] = ((phaseOffset + k * 0.21) % Math.PI) - Math.PI * 0.5;
  }
  magL[0] = 0.01;
  magL[K - 1] = 0.02;
  magR[0] = 0.03;
  magR[K - 1] = 0.04;
  return { magL, phaseL, magR, phaseR };
}

test('M8.0 Timeline: updateFrameBySeq logical indexing across clear, re-record, wrap, and import', () => {
  const tl = new SpectralTimeline({
    fftSize: 64,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 8,
    channels: 2,
    representation: 'magPhaseIf',
  });
  const K = tl.numBins;
  const outMagL = new Float32Array(K);
  const outPhL = new Float32Array(K);
  const outMagR = new Float32Array(K);
  const outPhR = new Float32Array(K);
  const outIfL = new Float32Array(K);
  const outIfR = new Float32Array(K);

  // 1. First recording: 5 frames (seq 0..4, maxFrames=8 -> frameSeq=5)
  for (let i = 0; i < 5; i++) {
    const f = makeMarkerFrame(K, 10 + i, 20 + i, i * 0.3);
    tl.writeFramePolar(f.magL, f.phaseL, f.magR, f.phaseR);
  }
  assert.equal(tl.getOldestSeq(), 0);
  assert.equal(tl.getLatestSeq(), 4);

  // Clear -> frameSeq stays 5, writePos = 5 % 8 = 5 (nonzero offset!)
  tl.clear();
  assert.equal(tl.validFrames, 0);
  assert.equal(tl.writePos, 5);
  assert.equal(tl.readFrameBySeq(2, outMagL, outPhL), TIMELINE_READ_UNDERRUN);
  assert.equal(tl.updateFrameBySeq(2, { magL: outMagL }).code, TIMELINE_READ_UNDERRUN);

  // 2. Second recording after clear: 6 frames (seq 5..10, physical slots 5,6,7,0,1,2)
  for (let i = 0; i < 6; i++) {
    const f = makeMarkerFrame(K, 100 + i, 200 + i, i * 0.25);
    tl.writeFramePolar(f.magL, f.phaseL, f.magR, f.phaseR);
  }
  assert.equal(tl.getOldestSeq(), 5);
  assert.equal(tl.getLatestSeq(), 10);

  // Overdub update by logical sequence 7 (physical slot 7) and 9 (physical slot 1)
  const upd7 = makeMarkerFrame(K, 777, 888, 0.7);
  const revBefore = tl.revision;
  const res7 = tl.updateFrameBySeq(7, upd7);
  assert.equal(res7.ok, true);
  assert.equal(res7.slot, 7);
  assert.equal(tl.revision, revBefore + 1);

  const upd9 = makeMarkerFrame(K, 999, 1111, 0.9);
  const res9 = tl.updateFrameBySeq(9, upd9);
  assert.equal(res9.ok, true);
  assert.equal(res9.slot, 1);

  // Verify EXACT logical frames modified and neighbors untouched
  assert.equal(tl.readFrameBySeq(6, outMagL, outPhL, outMagR, outPhR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - (101 + 5 * 0.001)) < 1e-4);
  assert.equal(tl.readFrameBySeq(7, outMagL, outPhL, outMagR, outPhR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - (777 + 5 * 0.001)) < 1e-4);
  assert.ok(Math.abs(outMagR[5] - (888 + 5 * 0.001)) < 1e-4);
  assert.equal(tl.readFrameBySeq(8, outMagL, outPhL, outMagR, outPhR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - (103 + 5 * 0.001)) < 1e-4);
  assert.equal(tl.readFrameBySeq(9, outMagL, outPhL, outMagR, outPhR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - (999 + 5 * 0.001)) < 1e-4);

  // 3. Wrap ring buffer -> seq 5..8 overwritten when writing 6 more frames (seq 11..16)
  for (let i = 0; i < 6; i++) {
    const f = makeMarkerFrame(K, 300 + i, 400 + i, i * 0.1);
    tl.writeFramePolar(f.magL, f.phaseL, f.magR, f.phaseR);
  }
  assert.equal(tl.getOldestSeq(), 9);
  assert.equal(tl.getLatestSeq(), 16);
  // Sequence 7 is now overwritten -> update MUST reject
  assert.equal(tl.updateFrameBySeq(7, upd7).code, TIMELINE_READ_OVERWRITTEN);
  assert.equal(tl.updateFrameBySeq(999, upd7).code, TIMELINE_READ_UNDERRUN);
  assert.equal(tl.updateFrameBySeq(10.5, upd7).code, TIMELINE_READ_INVALID);
  assert.equal(tl.updateFrameBySeq(NaN, upd7).code, TIMELINE_READ_INVALID);

  // 4. Import after clear & update by seq
  const asset = tl.exportAsset();
  assert.ok(asset);
  tl.clear();
  const imp = tl.importAsset(asset);
  assert.equal(imp.ok, true);
  const oldAfterImp = tl.getOldestSeq();
  const updFirst = makeMarkerFrame(K, 555, 666, 0.2);
  assert.equal(tl.updateFrameBySeq(oldAfterImp, updFirst).ok, true);
  assert.equal(tl.readFrameBySeq(oldAfterImp, outMagL, outPhL, outMagR, outPhR, outIfL, outIfR), TIMELINE_READ_OK);
  assert.ok(Math.abs(outMagL[5] - (555 + 5 * 0.001)) < 1e-4);
  assert.ok(Number.isFinite(outIfL[5]));
  assert.ok(Number.isFinite(outIfR[5]));
});

test('M8.0 Timeline: strict import validation, mismatch rejection, and lossless/bounded round-trip', () => {
  const tlStereoIf = new SpectralTimeline({
    fftSize: 64,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 8,
    channels: 2,
    representation: 'magPhaseIf',
  });
  const K = tlStereoIf.numBins;
  for (let i = 0; i < 4; i++) {
    const f = makeMarkerFrame(K, 20 + i, 40 + i, i * 0.35);
    tlStereoIf.writeFramePolar(f.magL, f.phaseL, f.magR, f.phaseR);
  }
  const snapRev = tlStereoIf.revision;
  const snapOldest = tlStereoIf.getOldestSeq();
  const snapValid = tlStereoIf.validFrames;

  // Export mono magnitude asset and verify default rejection into stereo magPhaseIf
  const tlMonoMag = new SpectralTimeline({
    fftSize: 64,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 8,
    channels: 1,
    representation: 'magnitude',
  });
  for (let i = 0; i < 3; i++) {
    const f = makeMarkerFrame(K, 1 + i, 1 + i);
    tlMonoMag.writeFramePolar(f.magL, f.phaseL);
  }
  const monoMagAsset = tlMonoMag.exportAsset()!;

  const rejRep = tlStereoIf.importAsset(monoMagAsset);
  assert.equal(rejRep.ok, false);
  assert.equal(tlStereoIf.revision, snapRev);
  assert.equal(tlStereoIf.getOldestSeq(), snapOldest);
  assert.equal(tlStereoIf.validFrames, snapValid);

  // Even with allowRepresentationConversion, magnitude -> magPhaseIf without allowSyntheticPhase must reject
  const rejSynth = tlStereoIf.importAsset(monoMagAsset, {
    allowRepresentationConversion: true,
    allowChannelConversion: true,
  });
  assert.equal(rejSynth.ok, false);
  assert.equal(tlStereoIf.revision, snapRev);

  // Reject F32 overflow, NaN, bad phase, bad geometry, wrong frameCount
  const validAsset = tlStereoIf.exportAsset()!;
  const badF32 = structuredClone(validAsset);
  badF32.frames[0].magL[3] = 1e40;
  assert.equal(tlStereoIf.importAsset(badF32).ok, false);

  const badPhase = structuredClone(validAsset) as any;
  badPhase.frames[0].phaseL[3] = 50.0;
  assert.equal(tlStereoIf.importAsset(badPhase).ok, false);

  const badCount = structuredClone(validAsset);
  badCount.frameCount = 999;
  assert.equal(tlStereoIf.importAsset(badCount).ok, false);
  assert.equal(tlStereoIf.revision, snapRev);

  // Round-trip across all combinations: (mono, stereo) x (magnitude, complex, magPhaseIf) x (wrapped, partial)
  for (const channels of [1, 2] as const) {
    for (const representation of ['magnitude', 'complex', 'magPhaseIf'] as const) {
      const src = new SpectralTimeline({ fftSize: 64, overlap: 4, sampleRate: 48000, maxFrames: 6, channels, representation });
      // Write 9 frames into maxFrames=6 so it wraps circularly
      for (let i = 0; i < 9; i++) {
        const f = makeMarkerFrame(K, 5 + i, 15 + i, i * 0.4);
        src.writeFramePolar(f.magL, f.phaseL, f.magR, f.phaseR);
      }
      const exp = src.exportAsset()!;
      const dst = new SpectralTimeline({ fftSize: 64, overlap: 4, sampleRate: 48000, maxFrames: 6, channels, representation });
      const impRes = dst.importAsset(exp);
      assert.equal(impRes.ok, true);
      assert.equal(dst.validFrames, 6);

      const mL1 = new Float32Array(K), pL1 = new Float32Array(K), mR1 = new Float32Array(K), pR1 = new Float32Array(K), wL1 = new Float32Array(K);
      const mL2 = new Float32Array(K), pL2 = new Float32Array(K), mR2 = new Float32Array(K), pR2 = new Float32Array(K), wL2 = new Float32Array(K);
      for (let i = 0; i < 6; i++) {
        src.readFrameBySeq(src.getOldestSeq() + i, mL1, pL1, mR1, pR1, wL1);
        dst.readFrameBySeq(dst.getOldestSeq() + i, mL2, pL2, mR2, pR2, wL2);
        for (let k = 0; k < K; k++) {
          assert.ok(Math.abs(mL1[k] - mL2[k]) < 1e-4, `magL mismatch ${representation}/${channels} k=${k}`);
          if (channels === 2) {
            assert.ok(Math.abs(mR1[k] - mR2[k]) < 1e-4, `magR mismatch ${representation}/${channels} k=${k}`);
          }
          if (representation === 'magPhaseIf') {
            assert.ok(Math.abs(wL1[k] - wL2[k]) < 1e-4, `ifL mismatch ${representation}/${channels} k=${k}`);
          }
        }
      }
    }
  }
});

test('M8.0 Timeline: IF reliability fallback on silence, discontinuity invalidation, unit helpers, and logical clear vs physicalReset', () => {
  const tl = new SpectralTimeline({
    fftSize: 128,
    overlap: 4,
    sampleRate: 48000,
    maxFrames: 16,
    channels: 1,
    representation: 'magPhaseIf',
  });
  const K = tl.numBins;
  const hop = tl.hopSize;
  const bin5Nom = (TWO_PI * 5 * hop) / 128;

  // Unit conversion & resolveValidIf(0)
  assert.equal(resolveValidIf(0, 1.23), 0);
  assert.equal(resolveValidIf(NaN, 1.23), 1.23);
  assert.ok(Math.abs(radPerSampleToRadPerHop(radPerHopToRadPerSample(bin5Nom, hop), hop) - bin5Nom) < 1e-12);

  // Silent frames must fall back to nominal bin frequency (not bogus random phase diffs)
  const silentMag = new Float32Array(K);
  const randPhase = new Float32Array(K).fill(2.5);
  tl.writeFramePolar(silentMag, randPhase);
  randPhase.fill(-2.1);
  const seqSilent = tl.writeFramePolar(silentMag, randPhase);
  const outM = new Float32Array(K);
  const outP = new Float32Array(K);
  const outIf = new Float32Array(K);
  tl.readFrameBySeq(seqSilent, outM, outP, null, null, outIf);
  assert.ok(Math.abs(outIf[5] - bin5Nom) < 1e-5, `Silent frame IF must fall back to nominal ${bin5Nom}, got ${outIf[5]}`);

  // Active frames track phase diff; discontinuity invalidation resets to nominal on next frame
  const activeMag = new Float32Array(K).fill(1.0);
  const ph1 = new Float32Array(K).fill(0.0);
  const ph2 = new Float32Array(K).fill(bin5Nom + 0.25);
  tl.writeFramePolar(activeMag, ph1);
  const seqCont = tl.writeFramePolar(activeMag, ph2);
  tl.readFrameBySeq(seqCont, outM, outP, null, null, outIf);
  assert.ok(Math.abs(outIf[5] - (bin5Nom + 0.25)) < 1e-4);

  tl.invalidatePhaseContinuity();
  const ph3 = new Float32Array(K).fill(0.9);
  const seqPostBreak = tl.writeFramePolar(activeMag, ph3);
  tl.readFrameBySeq(seqPostBreak, outM, outP, null, null, outIf);
  assert.ok(Math.abs(outIf[5] - bin5Nom) < 1e-5, 'Discontinuity must fall back to nominal IF');

  // Logical clear must prevent reading prior data without zeroing backing arrays; physicalReset zeroes them
  const activeSlot = seqPostBreak % tl.maxFrames;
  tl.clear();
  assert.equal(tl.readFrameBySeq(seqPostBreak, outM, outP), TIMELINE_READ_UNDERRUN);
  assert.ok(tl.magL![activeSlot * K + 5] > 0, 'Logical clear keeps backing array untouched while slotSeq blocks reads');
  tl.physicalReset();
  assert.equal(tl.magL![activeSlot * K + 5], 0, 'physicalReset zeroes backing spectral arrays');
});
