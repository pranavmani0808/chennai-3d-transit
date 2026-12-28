# Chennai Metro 3D

The Blue, Green and Yellow lines of Chennai Metro running through a 3D city made from open map data.
See how many trains are running, tap one to see where it is going and how long it will take, and look up
a fare shown as a ticket, and step-by-step directions for changing lines.

Train positions and times are **estimates from a modelled timetable**, not live tracking.

## Run it

    npm install
    npm run dev        # http://localhost:5199
    npm run build      # static site in dist/

Links can open a set view: `?at=alandur&t=21:00&rain`, `?q=low`, `?debug` for frame rate and draw calls.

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
- `src/sim/door.ts`, `src/ui/door.ts`, `pipeline/build_places.py`: door-to-door trips. Places come from OpenStreetMap (the queries are in `pipeline/*.overpassql`) and load only when wanted. Street distance is the straight distance times 1.3, not a routed path.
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

## Credits

- Map data © OpenStreetMap contributors and Overture Maps Foundation, ODbL.
- Train and station models: [chennai-metro-3d](https://github.com/madesh-ops/chennai-metro-3d) by madesh-ops and contributors, MIT.
- Noto Sans Tamil, SIL Open Font License.
