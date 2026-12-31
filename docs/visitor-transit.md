# Buildings, arrivals and vehicle views

Use [visit.mjs](../lib/visit.mjs) in a host viewer. The helpers take local data and never request location, accounts or network access. Run `node --test test/visit.test.mjs` from the skill directory for the contract examples.

## Model the point of arrival

- Keep stable IDs for organisation, product, venue, building, public doorway and service stop. Store provenance, review date, language, last walking segment and admission rules per venue. A brand may own several destinations. Use `visitIndex(rows).at(building)` for picking and `.pick(id)` for deep links. Never serialize restricted addresses or raw private records into a public bundle.
- Pass id, building, access, entrance and entranceVerified. Supported access values are public, ticket, appointment, exterior, unknown and private. Only verified entrances on public or ticketed records receive a routable reference. Check opening time and ticket status separately.
- Require declared spatial reference, axis order, vertical datum and local origin on each import. `longitudeLatitude(pair, order)` accepts lnglat or latlng. It reorders axes only. Check building and landscape controls independently from a doorway. A provisional door may be visible in an aligned district. It must remain unroutable until verified.
- Prioritise measured silhouettes, street corners and signs. Take an oblique view to catch a hovering panel. Preserve the last exterior camera when opening interior or traffic views. Keep a browsable text itinerary if rendering fails.

## Join districts in one world

1. Look for prior local surveys, camera poses, terrain, footprints and photo studies, including related projects outside a migrated copy. Record sources, hashes and any unresolved positions. Resolve the venue, mall, entrance and nearby station as separate features.
2. Register the shared region first. Use `regionalFrame({origin,order,crs:'WGS84',mx,mn,bounds})` for a bounded local linear projection. Supply metres per degree and [west,north,east,south] limits in local metres. `project(pair,height)` returns [east,up,south]. `unproject(x,z)` returns the declared angle order. Evaluate projection error against independent controls at the edges. Convert other coordinate systems upstream using authorized methods.
3. Use one terrain, scene and camera for district exploration. Rotate each asset and its camera path once, then translate both to the same anchor. Suppress legacy ground plates. Preserve real road and shoreline continuity, resolve duplicate building IDs, sample local ground heights, and label flattening and inferred building heights. Keep unresolved assets out of the geographic layer while retaining the surrounding region.
4. Test flying and panning between sites in both directions. Verify the same scene and terrain objects at intermediate frames, readable labels at narrow and wide sizes, clearance above graded surfaces and a paired view of neighbouring districts. Cross-check runway bearings and building outlines separately. A camera flight supplies no evidence of a routable street.

## Travel

- `routeFrames(segments)` takes ordered legs with line, direction, color and chain of stops with id. Each transfer is one station and begins a new leg. Render transfers as a pause or explicit change. Keep graph weights separate from measured minutes. Road lanes, pedestrian links and pickup curb nodes are distinct even where the geometry intersects.
- Pass `busObservation(record, selection, now, ttl)` an object containing route, stop, direction, source, observedAt and optionally arrivesAt, position, order and crs. The selection repeats route, stop and direction. Times are UTC milliseconds, including the maximum age. Use a trusted operator timestamp and document the chosen TTL. An ETA never produces a coordinate. Keep simulated vehicle positions separate. Do not refresh age using local download time. Avoid retaining vehicle IDs when a stop forecast suffices.
- For an in-car camera, pick a gap in the actual vehicle lane, match its signed speed, and sample the closest two vehicle envelopes throughout the shot. Avoid occlusion by the host shell. Use a metric cabin with a short near plane and a second depth pass, keeping the same field of view and look direction. Check windscreen, side seat, transfer, ride end, resume and exit.
- `modelBudget(bytes, dispose)` is an opt-in least-recently-used cache. Call touch(id), put(id, asset, decodedBytes, pinnedIds) and clear(). Pin the current stop and view. Failed reservations retain the existing set and leave disposal of the rejected asset to the caller. Abort stale requests and ignore completions for old view tokens. Release unique materials, buffers and maps, and reference count shared textures.
