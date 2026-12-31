# Crew-chief field test (repeatable)

An agent plays a Radix Racing Collective crew chief and plans one real, recently finished rally in RMP from start to finish: notice board → event plan → car plan → printout, share link, calendar feed and phone. Its evidence goes to The Panel, which reviews RMP's patching of TREK. Run it after any large change, and again after a Panel round when the coordinator asks.

The coordinator (the builder agent) starts the instance and the run. The field tester is the user: it never changes RMP's code, docs or tools.

## 1. Coordinator: start a run

1. Pick the image: the deployed one (`/opt/rmp/deploy/.env`) for a first run, or the Panel candidate for a re-run.
2. On VM 453, from a checkout of this repo: `tools/fieldtest-instance.sh up rmp:5.2.2-<sha> [PORT]`. It starts an empty instance with production's settings (`TREK_SERVICES=off`, plugins off, English) and an admin `rmp-agent@fieldtest.local`, and runs `rmp bootstrap`. The password file is on VM 453; copy it to the run's `state/` folder (0600).
3. Tunnel it to Shipyard: `ssh -fN -L PORT:127.0.0.1:PORT rmp`.
4. Make the evidence folder: `~/.local/share/fleet-work/rmp-panel/fieldtest-<n>/` with `state/` (0700). Not in Git.
5. Start the tester with this file, the instance URL, the evidence folder and the **events already used** (table in section 6).
6. When the Panel is done with the evidence: `tools/fieldtest-instance.sh down PORT`, close the tunnel, and add the run to section 6.

Production (`https://rmp.home.unglenieks.com`) is not used for field tests: runs repeat, and test plans would pile up next to real ones.

## 2. Tester: the event

- A stage rally that **finished within the last six weeks** and is **not in section 6**. ARA, CARS, NASA Rally Sport, a regional series or a club rally all count, as long as it has a public notice board: supplementary regulations, bulletins, itinerary, service and parc locations, entry list.
- One competitor off the **real entry list** is the client: car number, driver and co-driver.
- Download the documents into `_Imports/<today>-rmp-fieldtest-<event>/` in the RRC tree (Oceanus `/mnt/pve/Home/RRC`, over `ssh oceanus-admin`). That folder and `_Agent/rmp/<event>/` are the only places you may write in the tree.

## 3. Tester: the plan

Read first: RadixRacing `AGENTS.md`, `docs/operations.md` and `docs/business.md`; this repo's `README.md`, `agent/RUNBOOK.md` and `agent/plan.schema.json`. A real RRC movement plan is under `Movement Plans/` in the RRC tree (read only).

