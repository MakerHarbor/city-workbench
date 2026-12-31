# Broadleaf street planting

Use `createFoliage` in a Three.js WebGL district with a browser canvas, local metric coordinates and Y up. Keep the original planting anchors and hide only the low-detail crowns being replaced. Attach the three new batches once, before sampling the camera. A stable tree ID keeps its branch layout independent of input order.

```js
import {createFoliage} from './renderer/foliage.mjs'
const bounds=createFoliage({
  T: THREE, city: scene, ground: 0.02,
  trees: [{id:'promenade-1',x:-19.5,z:3,r:2.4},{id:'promenade-2',x:8,z:16,r:4.6}],
  lamps: [{x:-17,y:8.5,z:2}]
})
```

Place the ground plane just above the receiving sidewalk. A trunk extends 0.68 m below this plane to accommodate small level changes. Input radius sets the scale. The shaded root, spreading or upright crown and warm light falloff are visual estimates. The soft projected contact patch assumes level ground. Its direction and the warm backlighting assume an evening key on the positive X and negative Z side. Check the result against local lighting. Use an antialiased drawing buffer for alpha-to-coverage and inspect a low view, a backlit turn and the overhead pass with the final shutter.

Each returned record is an axis-aligned crown box with centre `x,y,z` and half-extents `rx,ry,rz`. The boxes include the transparent corners of every foliage plane. Review hits visually and check trunks separately. The pure `planFoliage(trees,ground,lamps)` function returns the same boxes plus stem endpoints, spray positions and contact patches for offline checks. Cards use procedural drawings, trilinear mipmaps and a fixed orientation. They approximate small branches and leaves. Large close-ups may require individual leaf geometry.

Set `shrub: true` on a small record for low planting. Keep the bounds of these records separate from the tree inventory when checking clearances. Break rows at corners, crossings and entrances. Review the planted length on the map and avoid claiming inferred shrubs as observations.
