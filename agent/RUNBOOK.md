# Agent runbook: notice board → event plan → car plans

Target: an event plan in RMP within about 30 minutes of agent time, including review.

## 1. Collect the notice board (read only)

- Event documents live in the RRC tree on Lighthouse (RadixRacing `docs/files.md`): supplementary regulations ("supps"), bulletins, itinerary, stage maps, the previous year's movement plan in `Movement Plans/`.
- New downloads go to `_Inbox/` or a dated `_Imports/` folder, never into Daniel's working folders.
- Last year's RRC movement plan for the same event is the best template for crew-side rows (wake, meals, load-up, travel).

## 2. Write `plan.json` (see `plan.schema.json`, example `examples/snodrift2026-event.json`)

- `event.title`: `"<Event> <year> · Event plan"`. Car plans are branched from it later.
- `venues`: every place a row happens, with `type` from the schema enum, an address and **lat/lng** (geocode the address and check it on a map; supps often give coordinates or a plus code). Add local resources near service and lodging (Fuel, Parts, Tires, Grocery, Medical, Food) with hours and **public** phone numbers.
- `people`: roles, not private details (`Crew Chief`, `Crew 2`, `Driver (client)`). `groups` name sets such as `All Team`, `RRC`, `Drivers`.
- `rows`: one per line of the official itinerary (registration, recce, tech, parc, FCO/FCI, service in/out, awards), plus crew rows you can read from the documents. Times are 24 h `HH:MM`; anything after midnight stays on the evening's date with its real clock time (`00:45`). `venue: null` for things without a place (Breakfast, FCO Leg 1). Put the document reference in `source` (`"Supps p.4"`).
- Stage venues (`type: "Stage/recce"`): give each a `track` when you can, so the map draws the stage itself instead of a road route between its ends. Use the organiser's GPX/KML (`{"file": "ss1.gpx"}`, next to the plan) when the board publishes one; otherwise trace it from the stage map's road names as start, via points and finish (`{"via": [[lat, lng], …]}`, routed along the roads), with a `source`. Check the length `rmp track … --dry-run` prints against the itinerary's stage miles. Later: `rmp track <trip> "<venue>" --file|--via|--clear`, or **Stage track** in the venue's place sheet.
- A place-less row's `who` becomes the row's own people (the **Who it's for** picker in the app), not a tag in its text.
- `bookings`: known lodging only. Confirmation numbers and door codes come from the booking, never invented.
- `checklists`: start from the previous event's lists.
- `notes`:
  - `Contacts`: `Role: where to find it`, no personal phone numbers in files that go to Git.
  - `Car` in the **event** plan holds event distances (stage and transit, in the documents' unit) and the team's `Reserve %`. Leave the car's own figures (tank, stage and transit consumption) out: they are not in the event documents, and the plan carries no placeholders. `rmp branch` sets the car number; the crew chief enters the car's figures on the **Fuel** page from the client's car sheet. A Canadian or European event can say `Units: metric` (or simply use L and km keys): the Fuel page, printout and share page then lead with km and L.
  - `Fuel`: when the public board has no section table (it is in the team packet), measure the transits on the map, mark them `~` and add a `# Source: …` line; a required refuel whose place you don't know yet is `Fuel: <leg> refuel, unknown`.
- `Fuel`: the itinerary's stages and road sections in running order with their miles (`Stage: SS1 name, 11.8`, `Transit: from → to, 14.2`), plus a `Fuel: place` line at each service or refuel the supps allow (`, splash 5` for a fixed amount at a remote refuel). Copy the distances from the supps itinerary table; do not estimate them. Car plans inherit it.
- Leave out what you cannot source. Do not invent times.

`python3 tools/rmp.py validate plan.json` must pass.

## 3. Review (required)

A person (Daniel, Liz or the crew chief) reads the JSON or a diff against last year's plan, with the `source` fields, before import. Store the reviewed JSON in the RRC tree under `_Agent/rmp/<event>/` (not in Git when it holds real names or bookings).

## 4. Import, branch, fill, share

```sh
rmp.py import plan.json
rmp.py branch "<Event> <year> · Event plan" --car 262 --owner <chief e-mail>   # once per car
rmp.py shift "<Event> <year> · Car 262" 2027-01-24 10 --from 10:30 --match '\b(MTC|TC|ATC|SS) ?[0-9]' --dry-run   # car 262 starts 10 min after the first car: read the list
rmp.py shift "<Event> <year> · Car 262" 2027-01-24 10 --from 10:30 --match '\b(MTC|TC|ATC|SS) ?[0-9]'             # then apply it
rmp.py fill "<Event> <year> · Car 262" --side-trips         # first fill: ⚙ rows, side trips off the route
rmp.py fill "<Event> <year> · Car 262"                      # later fills: ⚙ rows only; the chief's route choices stay
rmp.py share "<Event> <year> · Car 262" [--brief]           # link + calendar feed; --brief: contacts, fuel, people per row
```

`fill` replaces only rows that still start with ⚙ and changes nothing if any drive-time lookup fails (retry later or `--allow-partial`). A crew member who edits an assumption row and wants to keep it removes the ⚙; a later `fill` then leaves it alone. Drive legs are added only between stops whose people are named and overlap, and not where the plan already states a departure.

The crew chief must **own** their car plan: guest names, the share link, the calendar feed and trip details are owner-only. Give them an account first (Admin → Users → Invite links, "Add to trip"), then `--owner` on `branch`, or `rmp handover TRIP EMAIL` afterwards. Admins keep admin rights; the agent account stays a member. The handover merges the crew chief's guest into their account: the guest named like the account ("Morgan Tervo · Crew chief" for "Morgan Tervo"), or the event plan's "Crew Chief" role guest. Its rows, bookings and tasks move to the account and the guest goes, so the plan lists the chief once and "Only my rows" finds them. A plan handed over before this existed: the chief (or anyone with their login as owner) runs `rmp merge-guest TRIP` once. `rmp shift` moves only the car's own controls: start with `--dry-run`, use `--from` (the car's first control) and a pattern anchored on control numbers, so rows that are the same for every car (parc exposé opens, the drivers' meeting, crew at service) stay put. It refuses a shift that would carry a row across 04:00 into another rally day.

Then open the car plan, set crew names on the guests (Trip settings → people), adjust car-specific rows, enter the car's tank and MPG on the **Fuel** page (Save figures to Car note), and print a draft (`Print plan`, revision `REV 01-01`).

## Login and limits

- Account: Vaultwarden **Fleet: RMP admin (agent)** (`fleet-secret get 'Fleet: RMP admin (agent)'`). The CLI caches one session per host under `~/.cache/rmp/sessions` (0600); TREK allows 10 logins per 15 minutes.
- For small edits an MCP client can be added in Admin → MCP (client credentials, scoped); the REST CLI stays the bulk path.
