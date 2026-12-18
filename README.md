# Waypoint

**Live: <https://waypoint.kbtanvir.dev>**. The hosted app uses live openrouteservice routes
and Open-Meteo forecasts, with a **Demo storm** switch in the trip form for the scripted
scenario.

Weather-aware truck routing. Give it an origin, a destination, a departure time and a load
weight. It finds three routes, checks the weather at every checkpoint at the time the truck
will be there, rates the risk with the rules below and recommends one route. All of it is on
a map with a 0–48 hour weather heatmap.

The first screen answers one question: **which route, and is it safe to go?** Every number
behind that answer is one click away.

![Waypoint: the recommended route, its risk, and the wind field along the trip corridor](docs/screenshot.png)

## Run it

### With Docker (no keys needed)

```sh
docker compose up --build
```

Open <http://localhost:8080>. It starts on the **offline demo providers**: a fixed
Chicago → Detroit scenario with simulated weather. It needs no API keys and gives the same
result every time. Set `WEB_PORT` to use another port.

Live data comes from [openrouteservice](https://openrouteservice.org) for geocoding and
routes, and [Open-Meteo](https://open-meteo.com) for forecasts. Open-Meteo needs no key.
openrouteservice is served from `api.heigit.org` (the old `api.openrouteservice.org` host
returns 410 Gone); the paths are constants at the top of `backend/waypoint/providers/ors.py`.
To use them:

```sh
ROUTING_PROVIDER=live WEATHER_PROVIDER=live ORS_API_KEY=<your key> docker compose up --build
```

### Locally

Needs Node 22+, pnpm 10 and [uv](https://docs.astral.sh/uv/). uv installs Python 3.12 if it
is missing.

```sh
pnpm install
pnpm bootstrap   # creates backend/.env and frontend-www/.env from their examples, syncs Python, installs Chromium for Playwright
pnpm dev         # API on :5250, app on :3250 (it proxies /api to the API), and a recorded API on :5251 for the tests
```

Open <http://127.0.0.1:3250>. To use live data, edit `backend/.env`. Every setting is
required, and a missing one stops startup with its name. Nothing falls back to a default.

## What it does

1. **Three routes.** Heavy-goods-vehicle routes from the routing API: geometry, distance,
   duration and legs. The API's own alternatives stop at 100 km, so longer trips build them:
   the direct route, then one forced through a via-point to each side of the midpoint. Each
   side tries two offsets (10% and 18% of the straight distance) and keeps the fastest
   that shares under 80% of its length with a kept route and takes under 1.6× the direct
   time, so a via-point lost in farm roads loses to one near a highway. A side with no such
   variant is dropped, and the route panel then says "Only two distinct routes found for this trip".
   About 7 routing calls a trip, cached by its places. A third offset (30%) changed no route on
   any recorded trip, so it was dropped. Routes are named Direct, Northern/Southern (or
   Western/Eastern), each with the highway it uses beyond the direct route.
2. **Checkpoints.** It puts one every 10, 25 or 50 miles along each route. The ETA at a
   checkpoint adds up the routing API's leg durations up to that mile.
3. **Weather at the ETA.** Each checkpoint uses the hourly forecast nearest its ETA. The
   inspector says which hour that was ("forecast valid 10:00 (+2 h)").
4. **Risk.** `classify()` rates wind, rain, snow and the load rules. Each checkpoint's
   level holds until the next checkpoint, so the final stretch uses the weather at its start;
   the destination itself is not sampled.
5. **Recommendation.** It excludes any route with a No Travel mile. It ranks the rest by the
   preference order below and says in one line why the winner won.
6. **Local times.** Every clock time is in the zone of the place it describes, and names
   it: leaving Chicago at 08:00 CT, the Direct route arrives in Detroit at 13:28 ET. The
   departure is in the origin's zone, the arrival in the destination's, and each checkpoint's
   ETA in its own zone. The slider shows the origin's zone. The server looks up each point's
   zone offline ([tzfpy](https://github.com/ringsaturn/tzfpy)); the browser's own zone is
   never used.
7. **Heatmap.** It shows wind, rain, snow or risk on a grid over the corridor for 0–48 h
   after departure. Wind and snow show moving particles. A slider and a play button step
   through the hours.

### Risk rules

| Factor | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph) | < 25 | 25 – <35 | 35 – <45 | 45 – <55 | ≥ 55 |
| Rain (in/hr) | < 0.10 | 0.10 – <0.25 | 0.25 – <0.50 | 0.50 – 1.00 | > 1.00 |
| Snow (in/hr) | < 0.5 | 0.5 – <1.0 | 1.0 – <2.0 | 2.0 – 3.0 | > 3.0 |

**Boundaries.** Each band includes its lower bound, so rain 0.25 is High and wind 35 is High.
Rain and snow No Travel are written as "> 1.00" and "> 3.0", so those stay strict: rain 1.00
is Severe and 1.01 is No Travel. Wind No Travel is "≥ 55", so it includes 55. Values are
rounded to display precision before they are classified: wind to whole mph, rain to 0.01,
snow to 0.1. The screen can never show "0.25 in/hr · Moderate".

**Load rules.** "Over" means strictly over.

- Wind 45–54 mph with a load over 30,000 lb → No Travel.
- Wind 35–44 mph with a load over 40,000 lb → Severe.
- Wind ≥ 55 mph is No Travel for any load.

A checkpoint's level is the highest of wind, rain, snow and the load rule. The inspector lists
what set it, for example "Severe, set by load rule: Wind 35–44 mph with load over 40,000 lb → Severe".

### Recommendation order

1. Routes with any No Travel mile are excluded. They are shown as "Not recommended" and never
   win.
2. Among the rest:
   1. Fewest Severe miles.
   2. Fewest High miles.
   3. Lowest average risk, mile-weighted over levels 0–4 and rounded to 2 decimals. The rounded values
      are compared, so 0.841 and 0.844 tie and the time decides.
   4. Shortest travel time.
   An exact tie keeps route order.
3. If every route has a No Travel mile, the app says **No safe route right now**. It suggests
   leaving at another time or lightening the load, and selects the route with the fewest
   No Travel miles.

The reason line names the first criterion where the winner and the runner-up differ, for
example "0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 03)".

### Try this (demo providers)

On the hosted app, turn on **Demo storm** (or open it with `?demo`) first.

| Change | What happens |
|---|---|
| Default (tomorrow 08:00, 35,000 lb) | Northern crosses a lakeshore gust cell: Not recommended, 50 mi No Travel. Direct wins on High miles (50 vs 100). |
| Load 45,000 lb | Direct's 35–44 mph squall becomes Severe, so Southern wins. |
| Departure +10 h | The gust cell has passed, and Northern, the fastest, wins. |
| Departure +19 h to +34 h | A cold front with 45+ mph winds: No safe route at 35,000 lb. |
| Slider +18 h → +44 h, Rain or Snow | The front sweeps west to east, with snow on its north side. |

**Deep links** reproduce any of these:

| Parameter | Effect |
|---|---|
| `?load=45000` | Load weight |
| `?spacing=10` | Checkpoint spacing |
| `?dep=22` | Hours after the default departure |
| `?h=24` | Slider hour |
| `?layer=wind\|rain\|snow\|risk` | Heatmap layer |
| `?route=3` | Selected route |
| `?cp=2.6` | Inspector on route 2, checkpoint 6 |
| `?drawer` | Opens all the numbers for the selected route |
| `?rules` | Opens the rules note |
| `?light` | Light theme |
| `?mm` | Rain in mm/hr |
| `?demo` | Demo storm on, on a server running live sources |

## Architecture

```
backend/        Django 5 + DRF + drf-spectacular, no database
  waypoint/engine/      pure functions: rules (classify), recommend, geo (sampling, ETAs)
  waypoint/providers/   routing + weather: live (openrouteservice, Open-Meteo) or fake; cached
  waypoint/planner.py   trip = routes → checkpoints → weather at ETA → risk → recommendation
frontend-www/   React 19 + Vite + Tailwind 4 + MapLibre GL
  src/core/     the client's copy of classify, colour ramps, field sampling, wording
  src/app/      generated API client wrappers, deep links, the weather-field cache
  src/map/      MapLibre layers, markers and the particle canvas
  src/ui/       route panel, numbers drawer, inspector, layer panel, time bar
vitest/         API tests against the running backend
playwright/     browser tests against the running app
```

- **The server is the source of truth.** Routes, checkpoints, ETAs, risk and the
  recommendation all come from `POST /api/trips`. The browser keeps a copy of `classify()`
  for one job only: recolouring the Risk heatmap when the load changes. The server's pytest
  suite and the client's vitest suite run the **same test vectors**, which keeps the copy
  honest.
- **Two requests.** `POST /api/trips` returns the routes and the recommendation, and they
  render first. `POST /api/trips/frames` returns the heatmap grid and its 49 hourly frames.
  It is sent after the routes are on screen.
- **Forecasts are cached by (point, hour).** A load-only change never fetches weather again.
- **The API is typed end to end.** The OpenAPI schema is at `/api/schema`, and the frontend
  uses only the client generated from it (`pnpm gen`, [orval](https://orval.dev)).
- **Provider switch.** `ROUTING_PROVIDER` and `WEATHER_PROVIDER` are each `live` or `fake`.
  The fake providers implement the same interfaces as the live ones. The tests run on fake,
  so they need no network and no key.
- **Demo per request.** `POST /api/trips` and `POST /api/trips/frames` take an optional
  `demo` (boolean, default `false`). With `demo: true` the request is served by the fake
  providers whatever the server is configured with, so a live server can still replay the
  scripted storm. `meta.routing` and `meta.weather` name the sources a response really came
  from, and demo and live results are cached under separate keys. The app shows the switch
  only when the server runs live, and a live trip where every route is Low risk offers it in one
  line.

### Map and heatmap

- **The route is the hero; the weather is context.** The selected route is a bold white line,
  coloured only where a checkpoint is Moderate or worse. Severe and No Travel stretches are
  hatched, so they don't rely on colour alone. The other two routes are dashed, with one tag
  each in plain words ("Northern · 18 min faster · ⛔ Dangerous wind").
- **Heatmap colours follow the rules.** Each colour ramp is anchored on the rule thresholds,
  so the legend equals the rules. Each layer and hour is coloured once into an image through
  a 1,024-step lookup table, then drawn as a MapLibre canvas source with linear resampling.
  Rain and Risk are upsampled 5× first, so band edges curve instead of stair-stepping. The
  field fades out toward the grid's edges, so it never ends in a hard box.
- **Particles stay in the corridor.** They are drawn on a 2D canvas over the map: wind streaks
  and snow flakes, only along the trip corridor. They are capped at 800 on desktop and 170 on
  phones. The particle count adapts to frame cost. Particles pause while the map moves or the
  tab is hidden, and never start under `prefers-reduced-motion`.
- **The slider never touches the network or React.** The hour lives in a small store, and the
  field, the truck marker, the glow and the numbers panel's cursors read it directly. Hours not yet
  shown are prepared in idle time, in 6 ms slices.
- **One route panel.** The left panel holds the trip, a card per route and the drive on the
  selected one. ★ Best and the pills say which to take. The selected card adds its miles and
  its via, plus a reason line only when it ties on risk with another route ("Same risk as
  Direct, 12 min faster."). Its weather lives in the drive below it, each bad stretch with its
  road miles; the other cards keep a weather line each, to compare at a glance. When no route
  is safe, a note above the cards says what to do instead. The cards are a radio group: click
  one, or use the arrow keys, and the map follows. The selected card and its line on the map
  share one accent. Each card's Details opens every number behind the pick on the right, at
  full height; Esc closes it and returns focus to that Details.
- **Phones and portrait screens** get a full-screen map with the same panel as a bottom
  sheet, scrolled to the selected card. A handle collapses it to a one-line peek: route,
  state, arrival. The numbers open as a full-screen sheet. The map refits to whatever space
  the panels leave free, measured from the panels themselves.
- **Chrome stays slim.** A 40 px header, a compact layer bar, and a legend that is one row
  (name, unit, colour bands) until you tap it for the labelled bands. Text follows one type
  scale: route name, then arrival, then weather, then details.

## Tests

| Command | What | Needs |
|---|---|---|
| `pnpm test` | pytest (306): rules, the recommendation (also against a pick by hand on 5,000 random trips full of ties), geometry, time zones, the demo scenario, the live router's route building, every error body and malformed reply it or the weather service can send, a busy service part way through a trip, live trips for five city pairs through the API (east–west, north–south, short, two routes, across a time zone), recorded trips for eight real city pairs (every invariant at three spacings, four time zones coast to coast, a real exact tie, made-up weather that makes each rule decide once, the load boundaries, places refused, the latest departure, the time budget for routing and weather together, and any failure part way) with no second routing call when only load, time or spacing change, the crash log, the weather service's retries and shared cache, and the demo switch on a live-configured server (which must never reach the live services), against stand-in services. Then a TypeScript typecheck and vitest (68): the same rule vectors, field sampling, ramps, zoned clock times, the compare panel's time axis, the wording for Moderate-only routes, the pill on each route and when a card shows its reason | nothing running |
| `pnpm test:api` | vitest (39): the HTTP API (shapes, validation, the demo story, the demo switch, time zones, frames), and on recorded replies: eight real trips (checkpoint miles adding up, ETAs only forward, the right time zones, the winner against a pick by hand), Hawaii, Toronto, gibberish and one place twice | `pnpm dev` |
| `pnpm test:live` | pytest against the real services, opt-in and never in CI: Chicago → Detroit and Dallas → Denver each give three routes (or an honest two), 25-mile checkpoints, Open-Meteo weather, a recommendation and 49 heatmap frames. It prints the routing calls spent (7 or 8 a trip) and the quota left | `ORS_API_KEY` in `backend/.env` |
| `pnpm test:e2e` | Playwright (60) on desktop and a Pixel 7 viewport, with the browser set to Tokyo time: the boot recommendation with local arrival time, live vs demo notes, a load flip, no safe route and what to do instead, deep links, the route cards (click, arrow keys, the map following), Details opening the numbers and Esc returning to it, no separate Recommended button, the phone bottom sheet at 390 px, its one-line peek and the inspector taking its place, map labels, tags and the truck never overlapping (three views, both viewports), the note for a trip with only two routes, the routes staying up while a failed weather map quietly retries, the inspector docked in the drawer at two desktop sizes, the numbers panel at two drawer widths and on a phone, a browser with no WebGL, the error page, a busy routing service keeping the last plan, and on recorded trips: changing origin, destination, both and swapping, three routes to two with the numbers open, load, spacing and departure one at a time, an older reply arriving last, moving between the two city fields without planning, half a city, a cleared field, extra spaces and Enter twice, the latest departure, errors keeping a marked plan, a non-JSON gateway page, and a partial set of routes, the cards and the error message fitting beside both panels with a desktop browser's scrollbars; the demo storm switch, its locked cities and its deep link, Moderate weather never shown as "no bad weather", a calm tie never called "safest", a Moderate trip never called calm, 48 slider hours with zero requests, and a performance check | `pnpm dev` |

### Recorded trips

`backend/recordings/` holds real openrouteservice replies for eight trips (Chicago ↔ Detroit,
Gary → Detroit, Denver → Salt Lake City, Seattle → Spokane, Dallas → Houston, Chicago → Gary,
New York → Los Angeles, Honolulu → Detroit) and a few places, recorded once, one trip every
25 s. A backend started with `ROUTING_PROVIDER=recorded` (on :5251 under `pnpm dev`) replays
them through the live router's own code, so tests plan real roads with no key and no network.
Geometry is simplified to within 0.01 mi; distances and times are the service's own. No
request header is saved. To record again: `cd backend && uv run --env-file .env python
recordings/record.py [trip …]`.

`TEST_GPU=1 pnpm test:e2e` runs the browser on the machine's GPU. The default is SwiftShader,
which works anywhere but renders the map slowly. The performance check runs only with
`TEST_GPU=1`: under software WebGL its timings say nothing about the app.

## Performance

Measured by `playwright/tests/perf.spec.ts`: headless Chromium on a desktop GPU (ANGLE/OpenGL),
demo providers, numbers read from `window.__perf`.

| | 1440 × 900 | 412 × 839 |
|---|---|---|
| Boot → routes painted | 249 ms | 253 ms |
| First heatmap frame drawn | 2 ms | 1.6 ms |
| All 49 hours × 4 layers prepared (in idle time) | 162 ms CPU, 0.56 s wall | 159 ms CPU, 0.43 s wall |
| Slider move, every layer | 0.0 ms median, 0.2 ms max | 0.0 ms median, 0.2 ms max |
| Particles | 60 fps; wind 452 at 0.5 ms a frame, snow 461 at 2.3 ms | 60 fps; 118 at 0.3 ms, 121 at 0.6 ms |
| Load edit → repainted (includes the API round trip) | 46 ms | — |

The performance test fails if a warm slider move takes 2 ms or more (median).

## Known simplifications

- **Weather is a point value per checkpoint**, at the forecast hour nearest the ETA. It is not
  a worst case over the stretch to the next checkpoint.
- **Live wind is the 10 m sustained speed** from Open-Meteo. Gusts are not used.
- **Busy weather service.** Open-Meteo answers 429 when many visitors arrive at once. Each
  request retries up to three times, waiting as long as its Retry-After asks (up to 10 s) or
  backing off 1, 2, 4 s. Forecasts are cached by (cell, hour) for an hour, heatmap cells sit
  on one global lattice so trips through the same area share them, and visitors arriving
  together fetch a corridor once. The container runs one process with four threads so they
  all share that cache. If the heatmap still fails, the routes and recommendation stay up
  with a quiet "Weather map unavailable, retrying" while the page tries again; checkpoint
  weather is still required for a plan.
- **Busy routing service.** openrouteservice answers 429 when trips come in faster than its
  per-minute budget, and a long trip costs about 7 of its calls. A 429 on the places or the
  direct route fails that plan with "The routing service is busy. Wait a minute and try
  again." and the last plan stays on screen, marked as the last plan. Any failure while the
  side variants are built (a 429, a 500, a timeout), or the trip's 25 s budget for directions
  calls running out, returns the routes already found: the panel says the service got busy
  and not every route was checked, and they are cached for a minute only. Changing load,
  time or spacing never asks the service again: places and routes are cached by trip.
- **One request, one time budget.** Place lookups, directions and weather, retries and waits
  included, share 45 s. A call gets what is left of it, up to its own limit (15 s for routing,
  30 s for weather), plus at most 5 s to connect. When it runs out the reply is a plain 503,
  inside gunicorn's 60 s (Cloudflare waits 100 s). The limits are on silence: a service that
  trickled its reply a few bytes at a time could still hold a request longer.
- **Errors reach the driver.** Cloudflare, in front of the app, replaces a 502 or 504 reply
  with its own plain-text page, so the API never uses them: a trip with no truck route (Hawaii
  to Detroit, past the service's 6,000 km limit) is a 422, "No truck route between these
  places.", and a busy or failing service is a 503. A reply the app cannot read still gets
  words in the browser. A service that fails is "The routing service isn't answering. Try
  again in a minute.", or the weather service; the technical reason goes to the log. Any reply the routing or weather service sends that the app cannot read is a
  503, never a 500. Crashes are logged with their traceback; the key is not.
- **Places are checked, not guessed.** The geocoder gets five candidates. A shop or a radio
  mast matched on a stray word is not a place to drive to; a state named must match ("Toronto,
  ON" is not found, rather than planned from Toronto, Ohio); and the city named wins over the
  service's first guess ("Honolulu, HI" ranks Kaneohe first). One place twice, however it is
  spelled, is "Pick two different places." Moving from one city field to the other plans
  nothing; Enter, or leaving the pair, does.
- **The forecast must cover the trip and its map.** Open-Meteo forecasts 16 days from the start
  of today (UTC), and the weather map runs 48 hours from the departure, so the latest departure
  is 48 hours before the forecast ends: just under 14 days out. A later one is refused, before
  any directions call, with that time in the origin's zone. A drive longer than 48 hours must
  also arrive inside the forecast. The simulated weather keeps the same limit.
- **The live heatmap grid is coarser** (20 × 12 cells) to stay within Open-Meteo's free
  request budget. The demo grid is 48 × 30.
- **The demo scenario is fixed**: always Chicago to Detroit. While it is on, From and To are
  locked; turning it off brings back the cities typed before. Its routes
  are smooth curves, not real roads.
- **No geocoding UI.** From and To are free text, sent to the routing provider's geocoder.
- **Live variants are built, not chosen.** A via-point can pull a route onto roads a
  dispatcher would not pick; the 1.6× time cap and the overlap check drop the worst of them.
- **Particles are a projected 2D canvas**, not a WebGL layer.
- **"Start this route" is a placeholder.** The app is a planning aid, not navigation.

## Licence

[MIT](LICENSE). Map © [OpenFreeMap](https://openfreemap.org),
© [OpenMapTiles](https://www.openmaptiles.org/), data ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
