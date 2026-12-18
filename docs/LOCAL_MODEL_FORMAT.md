# Local Exterior Model Format (`explore-guam.local-exterior.v1`)

Explore Guam allows comparing a generic, device-local exterior model in place on an active 3D street view via **Sources → Compare a local exterior model**.

Files are read only on deliberate user selection in an active, loaded 3D street view, validated strictly in memory, and kept only for the lifetime of that street session in the current browser tab. Nothing is uploaded, persisted, logged, or transferred across tabs.

## Security & Privacy Rules

- **Data-only JSON**: UTF-8 JSON object (`<= 256 KiB`), no binary headers, no NUL bytes, no scripts, no URLs/data URIs, no external texture or resource references, no prototype-pollution keys.
- **Closed allowlist**: Every object at every level rejects unknown or extra fields.
- **Exact manifest binding**: `manifestSha256` must match the exact lowercase hex SHA-256 of the raw `barrigada-detail.json` bytes loaded by the active street view.
- **Unique outline binding** uses an opaque reference computed from the manifest digest and the ordered outline. The viewer requires one matching measured roof. It rejects missing and duplicate matches.
- **The file identifies its building.** The reference is a binding, not a privacy control. The manifest digest is in the file, and the outline comes from public footprint data with a documented cleanup, so anyone holding the file can hash public outlines until one matches, without this viewer. The part offsets also carry the building's shape, orientation, size and heights. Treat the file as you would the building's address: keep it private and share it only with people who may know where the building is.
- **Strict solid containment**: Every vertex, edge, and interior face of every part must lie inside or on the matched building's canonical footprint (including across concave notches), at or above `building.base`, and at or below both `building.top` and the measured roof surface. Parts must not intrude into roads, plantings, canopy trunks, or the active camera/walker position.
- **Unchanged navigation solids**: Street walking collisions and overhead flight clearances remain governed solely by the loaded street manifest.

## Top-Level Schema

All fields are required; no extra fields are permitted.

```json
{
  "format": "explore-guam.local-exterior.v1",
  "schemaVersion": 1,
  "manifestSha256": "<64-char lowercase hex SHA-256 of barrigada-detail.json>",
  "outlineRef": "<64-char lowercase hex outline reference>",
  "parts": [
    {
      "kind": "box",
      "center": [5, 4],
      "size": [8.0, 6.0],
      "base": 0,
      "top": 4,
      "yawDeg": 0,
      "material": "stucco-warm"
    }
  ]
}
```

| Field | Type | Constraints |
|---|---|---|
| `format` | string | Must equal `"explore-guam.local-exterior.v1"`. |
| `schemaVersion` | integer | Must equal `1`. |
| `manifestSha256` | string | 64-character lowercase hex digest of the raw `barrigada-detail.json` bytes. |
| `outlineRef` | string | Lowercase hex SHA-256 of the UTF-8 bytes of JavaScript `JSON.stringify([manifestSha256, ring])`, using the exact ordered ring from the active manifest. |
| `parts` | `Part[]` | 1–256 declarative parts. Combined geometry must not exceed 4,096 triangles or 12,288 vertices. |

## Part Primitives

Use metre offsets only. Offsets hide map coordinates, not the building: see "The file identifies its building" above. The first vertex of the matched outline is the horizontal origin. The building base is the vertical origin. The axes point east, north and up. Leave map coordinates, outlines, positional IDs, names and labels out of the file.

### 1. `box`

Axis-aligned or horizontally rotated rectangular solid.

- `kind`: `"box"`
- `center`: `[eastOffset, northOffset]`
- `size`: `[widthE, depthN]` (each `0.02`–`60` m)
- `base`: finite elevation in metres
- `top`: finite elevation in metres (`top - base` in `0.02`–`40` m)
- `yawDeg` *(optional, default `0`)*: finite rotation in `[-360, 360]` degrees
- `material`: palette key

### 2. `prism`

Vertical extrusion of a simple 2D polygon.

- `kind`: `"prism"`
- `ring`: 3–32 `[eastOffset, northOffset]` pairs, simple non-self-intersecting polygon with area `>= 0.01 m²` and edge lengths `>= 0.01 m`
- `base`: finite elevation in metres
- `top`: finite elevation in metres (`top - base` in `0.02`–`40` m)
- `material`: palette key

### 3. `faces`

Bounded explicit triangle mesh for sloped roofs, gables, or trim.

- `kind`: `"faces"`
- `vertices`: 3–512 `[eastOffset, northOffset, height]` triples
- `triangles`: 1–512 `[i0, i1, i2]` integer vertex index triples (distinct indices, 3D triangle area `>= 1e-4 m²`), wound counter-clockwise when seen from outside. Faces are drawn one-sided, so a triangle wound the other way is invisible from outside.
- `material`: palette key

## Material Palette (Closed Allowlist)

Only the following built-in neutral architectural surface keys are accepted:

`stucco-warm`, `stucco-light`, `concrete`, `plinth`, `roof-flat`, `roof-metal`, `roof-tile`, `trim`, `glass`, `wood`, `shutter`, `accent-dark`.

## Lifecycle

- **Preserved across**: `Walk` / `Fly` mode toggles and `Reset`.
- **Removed automatically on**: clicking **Remove**, entering a different street view, leaving street view (`Island`, `Escape`, browser `Back`), page reload, `pagehide`, browser back/forward cache restoration (`pageshow` with `persisted === true`), and WebGL graphics context loss/retry.
- **Race safety**: Dismissing **Sources**, clicking **Remove**, selecting a replacement file, exiting the street, or losing graphics invalidates any in-flight file read.
