import { fixtureRefs, localCentre, outlineRef } from '../localFixture';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeSha256Hex, outlineReferences } from '../../src/detail/detailData';
import { roofContains } from '../../src/detail/localRoof';
import {
  describeLocalModelLocation,
  LOCAL_MODEL_FORMAT,
  LOCAL_MODEL_SCHEMA_VERSION,
  MAX_LOCAL_MODEL_BYTES,
  MAX_LOCAL_MODEL_PARTS,
  parseAndBuildLocalModel,
  validateLocalModelFileSize,
} from '../../src/detail/localModel';
import type { DetailBuilding, DetailDataset, EN } from '../../src/detail/types';
import { loadShippedDetail, manifestPath } from './detailFixture';

const shipped = loadShippedDetail();
const rawManifestBytes = fs.readFileSync(manifestPath);
const shippedDigest = crypto.createHash('sha256').update(rawManifestBytes).digest('hex');
const datasetWithDigest: DetailDataset = { ...shipped, manifestSha256: shippedDigest, outlineRefs: fixtureRefs(shippedDigest, shipped.manifest.buildings) };

function encodeJson(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj));
}

/** Finds a measured corridor building and builds a small valid interior box inside its footprint. */
function pickMeasuredBuilding(ds: DetailDataset = datasetWithDigest): { index: number; building: DetailBuilding } {
  const index = ds.manifest.buildings.findIndex((b) => b.roof?.status === 'measured');
  if (index < 0) throw new Error('Expected at least one measured corridor building');
  return { index, building: ds.manifest.buildings[index]! };
}

function ringCentroid(ring: readonly EN[]): EN {
  const e = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
  const n = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
  return [e, n];
}

function makeValidPayload(building: DetailBuilding, manifestSha256 = shippedDigest) {
  const [ce, cn] = localCentre(building.ring);
  const base = 0.2;
  const top = Math.min(building.top - building.base - 0.5, base + 2.0);
  return {
    format: LOCAL_MODEL_FORMAT,
    schemaVersion: LOCAL_MODEL_SCHEMA_VERSION,
    manifestSha256,
    outlineRef: outlineRef(manifestSha256, building.ring),
    parts: [
      {
        kind: 'box',
        center: [ce, cn],
        size: [1.0, 1.0],
        base,
        top,
        yawDeg: 0,
        material: 'stucco-warm',
      },
    ],
  };
}

