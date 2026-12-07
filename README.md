# RMP: Radix Movement Plan

Radix Racing Collective's movement-plan tool: venues, timed schedules with each day's route on the map, bookings (who stays where), Keep-style checklists, a fuel planner and a Radix printout for each car at each rally. RMP is a **modified version of [TREK](https://github.com/liketrek/TREK)** (AGPL-3.0), built from a pinned TREK release with a small, scripted set of changes. See [NOTICE.md](NOTICE.md).

- Production: <https://rmp.home.unglenieks.com> (LAN and tailnet only), Oceanus VM 453. Runbook: Fleet `services/rmp/README.md`.
- Plan and decisions: RadixRacing `plans/rmp-mvp-plan.html` and `plans/rmp-feature-review.html`.

## How the build works

```
upstream        pinned TREK tag + commit (v5.2.2)
overlay/        NEW files copied over the source: logos/icons, client/src/rmp/* (theme, hide list,
                print module, explore pills, About text), shared/src/rmp/rally.ts
transforms/     scripts that rewrite upstream text: 10-rename (TREK → RMP in English strings,
                page title, PWA manifest, e-mails), 20-rally-words (holiday wording and examples →
                rally crew), 30-assets (drop TREK GIFs, swap e-mail logo)
patches/        small diffs that only add hooks (see patches/README.md)
build.sh        fetch tag → overlay → transforms → patches → import precheck → docker build
```

`./build.sh` produces `rmp:<trek-version>-<rmp-commit>`; the app reports `<trek-version>+rmp.<commit>` in Settings → About. Useful flags: `--prepare-only` (stop after the source tree, light), `--no-precheck`, `--tag NAME`. The upstream mirror is cached in `~/.cache/rmp/trek.git` (`RMP_MIRROR`).

On Shipyard a full image build is **heavy work**: it needs Infra admission first (Fleet `services/forgejo-runner` and the Council rules). `--prepare-only`, the precheck and `tsc` are light.

## Upgrading TREK

```sh
tools/upgrade.sh v5.3.0 --prepare-only   # check patches/transforms against the new tag (light)
tools/upgrade.sh v5.3.0                  # full build (heavy)
```

It rewrites `upstream`, builds, and writes `build/UPGRADE-NOTE.md` for the PR. On failure it restores the pin and names the failing patch (`PATCH FAILED: …`) or transform (`TRANSFORM FAILED: …` with the missing file or anchor). Then `tools/smoke.sh <image>`. Budget about an hour a month; upgrade on purpose, not on every TREK release.

## The agent path (`tools/rmp.py`)

Standard-library Python; talks to the REST API with one cached session (TREK allows 10 logins per 15 minutes).

```sh
export RMP_URL=https://rmp.home.unglenieks.com RMP_EMAIL=rmp-agent@unglenieks.com
export RMP_PASSWORD="$(fleet-secret get 'Fleet: RMP admin (agent)')"
rmp.py bootstrap                     # once per instance: addons, categories, defaults, permissions, backups
rmp.py validate plan.json            # offline check of a plan JSON
rmp.py import plan.json              # event plan from a reviewed notice-board extraction
rmp.py branch "Sno*Drift 2027 · Event plan" --car 262
rmp.py fill "Sno*Drift 2027 · Car 262"   # ⚙ assumption rows (wake, meals, drive legs, bed, check-in/out); re-runnable
rmp.py share "Sno*Drift 2027 · Car 262" [--brief | --no-brief]  # read-only share link + calendar feed; --brief adds contacts, fuel plan, people per row; an existing link keeps its other settings
rmp.py handover "Sno*Drift 2027 · Car 262" chief@example.com   # the crew chief owns their car plan
rmp.py check "Sno*Drift 2027 · Car 262" [--fix] [--plan plan.json]  # --fix refiles bookings, moves legacy day notes into rows, turns "[…]" people tags into row people; repeats the last fill's TOO TIGHT and CHECK lines; warns about unknown flight zones (a typed Flight's or Rental's own endpoint zones count first), a flight with no travelers, and a stage line left on a separate venue at the stage's pin; a flight linked to its departure airport is still asked for its arrival's zone
rmp.py track "Sno*Drift 2027 · Car 262" "SS1 Rocky Ridge" --file ss1.kmz   # a stage's own line on the map: GPX/KML/KMZ/GeoJSON (or --via "lat,lng …", --clear)
rmp.py shift "Sno*Drift 2027 · Car 262" 2027-01-29 --legs "+18 13:00 +16 18:00 +15" --dry-run   # each leg by its own start offset, rows picked by their original time
rmp.py track "Sno*Drift 2027 · Car 262" "SS1 Rocky Ridge" --from-venue 41 --remove-source   # move a line made by the app's Import file onto the stage venue, then drop that venue if nothing uses it
# a line that ends at the venue pin runs finish → start: track warns (warning_direction); run it again with --reverse
```

Drive times (`fill`, `check`, `track --via`) come from the server's own router when `/api/auth/app-config` says `rmp_router` (the server has `RMP_ROUTER_URL`; the CLI then asks `/api/rmp/osrm` with its session), else from the public OSRM host.

The notice board → plan JSON step is [agent/RUNBOOK.md](agent/RUNBOOK.md); the format is [agent/plan.schema.json](agent/plan.schema.json) with a worked example in `agent/examples/`. Fill rules are in [tools/fill-rules.json](tools/fill-rules.json).

## Conventions the printout reads

- Place categories (created by `bootstrap`): venues are Rally HQ, Service park, Parc exposé/fermé, Tech, Lodging, Stage/recce; local resources are Fuel, Parts, Tires, Grocery, Hardware, Medical, Food.
- A day note's time is its **Time** field (the editor writes it at the start of the note's details); a place-less note names its people in its editor (**Who it's for**), like a place row's participants: they print, filter "Only my rows", decide towing, and show on the share page and calendar with the crew brief. Plans imported before that carry a `[Crew]` tag in the text; `rmp check --fix` turns it into the row's people (`--plan` resolves group names).
- Share link: Trip settings → Sharing → **Crew brief** (or `rmp share --brief`) adds the Contacts, Car and Fuel notes and each row's people to the signed-out page. Off by default: it carries phone numbers. With the brief on, bookings show their codes and the brief links the calendar feed (**Add to calendar**), when the feed is turned on.
- Collab note **Contacts**: one `Role: details` per line. Personal phone numbers go on paper, not in Git.
- Units: a plan whose Car and Fuel notes are written in L and km (or whose Car note says `Units: metric`) shows km and L first on the Fuel page, printout and share page.
- Drive chips (desktop and phone) mark a leg the plan leaves too little time for ("⚠ 40 min short"), counting real minutes across a time-zone line; `fill` lists the same legs as `too_tight`, also where the plan states its own departure. `fill`'s meals follow the people: a meal row for part of the crew leaves the others their own ⚙ meal. Someone a row names at a hotel they have no room at that night gets no ⚙ bed: `fill` prints a `CHECK` naming the row(s) instead (repeated by `check`). `fill` never writes a departure whose clock time happens twice on the night the clocks go back: it reports it, and a row written by hand with its abbreviation (`01:30 (CST)`) goes to calendars as exactly that instant. `tools/test_fill.py` replays field test 4's car plan against `tools/fixtures/charlevoix-car141.golden.json` (names replaced by roles); accept a reviewed change with `RMP_GOLDEN_WRITE=1`.
- Collab note **Car**: `Car:`, `Stage miles:`, `Transit miles:`, `Tank (gal):`, `Reserve %:` (default 15), `Stage MPG:`, `Transit MPG:` (a plain `MPG:` stands in for either), optional `Start fuel (gal):` (default a full tank).
- Collab note **Fuel**: the stage and transit schedule in running order, one line each: `Stage: SS1 name, 11.8`, `Transit: Service A → SS1, 14.2` (miles last), and fuel stops `Fuel: Service A` (adds what the next stretch needs plus the reserve), `Fuel: place, full` or `Fuel: place, splash 5` (gallons). Lines starting `#` are comments. The **Fuel** page (`/trips/:id/fuel`, header pill and phone More sheet) shows the stop-by-stop plan, lets you try other figures without saving and writes them back on request; the printout prints the same table.
- Map: each day's route and the whole-trip route overview (each day in its own colour) are on by default (`0012`). The overview leaves out travel days to and from the event: a day titled with "Travel", or with most of its stops more than 120 km from the Rally HQ/Service park places (an arrival day that ends at the event stays in); selecting such a day still draws its route; routes come from the public OSRM router, like the printout's drive times. `fill --side-trips` (the first fill) takes a side trip off the day's route (a stop whose people share no one with the stops before and after it, such as one person's airport run); its place sheet's route toggle puts it back. A stage venue can carry its own line (**Stage track** in its place sheet: the organiser's GPX, KML or KMZ, or a GeoJSON line; `rmp track`; or `track` in the plan JSON): the map draws the stage there instead of a road route between its ends; drives go to the line's start and leave from its finish (the venue pin is the stage start), and the day total in the overview adds the stage's length. A line left on a separate imported venue at the stage's pin (the field-test-4 workaround) is used while it is the only line there; two lines at one pin, or a line saved reversed, leave the leg via the pin and its chip says `est. via stage pin` (a leg routed by its own row's line never does); `rmp check` names such stages with the `rmp track … --from-venue ID --remove-source` command when the line is clearly the stage's (named for it or sharing its SS number), lists the candidates without a command when it is not, reports a line saved finish → start, and lists rows left off the drive (`off route`). The overview card says `event days` when travel days are left out. While the router works, and for a leg it refuses, the day's line is drawn dashed (an estimate; the card has a legend line) on the day's map and the overview, and the chips say `working out drive times…`, that the router gave no road, or that it was unreachable or busy; the share map breaks a path at the leg a flight carries that leg's travelers over (bookings shown or not): a row two paths share, a driver meeting the flyers at the airport, keeps the driver's road in. On a day whose rows split into groups, the desktop and phone chips show each group's legs under their origin rows (a row both groups share gets a chip per group, named for where it goes), adjacent on the list or not. `rmp track` compares its length with the Fuel note's stage miles and warns when the line runs toward the pin (`--reverse` flips it; the place sheet offers **Reverse it**).
- Times 00:00–03:59 belong to the night before (they sort after 23:59 and print as `+1`).
- Time zones: a row or booking is in the zone of its place. A **Flight** or **Rental car** booking (TREK's transport bookings, the two types RMP offers since P7: `RMP_TRANSPORT_TYPES` in `rmp/hidden.ts`; a Flight has its carrier and number, each airport with its own clock and zone, and its travelers; a Rental has pickup and return place and time, each with its own zone, company, confirmation and drivers; no fleet-vehicle link yet) carries each end's zone in its own fields (its airport's, or its coordinates'), and those win over anything written in the title or location on every surface (`rmpStructuredZones`); both are on the Bookings tab and in Add booking (desktop and phone), edited in the transport form, and on paper their airports or pickup/return venues and the flight number are written out; bookings written as text (Other) keep working. Write the zone in the text when the booking has no place (`UA 1823 ORD → SEA 08:30 (CT)`, `Pacific time`, or an IANA name); a row without a place otherwise takes the zone of where **its people** are at that time, counting the day's venue rows and their bookings' known ends (a flight that landed them at MSP). One rule, in `overlay/shared/src/rmp/rally.ts`: `rmpRowZones` for rows and `rmpBookingZonesAt` for a booking's two clocks (written for that end, else the booking's own place, else its travelers' zone; a flight's unknown arrival is `?` and gets no calendar time; a lone zone in a non-flight's location covers both ends). The planner and phone tags, the printout (day sheets and appendix), the share page (`overlay/server/src/rmp/share.ts`), the booking cards (signed in, from the plan in the store; signed out, from the share payload), the booking editor's hint and the calendar feed all call it with the same inputs, the booking's own linked venue included; `client/src/rmp/bookingZoneParity.test.ts` runs one trip through the real adapters (share, feed, print, planner tags, cards) and `tools/test_zones.mts` checks the rule. A flight's ends are split at an explicit `→` or `->` first, else at the word `to` in any case (`DL 4150 MQT to MSP (CT)`, `MQT TO MSP`; airport codes stay uppercase; `flight to Minneapolis · MQT → MSP (CT)` splits at the arrow); a pair of three-letter words is a flight only when both are airports the app knows (`Tow RRC → MTC` is a drive), a flight word or airline number always is; the same rule in `tools/fill-rules.json` and `rmp.py` (`is_transport_text`, `flight_ends`). Each end's **zone basis** is a zone written for it, a known airport named for it, or the booking's linked venue; a flight whose arrival has none (`DL 3911 MSP 13:10 (CT), arrival ABE 15:30`, with or without a separator) has an unknown arrival: `?` everywhere, no calendar time, a `check` warning. Each clock is read on its own plan day (a Friday pickup returned on Monday reads its return on Monday), on the chief's cards too. A call written as one instant in several zones (`20:30 ET / 18:30 MT / 17:30 PT`) timed with one of those clocks is in that clock's zone; timed with none of them it is a **clock conflict**: ⚠ on every surface, the diagnostic in the row's editor, the day sheet and `rmp check`, and an all-day event with no alarm time in the feed until the time or the text is fixed. A zone bound to the clock (`18:00 ET`, `(ET)`) decides a row; one only mentioned in prose does not hide that its people are in two zones. `rmp check` warns about a flight whose departure or arrival names no zone or airport the app knows (the airport table is the same as `rally.ts`; `UIN` is not in it).
- Fuel figures may be metric: `Tank (L): 60`, `Stage L/100km: 47`, `Jug (L): 20`, and `km` / `L` on Fuel lines (`Stage: SS1, 22.9 km`, `Fuel: RZ 1, splash 20 L`). The Fuel page takes `40 L` or `26 L/100km` in its fields and saves them under the metric key. Unknown units are listed as not understood, never guessed (on the Fuel page they block Save); the printout says the plan is incomplete, and flags Car-note totals that disagree with the schedule.
- A supps refuel rule goes in the Car note: `Max stage km between refuels: 45` (or `Max stage miles between refuels: 28`); the plan flags any stretch with more stage distance than that before the next refuel.
- Fuel note extras: a distance you had to estimate is marked `~` (`Transit: HQ → SS1, ~14 km`) and counted on the plan; a `# Source: …` line prints with it; a refuel the supps require at a place not known yet is `Fuel: Leg B refuel, unknown` (listed and flagged, no fuel counted).
- Checklists: `Every service: Wheel nuts; Brake fluid; Tire pressures` in Add list makes the whole list at once.

## Tests

- `tools/smoke.sh IMAGE`: boots the image with throwaway volumes and checks branding, the agent path (import, two branches with people intact, fill idempotent), overnight order, share link, calendar feed, the print and fuel routes and car 262's fuel plan.
- `node --experimental-strip-types tools/test_fuel.mts`: unit checks of the fuel calculator (no dependencies).
- `rmp check TRIP --fix` also moves a day note kept in TREK's own day field (plans imported before field test 3) into editable note rows.
- `python3 tools/test_fill.py`: offline checks of `fill` (check-out and breakfast before departures, meals on the road, towing per people and across days, idempotency), `check`'s booking warnings (per-end flight zones, typed endpoints, travelers) and the zone rule's Python mirror.
- `cd server && npx vitest run tests/unit/rmp/`: the routing proxy's OSRM ↔ Valhalla translation and service (fixture answers, no live router).
- `tools/shots.py`: desktop and phone screenshots plus the printout PDF at desktop and phone width, for the visual pass; fails if app chrome (the phone bottom bar) shows on the printout or the fuel page.
- CI (`.forgejo/workflows/ci.yml`) runs prepare → typecheck → build → smoke, by manual dispatch only (runner starts go through Infra admission).

## Deploying

`deploy/` holds the compose file, `env.example`, the backup/restore scripts and timer, and `rmp-firewall.sh`/`.service` (only NPM may reach port 3000, because `TRUST_PROXY=1` trusts forwarded addresses). `RMP_ROUTER_URL` (optional, in `.env`) names a Valhalla server of our own (planned: VM 454, `http://10.33.0.71:8002`, unverified); with it set the server routes for the planner and the CLI through `/api/rmp/osrm` (`server/src/rmp/router/`: OSRM-shaped questions translated to Valhalla `/route` with `format: osrm`, signed-in users only, 120 questions a minute per user, answers kept 15 minutes, 10 s timeout; a router that is down answers 503/504 and the chips say so). Unset, the browser and `rmp.py` ask the public OSRM hosts as before. `FLIGHT_LIVE_ENABLED=false` (compose) keeps TREK's live flight status off: with Flight bookings it would poll public ADS-B feeds (api.adsb.lol, adsb.fi) by callsign, an outside call the owner has not decided on, the same stance as `TREK_SERVICES=off`. The runbook (first boot, upgrades, restore test) is in Fleet `services/rmp/README.md`.
