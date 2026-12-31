# Street detail while moving

Build the [waterfront](../README.md#try-harbor-point) and open the district's `dusk.html`. Zoom from the promenade to a view of the whole district. **Street detail · Auto** adjusts the small geometry of ordinary buildings. In the views menu, click it to keep **Full** detail for inspection. The button appears only in scenes with adjustable geometry.

The choice is per building. Its projected scale uses the physical drawing buffer height, vertical field of view and nearest depth of its bounds. Up close, all available details stay visible. Below roughly 2 pixels per metre the viewer omits thin fins and floor bands. Below roughly 0.68 pixels per metre it also removes projecting ledges and canopies. Separate entry and exit thresholds prevent changes from small camera jitters. A jump to a preset resets this history. The main structure, roof equipment, procedural surface and position stay fixed. The reflection uses the same selection.

For repeatable comparisons, append `?detail=auto` or `?detail=full` to the HTML URL. A `?print` capture defaults to full detail. Use `?print&detail=auto` to capture automatic selection. In the browser console, compare both modes without changing the camera.

```js
for (const mode of ['full', 'auto']) {
  const {detail, triangles, draws} = duskView.setDetail(mode)
  console.log(mode, triangles, draws, detail)
}
```

`duskView.inspect().detail` reports eligible buildings, counts at each tier in near-to-far order, triangles omitted from batches and batches updated in the last draw. Tier counts are selections, including buildings outside the view. Some buildings have no fine elements to omit. Use the top-level `triangles` and `draws` for actual scene submissions at a fixed camera. Off-screen batch culling may make the triangle difference smaller than the number omitted from the buffers.

The viewer compacts each changed batch's index buffer. Geometry stays resident, and no additional draw call per building is needed. This only adjusts generated ordinary buildings with optional details. Generated landmarks keep their original geometry in this scene. The separate [GLB comparison](lod-view.md) lets you inspect their exported resolutions. No frame-rate improvement is assumed.
