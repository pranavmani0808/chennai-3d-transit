# Chennai Metro 3D

The Blue, Green and Yellow lines of Chennai Metro running through a 3D city made from open map data.
See how many trains are running, tap one to see where it is going and how long it will take, and look up
a fare shown as a ticket, and step-by-step directions for changing lines.

Train positions and times are **estimates from a modelled timetable**, not live tracking.

## Run it

    npm install
    npm run dev        # http://localhost:5199
    npm run build      # static site in dist/

The main link opens the street map. `?at=alandur&t=21:00` opens it at a station and a time. The first 3D city opens with `?view=3d` (also `&rain`, `&q=low`, `&debug` for frame rate and draw calls)
and the flat map with `?view=simple`. A device that can't draw the street map gets the flat one.

## Check it

    npm test           # timetable, fares, map alignment, traffic
    npm run build && npm run test:ui && npm run shots && npm run perf

## How it fits together

- `config/geo.json`: the one map projection, shared by Python and TypeScript. x is east, y is up, z is south, in metres.
- `pipeline/`: Python that turns OpenStreetMap and Overture data into the small files in `public/data/` (`npm run data`).
- `pipeline/bake_*`: exports the coaches and stations and bakes their soft shading in Blender (`npm run bake`).
  Run it again after changing either model; it needs `pip install bpy`.
- `src/render/trackside.ts`, `src/render/signals.ts`: rail fastenings, overhead power lines and the platform signals, all original.
- `src/sim/trips.ts`: every train between two stations in an hour, with connections.
- `src/ui/page.ts`: keeps every panel on screen when Safari is left magnified.
- `src/render/hall.ts`, `src/sim/crowd.ts`: the 3D platform hall of an underground station and its sample passengers. The live trains are lent to it while it is open.
- `pipeline/entrance.py`: models the street entrance of the underground stations in Blender (`npm run entrance`).
- `src/sim/`: timetable, fares, clock, suspension and road traffic. No graphics, and everything about trains follows from the clock.
- `src/render/`: Three.js scene. `env.ts` holds the quality levels.
- `src/ui/`: panels and labels. `map.ts` is the simple map, which opens first and needs no 3D.
- `src/main.ts` starts the panels and the simple map; `src/scene.ts` holds the 3D city and loads after them.
- `src/sim/future.ts`, `src/render/future.ts`: the Phase 2 lines behind "Future metro", kept apart from the open network and loaded only when opened.
- `src/ui/lang.ts`, `src/ui/tamil.ts`: English and Tamil. English sentences are the keys; `tests/lang.test.ts` fails when one has no Tamil. The Tamil is draft wording and needs a review by a Tamil reader.
- `src/sim/disrupt.ts`, `src/ui/control.ts`: the control room, a practice copy of the timetable where trains can be delayed and stations closed. It never touches the passenger timetable.
- `src/sim/plan.ts`, `src/ui/door.ts`: the trip planner, by metro, bus and suburban train on the flat map. It searches timetables in the browser (the RAPTOR method, up to four rides), once as is for the fastest way and once with walks counted 2.5 times as long for the easiest.
- `src/sim/bus.ts`, `src/ui/bus.ts`: the MTC buses screen: a route's stops and next times, and its live buses, asked for every 15 seconds while it is open.
- `src/street/`: the street map, the main page: MapLibre draws our own style from `public/data/chennai.pmtiles`, a cut of a Protomaps daily build of OpenStreetMap, so it needs no key and no other server. `models.ts` draws the 3D viaducts, stations and trains into it with three.js from zoom 14.5. `pipeline/build_street.py` says how to renew the tiles and adds the place names in English and Tamil. The host must answer range requests, as GitHub Pages does. The home view has only these three buttons; each has its own options (`data-in` in `index.html`; `none` hides one, as for Future metro, Control room and Depots) and From and To boxes, whose trips keep to that way of travelling until someone asks to compare them all. A trip is drawn on this map along its real roads and tracks (`trip.ts`); the flat map does that for the 3D and simple views. Its Metro, MTC Bus and Local Train buttons fly down to moving 3D vehicles (`fleet.ts`, `busmodel.ts`): metro and local trains go by the timetable, and buses by live GPS, moved on along their roads between reports (`src/sim/drive.ts`). `pipeline/build_paths.py` writes those roads, one file for each bus number. Close by, `near.ts` builds the railway's tracks, wires, signals and platforms, the roads' lanes and the bus stops in squares around the view, and `trainmodel.ts` the coaches. Their data comes from OpenStreetMap by `pipeline/stops.overpassql` and `pipeline/build_near.py`, which also finds the track that each local train takes. Signals, and platforms, lanes and shelters that the map does not have, are usual ones, not surveyed. Kept quick for slow phones: `tiles.ts` starts the tiles early, `src/sim/pause.ts` cuts long work into pieces, `crowd.ts` draws only the piers and stations in view, and `street.ts` lowers the sharpness when pictures come slowly. `near.ts` draws the roads, flyovers, signals and railway close by; `src/sim/flow.ts` and `cars.ts` are its traffic. Flyover heights, signal times and cars are made up: `pipeline/build_near.py` works the heights out from what each bridge crosses.
- `pipeline/build_lines.py`, `src/ui/lines.ts`, `src/render/lines.ts`: the city's roads by type, every bus road and the local train tracks, on the home map. Roads and tracks come from OpenStreetMap (`pipeline/roads.overpassql`, `pipeline/rail.overpassql`). Road widths are typical for the type, not measured. Takkolam to Arakkonam is a straight line because no track joins them there, and the raised Beach to Velachery line is drawn on the ground.
- `pipeline/check_stops.py`: compares MTC's bus stops with OpenStreetMap (ODbL) and Overture's places (CDLA-Permissive-2.0), after `fetch_overture.py`; `build_near.py` then writes `stops.json`, which says for each stop whether a second source has it.
- `pipeline/build_transit.py`: packs the bus and suburban timetables into `transit.json`; the source is named at its top. It drops stops that no bus could reach in the time. `pipeline/build_places.py`: the places to search, from OpenStreetMap (the queries are in `pipeline/*.overpassql`). Both load only when the planner or the bus screen opens. Street distance is the straight distance times 1.3, not a routed path.
- `src/ui/last.ts`: the last train for a trip, a reminder on the page (kept in localStorage), and a calendar file whose alarm works with the page closed.
- `src/ui/lifts.ts`, `pipeline/build_access.py`: the step-free route. It shows only the lifts a station's page lists and calls the rest "not confirmed". The list loads only when wanted. To update it, save each page from chennaimetrorail.org/station-information/ into `data-cache/access/cmrl/`, run the script, then `build_metro.py`.
- `src/ui/voice.ts`: spoken guidance with the voices already on the device, off until turned on in Filters.
  `pipeline/build_future.py` and `build_future_city.py` make their data from `data-cache/phase2` and `data-cache/south`; the opening dates and their sources are at the top of the first.
