# Chennai 3D Transit

Chennai's metro, MTC buses and local trains on one 3D map, in the browser, in English and Tamil.

**[Open the site](https://chennai-3d-transit.vercel.app)** · [How it works](docs/how-it-works.md) · [Data and credits](#data-and-credits)

![Driving bus 70V from MMDA Colony towards Vadapalani](docs/drive.webp)

An independent project. It is not made or approved by Chennai Metro, MTC or Southern Railway.

## What you can do

- **See the city move.** Tap Metro, MTC Bus or Local Train to fly down to it. Metro and local trains follow their timetables; MTC buses follow their live GPS.
- **Follow a train.** Where it started, its next stop, its last stop, and when it gets there.
- **Plan a trip** by metro, bus, local train or all three, with the fastest and the easiest way. The search runs in the browser.
- **Check** metro and bus fares, the next trains, the last train home, and which station lifts are listed.
- **Drive a bus** along its real route: keep to the road, stop at the shelters, wait at red signals.
- **Use it on a slow phone.** Detail and sharpness drop when the phone can't keep up, and the site opens without internet after the first visit.

| All of Chennai | A metro train at Ekkattuthangal |
|---|---|
| ![The home map with the metro, bus and railway lines](docs/home.webp) | ![A metro train at a station in 3D](docs/metro.webp) |
| **A local train on its tracks** | **A trip from the airport to Egmore** |
| ![A local train in 3D beside a platform](docs/rail.webp) | ![A planned trip with its steps and its line on the map](docs/plan.webp) |

On a phone, in English and Tamil:

![Four phone screens: the home map, a metro train, a local train in Tamil, and driving a bus](docs/phones.webp)

## How it is built

TypeScript, [Three.js](https://threejs.org), [MapLibre GL](https://maplibre.org) and Vite, with a Python pipeline that prepares the data. There is no server of its own and no API key: the map, timetables and 3D data are static files.

Some of the harder parts:

- **One picture from two engines.** Three.js draws trains, stations, flyovers and buses inside MapLibre's own scene, so the map and the models share one camera.
- **Buses that keep to the road.** MTC's route paths have a point about every 100 m and cut across blocks. The pipeline matches them to OpenStreetMap's roads, one-way streets included, which took a sample of 700 route variants from 73% on a road to 99.87%.
- **A trip planner without a server.** It uses the RAPTOR method over the metro, bus and local train timetables.
- **Traffic with rules.** Made-up cars keep left, follow each other, stop at red and give way to buses.
- **Houses from outlines.** Windows, shops and shutters are worked out in the shader, so a whole neighbourhood stays light.

[docs/how-it-works.md](docs/how-it-works.md) goes through the files one by one.

## Run it

    npm install
    npm run dev        # http://localhost:5199
    npm run build      # static site in dist/
    npm test

This repository leaves out MTC's bus timetable, because its source states no licence. Here the metro, the local trains, trips by both and the 3D bus models work. Finding, tracking and driving a bus, bus fares by route and trips by bus work only on the site. [How to add the timetable](docs/how-it-works.md#copies-without-the-bus-timetable).

## Real, and made up

- **Real:** the lines, stations, tracks, roads, bus routes and stops, building outlines, the metro's timetable hours and fares, and MTC's fare table.
- **Estimated:** where metro and local trains are now. They follow timetables, not GPS.
- **Made up:** cars, people, trees, signal times, most building heights, flyover heights, and how houses and trains look in detail.

## Data and credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors and [Overture Maps Foundation](https://overturemaps.org), ODbL. The files in `public/data` made from them are under the same licence. The map's tiles are cut from a [Protomaps](https://protomaps.com) build.
- Metro timetable, fares and lifts: [Chennai Metro Rail Limited](https://chennaimetrorail.org).
- Bus timetable, on the site only: MTC's, through [Reclaim Chennai's India_GTFS](https://github.com/reclaimchennai/India_GTFS), which lists its licence as "none stated". Live bus data: MTC, via [reclaim.city](https://maps.reclaim.city). Bus fares: [MTC's fare table](https://mtcbus.tn.gov.in/Home/fares).
- Local train timetable: Southern Railway's, through [ChennaiGTFS](https://github.com/ungalsoththu/ChennaiGTFS) by UngalSoththu. Its licence file says MIT and its README says ODbL/PDDL.
- Train and station models: [chennai-metro-3d](https://github.com/madesh-ops/chennai-metro-3d) by madesh-ops and contributors, MIT.
- Noto Sans Tamil, SIL Open Font License.