describe('Local exterior model parser and validator', () => {
  const { index: measuredIdx, building: measuredBldg } = pickMeasuredBuilding();

  it('accepts a valid synthetic box, prism, and faces model bound to a measured corridor roof', () => {
    const [ce, cn] = localCentre(measuredBldg.ring);
    const base = 0.2;
    const mid = Math.min(measuredBldg.top - measuredBldg.base - 1.0, base + 1.5);
    const peak = Math.min(measuredBldg.top - measuredBldg.base - 0.4, mid + 0.5);
    const payload = {
      format: LOCAL_MODEL_FORMAT,
      schemaVersion: LOCAL_MODEL_SCHEMA_VERSION,
      manifestSha256: shippedDigest,
      outlineRef: outlineRef(shippedDigest, measuredBldg.ring),
      parts: [
        {
          kind: 'box',
          center: [ce, cn],
          size: [1.2, 1.2],
          base,
          top: mid,
          yawDeg: 15,
          material: 'stucco-warm',
        },
        {
          kind: 'prism',
          ring: [
            [ce - 0.5, cn - 0.5],
            [ce + 0.5, cn - 0.5],
            [ce + 0.5, cn + 0.5],
            [ce - 0.5, cn + 0.5],
          ],
          base,
          top: mid,
          material: 'concrete',
        },
        {
          kind: 'faces',
          vertices: [
            [ce - 0.4, cn - 0.4, mid],
            [ce + 0.4, cn - 0.4, mid],
            [ce, cn + 0.4, peak],
          ],
          triangles: [[0, 1, 2]],
          material: 'roof-metal',
        },
      ],
    };

    const res = parseAndBuildLocalModel(encodeJson(payload), { dataset: datasetWithDigest });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.model.buildingIndex).toBe(measuredIdx);
    expect(res.model.partCount).toBe(3);
    expect(res.model.triangleCount).toBeGreaterThan(12);
    expect(res.model.geometry.getAttribute('position').count).toBe(res.model.triangleCount * 3);
    expect(res.model.geometry.getAttribute('color').count).toBe(res.model.triangleCount * 3);
    expect(res.model.geometry.getAttribute('normal').count).toBe(res.model.triangleCount * 3);
    res.model.geometry.dispose();
  });

  it('binds the opaque reference to raw manifest bytes and rejects coordinate-based files', async () => {
    const payload = makeValidPayload(measuredBldg);
    const refs = await outlineReferences(shipped.manifest, shippedDigest);
    expect(refs.get(JSON.stringify(measuredBldg.ring))).toBe(payload.outlineRef);
    const legacy = { ...payload, footprint: measuredBldg.ring };
    expect(parseAndBuildLocalModel(encodeJson(legacy), { dataset: datasetWithDigest })).toMatchObject({
      ok: false, code: 'invalid-schema',
    });
    const moved = { ...payload, parts: [{ ...payload.parts[0], center: ringCentroid(measuredBldg.ring) }] };
    expect(parseAndBuildLocalModel(encodeJson(moved), { dataset: datasetWithDigest })).toMatchObject({
      ok: false, code: 'out-of-solid',
    });
    const manifest = { ...shipped.manifest, buildings: [...shipped.manifest.buildings].reverse() };
    const digest = await computeSha256Hex(encodeJson(manifest));
    const dataset = { ...shipped, manifest, manifestSha256: digest, outlineRefs: await outlineReferences(manifest, digest) };
    expect(parseAndBuildLocalModel(encodeJson(payload), { dataset })).toMatchObject({ ok: false, code: 'stale-manifest' });
    expect(parseAndBuildLocalModel(encodeJson({ ...payload, manifestSha256: digest }), { dataset }))
      .toMatchObject({ ok: false, code: 'no-footprint-match' });
  });

  it('checks enclosed low roof steps and vertical faces between input vertices', () => {
    // A 3 × 3 low patch inside a 10 × 10 roof, away from the centre and edge midpoints.
    const fits = roofContains({
      status: 'measured', origin: [0, 0], pitched: false, facets: [[0, 0, 5], [0, 0, 3]],
      grid: { e0: 0, n0: 0, cell: 1, cols: 10, rows: 10, labels: [0, 11, 1, 3, 0, 7, 1, 3, 0, 7, 1, 3, 0, 66] },
    });
    expect(fits([[0, 0, 4], [9, 0, 4], [0, 9, 4]])).toBe(false);
    expect(fits([[0, 2, 4], [9, 2, 4], [0, 2, 0]])).toBe(false);
    expect(fits([[0, 0, 3], [9, 0, 3], [0, 9, 3]])).toBe(true);
  });

  it('checks file size before reading and rejects empty and oversized files', () => {
    expect(validateLocalModelFileSize(0)).toBe('empty-file');
    expect(validateLocalModelFileSize(-5)).toBe('empty-file');
    expect(validateLocalModelFileSize(Number.NaN)).toBe('empty-file');
    expect(validateLocalModelFileSize(MAX_LOCAL_MODEL_BYTES + 1)).toBe('oversized-file');
    expect(validateLocalModelFileSize(1024)).toBeNull();

    const emptyRes = parseAndBuildLocalModel(new Uint8Array(0), { dataset: datasetWithDigest });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.code).toBe('empty-file');

    const huge = new Uint8Array(MAX_LOCAL_MODEL_BYTES + 16).fill(0x20);
    const hugeRes = parseAndBuildLocalModel(huge, { dataset: datasetWithDigest });
    expect(hugeRes.ok).toBe(false);
    if (!hugeRes.ok) {
      expect(hugeRes.code).toBe('oversized-file');
      expect(hugeRes.message).toMatch(/over 256 KB/i);
      expect(hugeRes.message).toMatch(/Explore Guam local exterior/i);
    }
  });

  it('rejects accidental wrong files, binary headers, invalid UTF-8, and malformed JSON', () => {
    const samples: Uint8Array[] = [
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG
      new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]), // PDF
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), // ZIP
      new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]), // GLB
      new Uint8Array([0xff, 0xfe, 0x00, 0x01]), // Invalid UTF-8 + NUL
      new TextEncoder().encode('<html><body><script>alert(1)</script></body></html>'),
      new TextEncoder().encode('v 0 0 0\nf 1 2 3\n'), // OBJ
      new TextEncoder().encode('[]'),
      new TextEncoder().encode('{"format": '),
    ];
    for (const raw of samples) {
      const res = parseAndBuildLocalModel(raw, { dataset: datasetWithDigest });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('invalid-format');
        expect(res.message).toMatch(/JSON/i);
        expect(res.message).toMatch(/Explore Guam local exterior/i);
      }
    }
  });

  it('rejects executable strings, resource links, prototype keys, and extra allowlist fields', () => {
    const base = makeValidPayload(measuredBldg);

    const withExtraTop = { ...base, note: 'extra field not allowed' };
    const extraTopRes = parseAndBuildLocalModel(encodeJson(withExtraTop), { dataset: datasetWithDigest });
    expect(extraTopRes.ok).toBe(false);
    if (!extraTopRes.ok) expect(extraTopRes.code).toBe('invalid-schema');

    const withExtraPart = {
      ...base,
      parts: [{ ...base.parts[0]!, textureUrl: 'local.png' }],
    };
    const extraPartRes = parseAndBuildLocalModel(encodeJson(withExtraPart), { dataset: datasetWithDigest });
    expect(extraPartRes.ok).toBe(false);
    if (!extraPartRes.ok) expect(extraPartRes.code).toBe('invalid-schema');

    const withLink = {
      ...base,
      parts: [{ ...base.parts[0]!, material: 'https://example.com/tex.png' }],
    };
    const linkRes = parseAndBuildLocalModel(encodeJson(withLink), { dataset: datasetWithDigest });
    expect(linkRes.ok).toBe(false);
    if (!linkRes.ok) expect(linkRes.code).toBe('unsafe-content');

    const withScript = {
      ...base,
      format: '<script>alert(1)</script>',
    };
    const scriptRes = parseAndBuildLocalModel(encodeJson(withScript), { dataset: datasetWithDigest });
    expect(scriptRes.ok).toBe(false);
    if (!scriptRes.ok) expect(scriptRes.code).toBe('unsafe-content');

    const protoJson = `{"__proto__":{"polluted":true},"format":"${LOCAL_MODEL_FORMAT}","schemaVersion":1,"manifestSha256":"${shippedDigest}","footprint":${JSON.stringify(measuredBldg.ring)},"parts":[]}`;
    const protoRes = parseAndBuildLocalModel(new TextEncoder().encode(protoJson), { dataset: datasetWithDigest });
    expect(protoRes.ok).toBe(false);
    if (!protoRes.ok) expect(protoRes.code).toBe('unsafe-content');
  });

  it('rejects stale digest, missing runtime digest, reordered/changed footprints, ambiguous footprints, and estimates', () => {
    const valid = makeValidPayload(measuredBldg);

    // Stale digest
    const stale = parseAndBuildLocalModel(encodeJson({ ...valid, manifestSha256: '0'.repeat(64) }), {
      dataset: datasetWithDigest,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('stale-manifest');

    // Missing runtime digest on dataset
    const noDigest = parseAndBuildLocalModel(encodeJson(valid), { dataset: shipped });
    expect(noDigest.ok).toBe(false);
    if (!noDigest.ok) expect(noDigest.code).toBe('stale-manifest');

    // Reordered (rotated) footprint vertices
    const rotatedRing = [...measuredBldg.ring.slice(1), measuredBldg.ring[0]!];
    const rotated = parseAndBuildLocalModel(encodeJson({ ...valid, outlineRef: outlineRef(shippedDigest, rotatedRing) }), {
      dataset: datasetWithDigest,
    });
    expect(rotated.ok).toBe(false);
    if (!rotated.ok) expect(rotated.code).toBe('no-footprint-match');

    // Reversed footprint vertices
    const reversed = parseAndBuildLocalModel(encodeJson({ ...valid, outlineRef: outlineRef(shippedDigest, [...measuredBldg.ring].reverse()) }), {
      dataset: datasetWithDigest,
    });
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) expect(reversed.code).toBe('no-footprint-match');

    // Shifted / changed footprint
    const shiftedRing = measuredBldg.ring.map(([e, n]) => [e + 0.2, n]);
    const shifted = parseAndBuildLocalModel(encodeJson({ ...valid, outlineRef: outlineRef(shippedDigest, shiftedRing) }), {
      dataset: datasetWithDigest,
    });
    expect(shifted.ok).toBe(false);
    if (!shifted.ok) expect(shifted.code).toBe('no-footprint-match');

    // Ambiguous footprint (duplicate canonical ring in manifest)
    const dupDataset: DetailDataset = {
      ...datasetWithDigest,
      manifest: {
        ...datasetWithDigest.manifest,
        buildings: [...datasetWithDigest.manifest.buildings, { ...measuredBldg, id: 'synthetic-dup' }],
      },
    };
    const ambiguous = parseAndBuildLocalModel(encodeJson(valid), { dataset: dupDataset });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.code).toBe('ambiguous-footprint');

    // Estimated corridor roof must be rejected
    const estimateBldg = datasetWithDigest.manifest.buildings.find((b) => b.roof?.status === 'estimate')!;
    const estRes = parseAndBuildLocalModel(encodeJson(makeValidPayload(estimateBldg)), {
      dataset: datasetWithDigest,
    });
    expect(estRes.ok).toBe(false);
    if (!estRes.ok) expect(estRes.code).toBe('unmeasured-building');

    // Non-corridor building (no measured roof) must be rejected
    const nonCorridor = datasetWithDigest.manifest.buildings.find((b) => !b.roof)!;
    const nonCorrRes = parseAndBuildLocalModel(encodeJson(makeValidPayload(nonCorridor)), {
      dataset: datasetWithDigest,
    });
    expect(nonCorrRes.ok).toBe(false);
    if (!nonCorrRes.ok) expect(nonCorrRes.code).toBe('unmeasured-building');
  });

  it('rejects bad materials, bad dimensions, nonfinite values, invalid faces, and excessive complexity', () => {
    const valid = makeValidPayload(measuredBldg);
    const [ce, cn] = localCentre(measuredBldg.ring);

    const badMat = parseAndBuildLocalModel(
      encodeJson({ ...valid, parts: [{ ...valid.parts[0]!, material: 'neon-pink' }] }),
      { dataset: datasetWithDigest },
    );
    expect(badMat.ok).toBe(false);
    if (!badMat.ok) expect(badMat.code).toBe('invalid-material');

    const badDim = parseAndBuildLocalModel(
      encodeJson({ ...valid, parts: [{ ...valid.parts[0]!, size: [-1, 1] }] }),
      { dataset: datasetWithDigest },
    );
    expect(badDim.ok).toBe(false);
    if (!badDim.ok) expect(badDim.code).toBe('invalid-geometry');

    const badFaceIdx = parseAndBuildLocalModel(
      encodeJson({
        ...valid,
        parts: [
          {
            kind: 'faces',
            vertices: [
              [ce - 0.3, cn - 0.3, 1],
              [ce + 0.3, cn - 0.3, 1],
              [ce, cn + 0.3, 2],
            ],
            triangles: [[0, 1, 9]],
            material: 'concrete',
          },
        ],
      }),
      { dataset: datasetWithDigest },
    );
    expect(badFaceIdx.ok).toBe(false);
    if (!badFaceIdx.ok) expect(badFaceIdx.code).toBe('invalid-geometry');

    // Degenerate zero-area triangle
    const degenFace = parseAndBuildLocalModel(
      encodeJson({
        ...valid,
        parts: [
          {
            kind: 'faces',
            vertices: [
              [ce, cn, 1],
              [ce + 0.2, cn, 1],
              [ce + 0.4, cn, 1],
            ],
            triangles: [[0, 1, 2]],
            material: 'concrete',
          },
        ],
      }),
      { dataset: datasetWithDigest },
    );
    expect(degenFace.ok).toBe(false);
    if (!degenFace.ok) expect(degenFace.code).toBe('invalid-geometry');

    // Excessive part count
    const tooManyParts = parseAndBuildLocalModel(
      encodeJson({
        ...valid,
        parts: Array.from({ length: MAX_LOCAL_MODEL_PARTS + 1 }, () => valid.parts[0]!),
      }),
      { dataset: datasetWithDigest },
    );
    expect(tooManyParts.ok).toBe(false);
    if (!tooManyParts.ok) expect(tooManyParts.code).toBe('excessive-complexity');
  });

  it('rejects out-of-solid parts (including cutting across a concave L-shaped notch) and roof overruns', () => {
    // Synthetic concave L-shaped measured building with sloped roof facet
    const concaveRing: EN[] = [
      [264100, 1492100],
      [264112, 1492100],
      [264112, 1492106],
      [264106, 1492106],
      [264106, 1492112],
      [264100, 1492112],
    ];
    // Sloped facet: height rises from 145 at e=264100 to 148 at e=264112 (slope +0.25/m)
    const concaveBuilding: DetailBuilding = {
      id: 'synthetic-concave',
      ring: concaveRing,
      base: 140,
      top: 148,
      storeys: 1,
      area: 108,
      centreInside: true,
      roof: {
        status: 'measured',
        origin: [264100, 1492100],
        pitched: true,
        facets: [[0.25, 0, 145]],
        grid: { e0: 264100, n0: 1492100, cell: 1, cols: 12, rows: 12, labels: [0, 144] },
      },
    };
    const synthDataset: DetailDataset = {
      ...datasetWithDigest,
      outlineRefs: fixtureRefs(shippedDigest, [concaveBuilding]),
      manifest: {
        ...datasetWithDigest.manifest,
        buildings: [concaveBuilding],
      },
    };

    // Valid part strictly inside lower-left arm of L
    const goodL = parseAndBuildLocalModel(
      encodeJson({
        format: LOCAL_MODEL_FORMAT,
        schemaVersion: 1,
        manifestSha256: shippedDigest,
        outlineRef: outlineRef(shippedDigest, concaveRing),
        parts: [
          {
            kind: 'box',
            center: [3, 3],
            size: [4, 4],
            base: 0.5,
            top: 4.8,
            material: 'stucco-warm',
          },
        ],
      }),
      { dataset: synthDataset },
    );
    expect(goodL.ok).toBe(true);
    if (goodL.ok) goodL.model.geometry.dispose();

    // Concave notch cut: triangle vertices all inside the L, but hypotenuse crosses the outside notch (264108, 1492108)!
    const notchCut = parseAndBuildLocalModel(
      encodeJson({
        format: LOCAL_MODEL_FORMAT,
        schemaVersion: 1,
        manifestSha256: shippedDigest,
        outlineRef: outlineRef(shippedDigest, concaveRing),
        parts: [
          {
            kind: 'prism',
            ring: [
              [2, 2],
              [11, 5],
              [5, 11],
            ],
            base: 0.5,
            top: 4.5,
            material: 'stucco-warm',
          },
        ],
      }),
      { dataset: synthDataset },
    );
    expect(notchCut.ok).toBe(false);
    if (!notchCut.ok) expect(notchCut.code).toBe('out-of-solid');

    // Below base
    const belowBase = parseAndBuildLocalModel(
      encodeJson({
        format: LOCAL_MODEL_FORMAT,
        schemaVersion: 1,
        manifestSha256: shippedDigest,
        outlineRef: outlineRef(shippedDigest, concaveRing),
        parts: [
          {
            kind: 'box',
            center: [3, 3],
            size: [2, 2],
            base: -1,
            top: 4.0,
            material: 'plinth',
          },
        ],
      }),
      { dataset: synthDataset },
    );
    expect(belowBase.ok).toBe(false);
    if (!belowBase.ok) expect(belowBase.code).toBe('out-of-solid');

    // Roof overrun: below building.top (148) but above sloped roof plane at e=264101 (where roof is 145.25)
    const roofOverrun = parseAndBuildLocalModel(
      encodeJson({
        format: LOCAL_MODEL_FORMAT,
        schemaVersion: 1,
        manifestSha256: shippedDigest,
        outlineRef: outlineRef(shippedDigest, concaveRing),
        parts: [
          {
            kind: 'box',
            center: [2, 3],
            size: [2, 2],
            base: 1,
            top: 6.5,
            material: 'roof-flat',
          },
        ],
      }),
      { dataset: synthDataset },
    );
    expect(roofOverrun.ok).toBe(false);
    if (!roofOverrun.ok) expect(roofOverrun.code).toBe('roof-overrun');
  });

  it('rejects road, planting, and camera intrusion', () => {
    const valid = makeValidPayload(measuredBldg);
    const [ce, cn] = ringCentroid(measuredBldg.ring);
    const base = measuredBldg.base + valid.parts[0]!.base;
    const top = measuredBldg.base + valid.parts[0]!.top;

    // Camera intrusion
    const camRes = parseAndBuildLocalModel(encodeJson(valid), {
      dataset: datasetWithDigest,
      cameraPose: { e: ce, n: cn, alt: (base + top) / 2 },
    });
    expect(camRes.ok).toBe(false);
    if (!camRes.ok) expect(camRes.code).toBe('camera-intrusion');

    // Planting intrusion
    const plantRes = parseAndBuildLocalModel(encodeJson(valid), {
      dataset: datasetWithDigest,
      plants: [{ e: ce, n: cn, ground: base - 1, top: top + 3, radius: 1.5, inSample: true }],
    });
    expect(plantRes.ok).toBe(false);
    if (!plantRes.ok) expect(plantRes.code).toBe('planting-intrusion');

    // Canopy trunk intrusion
    const trunkRes = parseAndBuildLocalModel(encodeJson(valid), {
      dataset: datasetWithDigest,
      canopyTrunks: [{ e: ce, n: cn, ground: base - 1, top: top + 3, radius: 0.4 }],
    });
    expect(trunkRes.ok).toBe(false);
    if (!trunkRes.ok) expect(trunkRes.code).toBe('planting-intrusion');

    // Road intrusion (synthetic road crossing the building center)
    const roadDataset: DetailDataset = {
      ...datasetWithDigest,
      manifest: {
        ...datasetWithDigest.manifest,
        roads: [
          ...datasetWithDigest.manifest.roads,
          {
            id: 'synthetic-road',
            label: 'Synthetic Road',
            sourceNames: ['Synthetic Rd'],
            layer: [8],
            class: 'local',
            width: 6,
            length: 10,
            minBuildingClearance: 4,
            path: [
              [ce - 5, cn],
              [ce + 5, cn],
            ],
          },
        ],
      },
    };
    const roadRes = parseAndBuildLocalModel(encodeJson(valid), { dataset: roadDataset });
    expect(roadRes.ok).toBe(false);
    if (!roadRes.ok) expect(roadRes.code).toBe('road-intrusion');
  });

  it('describes rough distance and compass direction relative to the visitor without coordinates or IDs', () => {
    const ring: EN[] = [[100, 100], [110, 100], [110, 110], [100, 110]]; // centroid (105, 105)
    expect(describeLocalModelLocation(ring, { e: 20, n: 20 })).toBe('about 120 m north-east of you');
    expect(describeLocalModelLocation(ring, { e: 105, n: 255 })).toBe('about 150 m south of you');
    expect(describeLocalModelLocation(ring, { e: 102, n: 103 })).toBe('within 10 m of you');
  });
});
