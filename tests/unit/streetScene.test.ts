import { Mesh } from 'three';
import { expect, it } from 'vitest';
import { buildStreetScene } from '../../src/detail/streetScene';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();

it('renders the roofs of the shipped buildings from above', () => {
  const view = buildStreetScene(data);
  try {
    const mesh = view.scene.getObjectByName('buildings') as Mesh;
    const normals = mesh.geometry.getAttribute('normal');
    let up = 0;
    let down = 0;
    for (let i = 0; i < normals.count; i += 3) {
      const y = normals.getY(i);
      if (y > 0.99) up++;
      if (y < -0.99) down++;
    }
    expect(down).toBe(0);
    expect(up).toBeGreaterThanOrEqual(data.manifest.buildings.length);
  } finally {
    view.dispose();
  }
});

it('keeps edge shading independent of distant heights on other rows or columns', () => {
  const { ground } = data;
  const cols = (ground.cols - 1) / 2 + 1;
  const rows = (ground.rows - 1) / 2 + 1;
  function edgeColours(heights: Float32Array) {
    const view = buildStreetScene({ ...data, ground: { ...ground, heights } });
    try {
      const mesh = view.scene.getObjectByName('ground') as Mesh;
      const colours = mesh.geometry.getAttribute('color');
      const east = cols - 1;
      const north = (rows - 1) * cols;
      return [east, north].map((i) => [colours.getX(i), colours.getY(i), colours.getZ(i)]);
    } finally {
      view.dispose();
    }
  }
  const flat = new Float32Array(ground.heights.length).fill(120);
  const baseline = edgeColours(flat);
  // Neither distant post is a neighbour of the southeast or northwest post.
  flat[ground.cols + 1] = 300;
  flat[flat.length - 1] = 300;
  expect(edgeColours(flat)).toEqual(baseline);
});
