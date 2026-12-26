import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { Compositor } from '../../compositor/compositor';
import type { RecipeNode } from '../../compositor/types';
import { createUnusualEffect } from '../../viewer/particles';
import { collectPointsStats } from './particleChecks';
import { compositorSchedulingChecks, type CheckResult } from './schedulingChecks';
import './selftest.css';

// /?selftest=1 checks the compositor's pixel math against JS reference values that use the
// same sRGB and combine formulas as compositor_ps2x.fxc. Reports PASS/FAIL to console, title and DOM.

function srgb2lin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function lin2srgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

// A solid gray PNG data URL with the given 0..255 value.
function solid(value: number): string {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgb(${value},${value},${value})`;
  ctx.fillRect(0, 0, 4, 4);
  return c.toDataURL('image/png');
}

interface Case {
  name: string;
  recipe: RecipeNode;
  expected: number[]; // linear rgb, optionally with alpha
  tol: number;
}

function buildCases(): { cases: Case[]; texMap: Record<string, string> } {
  const A = 200,
    B = 150,
    SEL = 188;
  const linA = srgb2lin(A / 255);
  const linB = srgb2lin(B / 255);
  const linSel = srgb2lin(SEL / 255);

  const texA = solid(A);
  const texB = solid(B);
  const texSel = solid(SEL);
  // groups map sampled raw (no sRGB decode): solid group id byte 16.
  const groupsUniform16 = solid(16);

  const lookupA: RecipeNode = { type: 'texture_lookup', texture: 'A' };
  const lookupB: RecipeNode = { type: 'texture_lookup', texture: 'B' };
  const lookupSel: RecipeNode = { type: 'texture_lookup', texture: 'SEL' };

  // min == max, so the value does not depend on the seed.
  const combineGamma = 1.5;
  // AdjustLevels applies gamma to the sRGB-encoded value.
  const adjusted = srgb2lin(lin2srgb(linA * linB) ** combineGamma);

  const cases: Case[] = [
    {
      name: 'Multiply  (c0 * c1)',
      recipe: { type: 'combine_multiply', nodes: [lookupA, lookupB] },
      expected: [linA * linB, linA * linB, linA * linB],
      tol: 0.02,
    },
    {
      name: 'Multiply n-ary  (c0 * c1 * c2)',
      recipe: { type: 'combine_multiply', nodes: [lookupA, lookupB, lookupSel] },
      expected: [linA * linB * linSel, linA * linB * linSel, linA * linB * linSel],
      tol: 0.02,
    },
    {
      name: 'Add  (c0 + c1)',
      recipe: { type: 'combine_add', nodes: [lookupA, lookupB] },
      expected: [linA + linB, linA + linB, linA + linB],
      tol: 0.02,
    },
    {
      name: 'Lerp  mix(c0, c1, sel.x)',
      recipe: { type: 'combine_lerp', nodes: [lookupA, lookupB, lookupSel] },
      expected: [
        linA + (linB - linA) * linSel,
        linA + (linB - linA) * linSel,
        linA + (linB - linA) * linSel,
      ],
      tol: 0.02,
    },
    {
      name: 'Select leaf  group id 16 matches [16] -> white',
      recipe: { type: 'select', groups: 'G16', select: [16] },
      expected: [1, 1, 1],
      tol: 0.01,
    },
    {
      name: 'Select leaf  group id 16 vs [32] -> black',
      recipe: { type: 'select', groups: 'G16', select: [32] },
      expected: [0, 0, 0],
      tol: 0.01,
    },
    {
      name: 'Combine output adjust  gamma on multiply result',
      recipe: {
        type: 'combine_multiply',
        adjustGamma: [combineGamma, combineGamma],
        nodes: [lookupA, lookupB],
      },
      expected: [adjusted, adjusted, adjusted],
      tol: 0.02,
    },
    {
      name: 'Sticker without spec map writes matte alpha',
      recipe: {
        type: 'apply_sticker',
        stickers: [{ base: 'STICKER', weight: 1 }],
        destTl: [0, 0],
        destTr: [1, 0],
        destBl: [0, 1],
        nodes: [lookupA],
      },
      expected: [1, 1, 1, 0],
      tol: 0.02,
    },
  ];

  const texMap: Record<string, string> = {
    A: texA,
    B: texB,
    SEL: texSel,
    G16: groupsUniform16,
    STICKER: solid(255),
  };
  return { cases, texMap };
}

// Effect checks: each unusual effect on c_rocketlauncher, anchored at identity and stepped 5 s at 60 Hz.

const MODEL_RADIUS = 40; // roughly the rocket launcher's half-length

async function readyEffect(id: string, center: THREE.Vector3) {
  const effect = createUnusualEffect(id, MODEL_RADIUS, 'c_rocketlauncher', center);
  if (!effect) throw new Error(`Unknown unusual effect ${id}.`);
  effect.updateAnchor(new THREE.Matrix4());
  const t0 = performance.now();
  while (effect.object.children.length === 0 && performance.now() - t0 < 8000) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return effect;
}

// Distance from p to the segment [a, b], and the clamped fraction t of the closest point.
function pointToSegment(
  p: [number, number, number],
  a: [number, number, number],
  b: [number, number, number],
): { dist: number; t: number } {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = abLenSq > 1e-12 ? (apx * abx + apy * aby + apz * abz) / abLenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = a[0] + abx * t, cy = a[1] + aby * t, cz = a[2] + abz * t;
  return { dist: Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz), t };
}

async function runEffectSimChecks(): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const base = import.meta.env.BASE_URL;
  const attachments: Record<string, Record<string, { pos: [number, number, number] }>> = await fetch(`${base}data/effects/attachments.json`).then((r) => r.json());
  const unusual0 = attachments.c_rocketlauncher.unusual_0.pos;
  const unusual5 = attachments.c_rocketlauncher.unusual_5.pos;
  const center = new THREE.Vector3(unusual0[0], unusual0[1], (unusual0[2] + unusual5[2]) / 2);

  for (const id of ['hot', 'isotope', 'cool', 'energy_orb', 'sparkle']) {
    const effect = await readyEffect(id, center);
    for (let i = 0; i < 300; i++) effect.update(1 / 60);
    const stats = collectPointsStats(effect.object);
    const totalAlive = stats.reduce((n, s) => n + s.alive, 0);
    const totalNan = stats.reduce((n, s) => n + s.nan, 0);
    const maxDist = Math.max(0, ...stats.map((s) => s.maxDist([center.x, center.y, center.z])));

    const minimumPopulation = id === 'sparkle' ? 1 : 20;
    out.push({
      name: `Effects: ${id} population (alive, NaN, systems)`,
      pass: totalAlive >= minimumPopulation && totalNan === 0 && stats.length >= 1,
      got: [totalAlive, totalNan, stats.length],
      expected: [minimumPopulation, 0, 1],
    });
    out.push({
      name: `Effects: ${id} bounded (max dist from model center)`,
      pass: Number.isFinite(maxDist) && maxDist < MODEL_RADIUS * 5,
      got: [maxDist, 0, 0],
      expected: [MODEL_RADIUS * 5, 0, 0],
    });

    if (id === 'energy_orb') {
      const orb = stats.find((s) => s.name.includes('energyorb'));
      // Path constraint: min and max distance are both 0 in the extracted data, so particles
      // snap onto the CP0 to CP5 segment. Ages should spread along it, so particles travel.
      let maxSegDist = 0;
      let minT = Infinity;
      let maxT = -Infinity;
      if (orb) {
        for (const pt of orb.livePoints) {
          const { dist, t } = pointToSegment(pt, unusual0, unusual5);
          maxSegDist = Math.max(maxSegDist, dist);
          minT = Math.min(minT, t);
          maxT = Math.max(maxT, t);
        }
      }
      const tSpread = orb && orb.livePoints.length ? maxT - minT : 0;
      out.push({
        name: 'Effects: energy orb path constraint (on CP0->CP5 segment, spread along it)',
        pass: !!orb && orb.livePoints.length >= 10 && maxSegDist < 0.5 && tSpread > 0.3,
        got: [maxSegDist, tSpread, orb ? orb.livePoints.length : 0],
        expected: [0.5, 0.3, 10],
      });
    }
    if (id === 'cool') {
      // Each child system (barrel, vapour, icecubes, snowflakes) needs its leaf materials to
      // resolve, so each should have live points.
      const barrel = stats.find((s) => s.name.endsWith('_barrel'));
      const vapour = stats.find((s) => s.name.endsWith('_rocketlauncher_1'));
      const icecubes = stats.find((s) => s.name.endsWith('_icecubes'));
      const snowflakes = stats.find((s) => s.name.endsWith('_snowflakes'));
      out.push({
        name: 'Effects: cool barrel glow alive and hugging the muzzle (CP0->CP1 path constraint)',
        pass: !!barrel && barrel.alive > 0 && barrel.maxDist(unusual0) < MODEL_RADIUS,
        got: [barrel ? barrel.alive : 0, barrel ? barrel.maxDist(unusual0) : -1, 0],
        expected: [1, MODEL_RADIUS, 0],
      });
      out.push({
        name: 'Effects: cool vapour/icecubes/snowflakes systems alive',
        pass: !!vapour && vapour.alive > 0 && !!icecubes && icecubes.alive > 0 && !!snowflakes && snowflakes.alive > 0,
        got: [vapour ? vapour.alive : 0, icecubes ? icecubes.alive : 0, snowflakes ? snowflakes.alive : 0],
        expected: [1, 1, 1],
      });
    }
    effect.dispose();
  }
  return out;
}

// A view-angle preset or reset moves the weapon in one frame. Uses "hot": the energy orb's
// path constraint re-derives its motion every frame and would hide a bad teleport, while
// hot's Movement Lock to Control Point reads the raw one-frame delta.
async function runTeleportCheck(): Promise<CheckResult[]> {
  const effect = await readyEffect('hot', new THREE.Vector3(0, 0, 0));
  for (let i = 0; i < 120; i++) effect.update(1 / 60);

  // Instant transform snap, as a view preset or reset makes.
  const teleportPos = new THREE.Vector3(500, -300, 200);
  const teleportMatrix = new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(teleportPos);
  effect.updateAnchor(teleportMatrix);
  effect.notifyTeleport();
  effect.update(1 / 60);

  const stats = collectPointsStats(effect.object);
  const totalAlive = stats.reduce((n, s) => n + s.alive, 0);
  const maxDist = Math.max(0, ...stats.map((s) => s.maxDist([teleportPos.x, teleportPos.y, teleportPos.z])));
  effect.dispose();
  return [{
    name: 'Effects: teleport invariant (no scatter after instant anchor jump)',
    pass: totalAlive > 0 && Number.isFinite(maxDist) && maxDist < MODEL_RADIUS * 5,
    got: [maxDist, totalAlive, 0],
    expected: [MODEL_RADIUS * 5, totalAlive, 0],
  }];
}

// Guards the energy orb alpha fade fix. Particles once died at an absolute fade time instead of
// their lifetime, so emission stalled in bursts. Alive count should hold steady after warmup.
async function runEnergyOrbContinuityCheck(): Promise<CheckResult[]> {
  const effect = await readyEffect('energy_orb', new THREE.Vector3(0, 0, 0));
  for (let i = 0; i < 240; i++) effect.update(1 / 60); // 4s warmup to steady state

  const samples: number[] = [];
  for (let s = 0; s < 12; s++) {
    for (let i = 0; i < 15; i++) effect.update(1 / 60); // 0.25s per sample, 3s total
    const stats = collectPointsStats(effect.object);
    const orb = stats.find((st) => st.name.includes('energyorb'));
    samples.push(orb ? orb.alive : 0);
  }
  effect.dispose();

  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const minS = Math.min(...samples);
  const maxS = Math.max(...samples);
  const amplitude = mean > 0 ? (maxS - minS) / mean : Number.POSITIVE_INFINITY;
  return [{
    name: 'Effects: energy orb spawn continuity (steady alive count, no burst/oscillation)',
    pass: mean > 10 && minS > 0 && amplitude < 0.25,
    got: [mean, minS, amplitude],
    expected: [mean, mean * 0.75, 0.25],
  }];
}

const CHECK_GROUPS: [name: string, run: () => Promise<CheckResult[]>][] = [
  ['Scheduling: checks ran', compositorSchedulingChecks],
  ['Effects: sim checks ran', runEffectSimChecks],
  ['Effects: teleport invariant ran', runTeleportCheck],
  ['Effects: energy orb continuity check ran', runEnergyOrbContinuityCheck],
];

export function SelfTestPage() {
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const allPass = results && results.every((r) => r.pass);

  useEffect(() => {
    const { cases, texMap } = buildCases();
    const comp = new Compositor((ref) => texMap[ref] ?? ref, { size: 64 });
    const out: CheckResult[] = [];

    (async () => {
      for (const c of cases) {
        const res = await comp.compose(c.recipe, '1');
        const buf = comp.readPixels(res.target);
        const size = res.target.width;
        const i = (size / 2) * (size + 1) * 4; // the middle pixel
        const got = Array.from(buf.slice(i, i + c.expected.length));
        const pass = c.expected.every((expected, channel) => Math.abs(got[channel] - expected) <= c.tol);
        out.push({ name: c.name, pass, got, expected: c.expected });
        res.target.dispose();
      }
      for (const [name, run] of CHECK_GROUPS) {
        try {
          out.push(...await run());
        } catch (err) {
          console.error(`[selftest] FAIL  ${name}`, err);
          out.push({ name, pass: false, got: [0], expected: [1] });
        }
      }
      const ok = out.every((r) => r.pass);
      setResults(out);
      document.title = ok ? 'SELFTEST PASS' : 'SELFTEST FAIL';
      console.log(`[selftest] ${ok ? 'PASS' : 'FAIL'}`);
      for (const r of out) {
        console.log(
          `[selftest] ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  got=[${r.got.map((n) => n.toFixed(3)).join(', ')}] expected=[${r.expected.map((n) => n.toFixed(3)).join(', ')}]`,
        );
      }
      comp.dispose();
    })();
  }, []);

  return (
    <div className="selftest">
      <h1>Compositor Self Test</h1>
      <div className={`selftest-status ${allPass == null ? 'pending' : allPass ? 'pass' : 'fail'}`}>
        {allPass == null ? 'RUNNING...' : allPass ? 'ALL PASS' : 'FAILURES'}
      </div>
      <table className="selftest-table">
        <thead>
          <tr>
            <th>Case</th>
            <th>Result</th>
            <th>Got (linear rgb)</th>
            <th>Expected</th>
          </tr>
        </thead>
        <tbody>
          {(results ?? []).map((r) => (
            <tr key={r.name} className={r.pass ? 'pass' : 'fail'}>
              <td>{r.name}</td>
              <td>{r.pass ? 'PASS' : 'FAIL'}</td>
              <td>{r.got.map((n) => n.toFixed(3)).join(', ')}</td>
              <td>{r.expected.map((n) => n.toFixed(3)).join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
