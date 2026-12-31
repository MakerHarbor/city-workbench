# Instanced road vehicles

Pass a local Three.js namespace (tested with r180), a Y-up group in metres and one array of traffic records. The renderer creates saloon, crossover and optional blue-and-white taxi bodies plus two transparent batches shared by the fleet. The viewer supplies Three.js. No external texture or network request is needed.

```js
import {createVehicles} from '../renderer/vehicles.mjs'
const traffic = createVehicles({
  T, city, slope: 0.02,
  vehicles: [
    {x: 1, y: 0, z: -13, l: 4.48, v: 8, yaw: Math.atan(.02), color: 0xc5ced5},
    {x: 5, y: 0, z: 15, l: 4.65, v: -9, yaw: Math.PI + Math.atan(.02), taxi: true}
  ]
})
traffic(2.5)
// When unloading the district, call traffic.dispose().
```

The road surface passes through each initial `(x,y,z)`. Use signed Z speed `v` in metres per second, yaw in radians about Y, length `l` near 4.5 m and global slope `dx/dz`. Local +Z points forward. The default is a saloon. Set `suv: true` for a longer, higher roof or `taxi: true` for a high roof with an illuminated roof sign. Choose the fleet from local evidence and supply the same array for every shutter sample. Pass absolute seconds, including fractional times for motion blur. Keep the records unchanged during playback.

Check wheel contact, lamp orientation, the isolation of the dark interior from the sky reflection and the length of road spill at a grazing angle. For a conservative obstacle bound, use half-width 1.09 m, half-length 0.51 × `l` and height 1.75 m above contact. Ignore transparent light quads. The road must be flat within each vehicle footprint. The analytic reflections, cabin silhouettes, tyre spin and light pools approximate a dusk scene. They do not reconstruct the buildings reflected in individual windows or simulate braking and traffic interactions.

## Street reflections

Pass an optional object as `probes` with two mipmapped cube textures `a` and `b` plus finite values `start` and `end` in metres along world Z. Require end greater than start. Capture both views without the moving vehicles. The shader blends by world position so the reflections change continuously when a car passes through the block. This approximates nearby parallax. The application owns and releases the cube render targets. Without probes the analytic environment is used.