- `src/vendor/cm3d/`: train and station models from chennai-metro-3d.

`npm run data` reads the chennai-metro-3d clone in the parent folder; set `CM3D_DIR` if it is elsewhere.

## What is modelled, not measured

- Trains reach 80 km/h and stop for 30 s. When they leave the ends of each line, and how often, follows Chennai Metro's timetable
  of 24 November 2026 (at the top of `pipeline/build_metro.py`), with its Sunday timings on Sundays. Times at the stations between
  are worked out. It does not know public holidays, the extra weekday peak trains between Washermenpet and Alandur, or that some
  Green Line trains go on to the Airport.
- Fares are Chennai Metro's own table of 9 October 2026, in `pipeline/cmrl-fares.txt`.
- Platform numbers and lifts are from Chennai Metro's station pages, read on 28 December 2026. Nobody has checked them on site.
- Bus times are MTC's own timetable of 27 December 2026, and suburban train times come from a feed dated 2025. Holidays are not known, bus
  times are the same every day, and the trip planner uses these timetables, not live buses.
- Live buses are real GPS positions from MTC, read from Reclaim Chennai's open service while the MTC buses screen is open. They can be
  minutes old, and the minutes to each stop are estimates from the timetable. If that service stops, the routes and timetables still show.
- The kinds of bus, their fares, services and depots in `src/sim/bustype.ts` are from MTC's site (depots of 12 October 2026). Live data gives the kind of some buses only; the rest are drawn grey and called "Type not given". The 3D buses are our own drawings.
- Bus fares use MTC's [fare table](https://mtcbus.tn.gov.in/Home/fares) and its list of fare stages for each route, updated 7 August 2026 and
  read with `pipeline/fetch_mtc.py`. Which stop is which stage is matched by name (`pipeline/build_fares.py`), so a fare can be a stage out.

## Copies without the bus timetable

MTC's timetable states no licence, so public copies of this project leave out its stops, routes, times and roads.
`pipeline/without_buses.py <copy>/public/data` takes them out. The metro, the local trains, trips by both and the 3D bus models still work;
finding and tracking a bus, bus fares by route and trips by bus do not, and the site says so. The unit tests that need them are skipped,
and the bus checks in `tests/user.mjs` fail. To have them, unpack the timetable as `pipeline/build_transit.py` says and run it,
then `build_lines.py`, `build_paths.py` and `build_near.py`.

## Credits

- Bus timetable and live buses: [Reclaim Chennai](https://maps.reclaim.city), which asks to be credited with this link. It states no licence for
  the timetable, which is MTC's.
- Suburban train timetable: [ChennaiGTFS](https://github.com/ungalsoththu/ChennaiGTFS) by UngalSoththu. Its licence file says MIT
  and its README says ODbL/PDDL; the original timetable is Southern Railway's.
- Map data © OpenStreetMap contributors and Overture Maps Foundation, ODbL.
- Train and station models: [chennai-metro-3d](https://github.com/madesh-ops/chennai-metro-3d) by madesh-ops and contributors, MIT.
- Noto Sans Tamil, SIL Open Font License.