- **From the documents:** the schedule, venues, stage names and distances, service and parc locations and times. Cite the page in `source`.
- **Invented, believable:** the crew (chief, 2–4 crew, the client's driver and co-driver), home towns, the shop, the tow vehicle and trailer, lodging with check-in times and confirmation numbers, the tow route, meal stops, the car's tank and stage/transit consumption, contacts with plausible phone numbers.
- **No placeholder text anywhere:** no "(per car)", "TBD", or example checklists. Write real pre-event, every-service, post-event and trailer-load checklists the way an experienced rally crew would, and real fuel stops on the transits.
- Store the reviewed plan JSON in `_Agent/rmp/<event>/`, not in Git.

## 4. Tester: the fixed scenario

Run every step, in this order, so runs compare. Number the screenshots by step (`S07-02-fuel-whatif.png`).

| Step | As | What |
| --- | --- | --- |
| S01 | agent (CLI) | `validate`, `import` the event plan |
| S02 | admin (web) | Admin → Users → Invite link for the crew chief; register through it with an invented name and an `@fieldtest.local` address; password in `state/` (0600) |
| S03 | agent (CLI) | `branch --car N --owner <chief>`, then `fill` |
| S04 | chief (web) | Name the people (Trip settings), put them on rows, place-less rows included (**Who it's for**); fix every ⚙ assumption row |
| S05 | chief | Add the bookings (lodging, flights or ferries if any, rental, entry/permits) with people and confirmation numbers; check each lands on the right day |
| S06 | chief | Crew Book → Contacts, Car and Fuel. Verify call links, enter figures, save the car and select two services with the whole plan visible. |
| S07 | chief | Copy only one car figure from an archived plan. Verify units and untouched details, discard, then save a valid change. Check the selected stop, print and crew brief agree. |
| S08 | chief | Checklists: pre-event, every service, post-event, trailer load |
| S09 | chief | Map: overview and each rally day's route. Give the stages their tracks (the organiser's GPX/KML in **Stage track**, or `rmp track --via` from the stage map's roads) and check them against the stage maps and the itinerary's distances |
| S10 | chief | `Print plan`, revision `REV 01-01`, to a Letter PDF; also at phone width |
| S11 | chief | Share link; open it signed out, desktop and phone |
| S12 | chief | Calendar feed: fetch the .ics and check every timed row, booking and zone against the plan |
| S13 | chief | Phone 390×844. Dashboard, today, row edit, booking and Crew Book. Finish an invalid Car or Fuel draft, resize, save and reopen. Confirm Fuel previews the whole plan and Car keeps just its figures. |
| S14 | agent (CLI) | `check` and `fill` again: nothing should change that the chief fixed |
| S15 | anyone | Look for TREK leftovers on every screen you used: wording, placeholders, empty states, icons, defaults, settings, menus, e-mails, the share page, the feed |

Browser: Playwright + Chromium (`uv run --offline --with playwright python …`), dark scheme, desktop 1440×900 and phone 390×844 (`is_mobile`, `has_touch`). Record **short videos** (`record_video_dir`, 10–60 s, webm) of S04, S07, S09, S10 and S11 on the phone.

## 5. Tester: what to hand back

Evidence folder (`fieldtest-<n>/`): `shots/`, `videos/`, `print/` (PDFs), `ics/`, `plan/` (JSON, CLI output), `notes/` (page text, console log), and `FIELD-LOG.md`:

- One entry per finding: **step**, screenshot or video file, what you tried as a crew chief, what happened, why it matters at a real event, severity (S1 blocks the event, S2 wrong data or a real workaround, S3 friction, S4 taste).
- Sections: **Bugs** · **Friction** · **TREK leftovers** · **Missing** · **Printout / fuel / map** · **Works well**.
- At the end, a **scorecard**: the Panel's eight categories (Crew-chief workflow · Data correctness · Rally fit and TREK leftovers · Printout · Fuel · Map · Phone and share page · Maintainability: "not assessed" for a user) scored 1–10 from your experience, one line each.

Reply with the event and client (document links), the trip ids, the chief's e-mail (never the password), the evidence listing with the videos named, and the top 10 findings in one line each.

## Limits

- Use only the field-test instance you are given. Never production.
- TREK allows 10 logins per 15 minutes per address: reuse browser storage state; the CLI caches its session.
- Hosted place search and the public OSRM router have daily allowances: no bulk queries or loops.
- No heavy work on Shipyard (no docker, builds or prune). Never put secrets, private details or the downloaded documents in Git.
- Don't change RMP, Fleet or the RadixRacing repo. Don't start subagents.
- Aim for the depth of a real event plan: about 2–4 hours.

## 6. Runs

| Run | Date | Event | Client | Image | Panel |
| --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-05 | Big White Winter Rally 2026 (CARS/NARC, BC) | car 901 | before `e2c329f`, on production | PR #4, 3 rounds |
| 2 | 2026-12-05 | Rally of the Tall Pines 2026 (CARS/NARC, Bancroft ON) | car 990 | `f3ac481` | PR #5 (FT2) |
| 3 | 2026-12-05 | Show-Me Rally 2026 (ARA Central Regional, Potosi MO) | car 717 | `4cdac08` | PR #5 (FT2), rounds 3–5 |

## Saved routes and crew links

Open the overview and a day as an editor. Check a split path, flight break, side trip, return to service and stage track. After saving roads, reload on another device and check that unchanged drives appear without dashed substitutes or directions requests. Retime a call without moving it, then move one venue. Verify that only affected driving legs need new directions. Force an unavailable leg in an isolated test and check its estimate is labeled.

Open the signed-out Map on phone and desktop. Verify the selected day matches Plan, the map remains usable without a login and no directions requests leave the browser. Turn map sharing off on the disposable fixture and verify neither the tab nor the geometry is returned. Check Crew brief permission separately.
