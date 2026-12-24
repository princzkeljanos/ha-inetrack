# IneTrack for Home Assistant

[![Marketplace custom repository](https://img.shields.io/badge/Marketplace-custom%20repository-41BDF5.svg)](https://hacs.xyz/docs/faq/custom_repositories)
[![Validate](https://github.com/princzkeljanos/ha-inetrack/actions/workflows/validate.yml/badge.svg)](https://github.com/princzkeljanos/ha-inetrack/actions/workflows/validate.yml)

Unofficial Home Assistant integration for [IneTrack](https://inetrack.hu/) GPS trackers.
It puts your vehicles on the Home Assistant map and shows their speed, car battery
voltage, ignition, the distance the tracker has counted and more.

> Not affiliated with Inepex Zrt. / IneTrack. It uses the public
> [IneTrack developer API](https://api.inetrack.com).

## What you get

One device per tracker. This is a car's device page (the street address is hidden):

![Device page of a car in Home Assistant: car battery voltage, heading, ignition, last report, moving, odometer, place and speed under Sensors; tracker state, connection, GSM signal, satellites and tracker battery voltage under Diagnostic; position reports under Activity](docs/images/device-page.png)

The entities:

| Entity | Description |
| --- | --- |
| `device_tracker.<car>` | Position on the map. Zones such as *home* work automatically. Attributes: speed, heading, altitude, place, last report |
| `sensor.<car>_place` | The IneTrack POI the car is at (e.g. *Home*), otherwise the street address |
| `sensor.<car>_speed`, `sensor.<car>_heading` | From the last position report |
| `sensor.<car>_last_report` | When the tracker last reported a position |
| `sensor.<car>_car_battery_voltage` | Vehicle battery / supply voltage (V) |
| `sensor.<car>_odometer`, `sensor.<car>_trip_distance` | Distance counted by the tracker, in total and per trip (km). The tracker does not read the car's own odometer, so the total can differ from the car's |
| `binary_sensor.<car>_ignition` | Ignition on/off (from the tracker's ACC events) |
| `binary_sensor.<car>_moving` | On while a recent report shows more than 3 km/h |
| Diagnostic | Tracker battery voltage, satellites, GSM signal, server connection |
| Disabled by default | Altitude, GPS accuracy, street address, and every other raw value the tracker sends (digital inputs, sleep mode, …) |

Which sensors appear depends on what your tracker model sends; they are created when a
value is first seen. Values that identify the SIM card are never read into Home Assistant.

Each car also appears on the Home Assistant map (the map is blurred in this screenshot):

![A car on the Home Assistant map, with its card showing that it is away and when it last changed](docs/images/map.png)

On a dashboard, standard tile cards are enough to show where each car is, its ignition and its
battery voltage (the addresses are hidden in this screenshot):

![Dashboard tile cards for two cars: one away and one at home, each with ignition off and its battery voltage](docs/images/dashboard-cards.png)

While a car is being driven, its position is updated every 15 seconds (see
[Options](#options)), so it moves smoothly on the map.

## Trip history

The integration adds an **IneTrack** page to the sidebar. It shows the route and the trip
statistics of a day, week, month or year, like the history view of the IneTrack web app:

- **Day | Week | Month | Year** with **‹ ›** and **Today**, quick presets (yesterday, last
  week, last 30 days, …) and a custom date range
- Distance, driving and stopped time, number of drives and stops, average and top speed
- The route colored by speed on Home Assistant's own map, with numbered stops. Hover over
  the route to see the time, speed, altitude and heading at that point
- **Journal**: every drive of each day (start, duration, average and top speed, distance)
  and every stop (start, duration, place). Click one to highlight it on the map and in the
  charts, or click the route or a stop on the map to find it in the journal
- A speed (or altitude) chart above a moving/stopped timeline with ignition on/off marks, and
  a distance bar per day (per month in the year view)

The numbers come from IneTrack's own journal, so they match the IneTrack apps. A period that
includes today updates itself every minute. A long period is read week by week and cached:
the first look at a whole year takes a few seconds, then it opens instantly.

### Dashboard card

The same view is available as a dashboard card. It is in the card picker (search for
*IneTrack*) with a visual editor, or in YAML:

```yaml
type: custom:inetrack-history-card
entity: device_tracker.mazda6
period: week   # opens on: day (default), week, month or year
height: 420    # map height in pixels
# entities:    # trackers to switch between in the card
#   - device_tracker.mazda3
#   - device_tracker.mazda6
# show_journal: false
# show_chart: false
# color_by_speed: false
```

Nothing has to be added under dashboard resources: the integration loads the card itself.

### Trip data in automations: `inetrack.get_trips`

The action returns the statistics, the days and every drive and stop of a period (and,
unless turned off, the route and the events). Try it in **Developer tools > Actions**.

```yaml
automation:
  - alias: "Daily driving summary"
    triggers:
      - trigger: time
        at: "21:00:00"
    actions:
      - action: inetrack.get_trips
        data:
          entity_id: device_tracker.mazda6
          period: today
          include_route: false
          include_events: false
        response_variable: trips
      - action: notify.notify
        data:
          message: >
            Mazda6 today: {{ trips.stats.distance_km }} km,
            {{ (trips.stats.drive_s / 60) | round }} min driving,
            {{ trips.stats.drives }} drives.
```

`period` is one of `today`, `yesterday`, `this_week`, `last_week`, `this_month`,
`last_month`, `this_year`, `last_year`, `last_7_days` and `last_30_days`; or give `start` and
`end` instead (at most 366 days). Distances are in km, speeds in km/h, durations in seconds
and times in epoch milliseconds.

## Installation

### Marketplace (Home Assistant 2026.11+) or HACS

1. Open **Settings > Marketplace** (on older versions: **HACS**), then the **⋮** menu >
   **Custom repositories**.
2. Repository `https://github.com/princzkeljanos/ha-inetrack`, type **Integration**, **Add**.
3. Open **IneTrack** in the list, click **Download**, then restart Home Assistant.

### Manual

Copy `custom_components/inetrack` into the `custom_components` folder of your Home Assistant
configuration and restart.

## Configuration

You need an **API key** and the **IDs of your trackers** (the IneTrack API does not list
trackers, so you enter them once):

1. In IneTrack (<https://app.inetrack.com>) open **Settings > Security** and click
   **Generate new API key**. Generating a new key disables the previous one.
2. Click each car in IneTrack and copy the address from the browser. It looks like
   `https://app.inetrack.com/#home/devices?...route?trackerId=100001&realtime=y`;
   the number after `trackerId=` is the tracker ID.
3. In Home Assistant: **Settings > Devices & services > Add integration > IneTrack**.
   Paste the API key and the links (or just the IDs), one per line.
4. Give each tracker a name. This becomes the device name, e.g. `Mazda6` →
   `device_tracker.mazda6`.

Each tracker becomes a device under the IneTrack hub:

![The IneTrack integration page in Home Assistant: one hub with two cars, Mazda3 and Mazda6, as devices](docs/images/integration-page.png)

### Options

**Settings > Devices & services > IneTrack > Configure**:

| Option | Default | Description |
| --- | --- | --- |
| Trackers | | Add or remove trackers (removing one removes its device) |
| Update interval | 60 s | How often IneTrack is polled while the cars are parked (30 - 3600 s) |
| Update interval while driving | 15 s | Used while a car's ignition is on or it is moving, and for 3 minutes after (10 - 300 s). Set it equal to the update interval to turn faster updates off |
| Address lookup | on | Resolve the street address of the position |
| Tracker data | on | Read voltage, odometer and the other values the tracker sends |

If the API key is regenerated or disabled, Home Assistant shows a re-authentication
notice where you paste the new key.

## Example automations

```yaml
automation:
  - alias: "Car moved at night"
    triggers:
      - trigger: state
        entity_id: device_tracker.mazda6
        from: home
    conditions:
      - condition: time
        after: "23:00:00"
        before: "05:00:00"
    actions:
      - action: notify.notify
        data:
          message: "Mazda6 left home: {{ states('sensor.mazda6_place') }}"

  - alias: "Car battery low"
    triggers:
      - trigger: numeric_state
        entity_id: sensor.mazda6_car_battery_voltage
        below: 11.8
        for: "00:30:00"
    conditions:
      - condition: state
        entity_id: binary_sensor.mazda6_ignition
        state: "off"
    actions:
      - action: notify.notify
        data:
          message: "Mazda6 battery is at {{ states('sensor.mazda6_car_battery_voltage') }} V"
```

## Troubleshooting

- **"IneTrack refused the request"** during setup: the key is wrong or disabled, or a
  tracker ID belongs to another account.
- **Download diagnostics** (device page > ⋮) gives the raw API data with the key,
  coordinates and addresses removed. Attach it to issues.
- Debug logging:

  ```yaml
  logger:
    logs:
      custom_components.inetrack: debug
  ```

## Contributing

Pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup,
[docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) for the publishing workflow, and
[docs/BRANCHING.md](docs/BRANCHING.md) for the branch policy. Report security problems
privately per [SECURITY.md](SECURITY.md).

- `custom_components/inetrack/api.py` is a standalone async client for the IneTrack API
  (no Home Assistant imports). API schema: <https://api.inetrack.com/apischema>.
- `custom_components/inetrack/static/inetrack-history.js` is the trip history page and card:
  plain JavaScript web components, no build step. It draws on Home Assistant's `<ha-map>`,
  which uses MapLibre (Home Assistant 2026.12 and later) or Leaflet (older versions, no
  WebGL). `trips.py` prepares its data.
- `python scripts/probe_api.py <tracker IDs>` shows what the API returns for your account
  (redacted, written to the git-ignored `probe-output.json`); add `--trips` for a summary of
  the last 7 days of trips.
- Tests: install as described in [CONTRIBUTING.md](CONTRIBUTING.md#development-setup), then
  run `pytest` (Python 3.14).

### IneTrack API notes

[docs/INETRACK_API.md](docs/INETRACK_API.md) documents how the IneTrack API behaves and the
known issues the integration works around.

## Support

This is a free, unofficial project maintained in my spare time. If it saved you some
and you'd like to say thanks, you can send a tip via Revolut — entirely optional, and
never required to use the integration.

<a href="https://revolut.me/princzkel">
  <img src="docs/images/revolut-qr.png" alt="Revolut payment QR code for @princzkel" width="180" align="left" hspace="16" vspace="4">
</a>

**[revolut.me/princzkel](https://revolut.me/princzkel)**

Scan the QR code, or follow the link, to send a tip on Revolut — you can pay even if you
are not on Revolut yourself. Thank you! 🙏

<br clear="left">

## License

MIT
