/*
 * IneTrack trip history for Home Assistant: a dashboard card and a sidebar panel.
 * https://github.com/princzkeljanos/ha-inetrack
 *
 * Plain JavaScript (no build step). The map is Home Assistant's own <ha-map>
 * element (the one HA's map card uses); its Leaflet instance draws the route,
 * stops and hover tooltips. Data comes from the inetrack.get_trips action.
 */

const VERSION = "0.2.0b1";
const DOMAIN = "inetrack";
const MAX_POINTS = 3000;
const DETAIL_POINTS = 6000;
const LIVE_CACHE_MS = 60_000;
const FINAL_AFTER_MS = 2 * 3600_000;
const NARROW_WIDTH = 760;
const COLLAPSE_DAYS_OVER = 31;
const MONTH_BARS_OVER = 62;

// Speed bands (km/h) for the route colors and the legend.
const BANDS = [
  { max: 30, color: "#43a047" },
  { max: 60, color: "#9ccc65" },
  { max: 90, color: "#fdd835" },
  { max: 120, color: "#fb8c00" },
  { max: Infinity, color: "#e53935" },
];
const ROUTE_COLOR = "#b71c1c";
const STOP_COLOR = "#1565c0";
const SELECT_COLOR = "#ff6f00";
const MOVING_COLOR = "#43a047";
const STOPPED_COLOR = "#e57373";

const STRINGS = {
  en: {
    day: "Day", week: "Week", month: "Month", year: "Year", custom: "Custom",
    today: "Today", previous: "Previous period", next: "Next period",
    presets: "Quick select", preset_today: "Today", preset_yesterday: "Yesterday",
    preset_this_week: "This week", preset_last_week: "Last week",
    preset_this_month: "This month", preset_last_month: "Last month",
    preset_last_7_days: "Last 7 days", preset_last_30_days: "Last 30 days",
    preset_this_year: "This year", preset_custom: "Custom range…",
    from: "From", to: "To", apply: "Apply",
    journal: "Journal", events: "Events",
    distance: "Distance", driving: "Driving", stopped: "Stopped", drives: "Drives",
    stops: "Stops", avg_speed: "Avg speed", max_speed: "Max speed", days: "Days",
    longest_drive: "Longest drive", avg_drive: "Average drive",
    first_departure: "First departure", last_arrival: "Last arrival",
    driving_days: "Driving days",
    speed: "Speed", altitude: "Altitude", moving: "Moving", no_data: "No data",
    waiting: "waiting", drive_n: "Drive {n}", stop_n: "Stop {n}", stops_n: "{n} stops",
    continues_before: "Continues from before (full length {d})",
    continues_after: "Continues after (full length {d})",
    estimated: "estimated, no reports", ongoing: "still going on",
    loading: "Loading trips…", no_trips: "No drives in this period.",
    only_driving_days: "Only the days with drives are listed. Click a day to open it.",
    no_events: "No events in this period.", error: "Could not load the trips: {e}",
    map_unavailable: "The Home Assistant map could not be loaded, so the route cannot be shown.",
    tracker: "Tracker", no_trackers: "No IneTrack trackers found. Set up the IneTrack integration first.",
    into_drive: "{d} into drive {n}",
    ev_ACC_On: "Ignition on", ev_ACC_Off: "Ignition off", ev_connected: "Connected",
    ev_disconnected: "Disconnected", ev_trackerKicked: "Disconnected",
    show_day: "Open this day", show_month: "Open this month",
    card_name: "IneTrack trips",
    card_description: "Route, trips and statistics of an IneTrack tracker for a day, week, month or year.",
    ed_entity: "Tracker", ed_entities: "Trackers to switch between (optional)",
    ed_period: "Default period", ed_height: "Map height", ed_show_journal: "Show the journal",
    ed_show_chart: "Show the charts", ed_color_by_speed: "Color the route by speed",
  },
  hu: {
    day: "Nap", week: "Hét", month: "Hónap", year: "Év", custom: "Egyéni",
    today: "Ma", previous: "Előző időszak", next: "Következő időszak",
    presets: "Gyors választás", preset_today: "Ma", preset_yesterday: "Tegnap",
    preset_this_week: "Ez a hét", preset_last_week: "Múlt hét",
    preset_this_month: "Ez a hónap", preset_last_month: "Múlt hónap",
    preset_last_7_days: "Utolsó 7 nap", preset_last_30_days: "Utolsó 30 nap",
    preset_this_year: "Idei év", preset_custom: "Egyéni időszak…",
    from: "Ettől", to: "Eddig", apply: "Alkalmaz",
    journal: "Napló", events: "Események",
    distance: "Távolság", driving: "Vezetés", stopped: "Állás", drives: "Utak",
    stops: "Megállások", avg_speed: "Átlagsebesség", max_speed: "Max. sebesség",
    days: "Napok", longest_drive: "Leghosszabb út", avg_drive: "Átlagos út",
    first_departure: "Első indulás", last_arrival: "Utolsó érkezés",
    driving_days: "Vezetéses napok",
    speed: "Sebesség", altitude: "Magasság", moving: "Mozgás", no_data: "Nincs adat",
    waiting: "várakozás", drive_n: "{n}. út", stop_n: "{n}. megálló", stops_n: "{n} megálló",
    continues_before: "Korábban kezdődött (teljes hossz {d})",
    continues_after: "Később folytatódik (teljes hossz {d})",
    estimated: "becsült, nincs jelentés", ongoing: "még tart",
    loading: "Utak betöltése…", no_trips: "Ebben az időszakban nem volt út.",
    only_driving_days: "Csak az utazással töltött napok látszanak. Kattints egy napra a kinyitásához.",
    no_events: "Ebben az időszakban nem volt esemény.",
    error: "Nem sikerült betölteni az utakat: {e}",
    map_unavailable: "A Home Assistant térképe nem tölthető be, ezért az útvonal nem jeleníthető meg.",
    tracker: "Tracker", no_trackers: "Nincs IneTrack tracker. Előbb állítsd be az IneTrack integrációt.",
    into_drive: "{d} a(z) {n}. út elejétől",
    ev_ACC_On: "Gyújtás be", ev_ACC_Off: "Gyújtás ki", ev_connected: "Csatlakozott",
    ev_disconnected: "Lecsatlakozott", ev_trackerKicked: "Lecsatlakozott",
    show_day: "Nap megnyitása", show_month: "Hónap megnyitása",
    card_name: "IneTrack utak",
    card_description: "Egy IneTrack tracker útvonala, útjai és statisztikái egy napra, hétre, hónapra vagy évre.",
    ed_entity: "Tracker", ed_entities: "Választható trackerek (opcionális)",
    ed_period: "Alapértelmezett időszak", ed_height: "Térkép magassága",
    ed_show_journal: "Napló megjelenítése", ed_show_chart: "Grafikonok megjelenítése",
    ed_color_by_speed: "Útvonal színezése sebesség szerint",
  },
};

// --- Small helpers ------------------------------------------------------------------

function lang(hass) {
  const code = (hass?.locale?.language || hass?.language || "en").split("-")[0];
  return STRINGS[code] ? code : "en";
}

function tr(hass, key, vars) {
  let text = STRINGS[lang(hass)][key] ?? STRINGS.en[key] ?? key;
  for (const [name, value] of Object.entries(vars || {})) text = text.replace(`{${name}}`, value);
  return text;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bandOf(kmh) {
  const speed = kmh ?? 0;
  return BANDS.findIndex((band) => speed < band.max);
}

// --- Time zones (period boundaries follow Home Assistant's time zone) ------------------

const formatters = new Map();
function dtf(locale, timeZone, options) {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(locale, { timeZone, ...options }));
  return formatters.get(key);
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function wallClock(ms, tz) {
  const parts = {};
  for (const { type, value } of dtf("en-US", tz, {
    hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", weekday: "short",
  }).formatToParts(new Date(ms))) parts[type] = value;
  return {
    y: +parts.year, m: +parts.month, d: +parts.day, h: +parts.hour % 24,
    mi: +parts.minute, s: +parts.second, wd: WEEKDAYS.indexOf(parts.weekday),
  };
}

function offsetAt(ms, tz) {
  const p = wallClock(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** UTC milliseconds of local midnight of a date ({y, m, d}; overflow allowed). */
function midnight(date, tz) {
  const guess = Date.UTC(date.y, date.m - 1, date.d);
  const first = guess - offsetAt(guess, tz);
  return guess - offsetAt(first, tz);
}

function addDays(date, days) {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function weekday(date) {
  return (new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay() + 6) % 7;
}

function dateOf(ms, tz) {
  const p = wallClock(ms, tz);
  return { y: p.y, m: p.m, d: p.d };
}

function sameDate(a, b) {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

function isoDate(date) {
  return `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
}

function parseIsoDate(text) {
  const [y, m, d] = text.split("-").map(Number);
  return y && m && d ? { y, m, d } : null;
}

function daysBetween(a, b) {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000);
}

/** [start, end) of a period in UTC ms, plus its first and (exclusive) last date. */
function periodRange(period, tz) {
  const a = period.anchor;
  let first;
  let last;
  if (period.unit === "day") {
    first = a;
    last = addDays(a, 1);
  } else if (period.unit === "week") {
    first = addDays(a, -weekday(a));
    last = addDays(first, 7);
  } else if (period.unit === "month") {
    first = { y: a.y, m: a.m, d: 1 };
    last = a.m === 12 ? { y: a.y + 1, m: 1, d: 1 } : { y: a.y, m: a.m + 1, d: 1 };
  } else if (period.unit === "year") {
    first = { y: a.y, m: 1, d: 1 };
    last = { y: a.y + 1, m: 1, d: 1 };
  } else {
    first = period.start;
    last = addDays(period.end, 1);
  }
  return { start: midnight(first, tz), end: midnight(last, tz), first, last };
}

function shiftPeriod(period, direction) {
  const a = period.anchor;
  switch (period.unit) {
    case "day":
      return { ...period, anchor: addDays(a, direction) };
    case "week":
      return { ...period, anchor: addDays(a, 7 * direction) };
    case "month": {
      let m = a.m + direction;
      let y = a.y;
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
      return { ...period, anchor: { y, m, d: 1 } };
    }
    case "year":
      return { ...period, anchor: { y: a.y + direction, m: 1, d: 1 } };
    default: {
      const length = daysBetween(period.start, period.end) + 1;
      return { ...period, start: addDays(period.start, length * direction), end: addDays(period.end, length * direction) };
    }
  }
}

function presetPeriod(name, today) {
  switch (name) {
    case "today": return { unit: "day", anchor: today };
    case "yesterday": return { unit: "day", anchor: addDays(today, -1) };
    case "this_week": return { unit: "week", anchor: today };
    case "last_week": return { unit: "week", anchor: addDays(today, -7) };
    case "this_month": return { unit: "month", anchor: { ...today, d: 1 } };
    case "last_month": return { unit: "month", anchor: today.m === 1 ? { y: today.y - 1, m: 12, d: 1 } : { y: today.y, m: today.m - 1, d: 1 } };
    case "last_7_days": return { unit: "custom", anchor: today, start: addDays(today, -6), end: today };
    case "last_30_days": return { unit: "custom", anchor: today, start: addDays(today, -29), end: today };
    case "this_year": return { unit: "year", anchor: { y: today.y, m: 1, d: 1 } };
    default: return null;
  }
}

// --- Formatting ----------------------------------------------------------------------

/** 12-hour clock? Follows the time format in the user's Home Assistant profile. */
function useAmPm(locale) {
  const format = locale?.time_format;
  if (format === "12") return true;
  if (format === "24") return false;
  // "language" or "system": whatever the language (or the browser) uses.
  const test = new Date("January 1, 2023 22:00:00").toLocaleString(format === "system" ? undefined : locale?.language);
  return test.includes("10");
}

/** Locale for numbers, following the number format in the user's profile. */
function numberLocale(locale) {
  switch (locale?.number_format) {
    case "comma_decimal": return ["en-US", "en"];
    case "decimal_comma": return ["de", "es", "it"];
    case "space_comma": return ["fr", "sv", "cs"];
    case "system": return undefined;
    default: return locale?.language;
  }
}

class Fmt {
  constructor(hass) {
    this.hass = hass;
    this.locale = hass?.locale?.language || hass?.language || "en";
    this.tz = hass?.config?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.imperial = hass?.config?.unit_system?.length === "mi";
    this.clock = { hourCycle: useAmPm(hass?.locale || { language: this.locale }) ? "h12" : "h23" };
    this.numberLocale = hass?.locale ? numberLocale(hass.locale) : this.locale;
    this.grouping = hass?.locale?.number_format !== "none";
    this.numbers = new Map();
  }

  num(value, digits) {
    if (!this.numbers.has(digits)) {
      this.numbers.set(digits, new Intl.NumberFormat(this.numberLocale, { maximumFractionDigits: digits, minimumFractionDigits: 0, useGrouping: this.grouping }));
    }
    return this.numbers.get(digits).format(value);
  }

  distance(km) {
    if (km == null) return "–";
    const value = this.imperial ? km * 0.621371 : km;
    const digits = value >= 1000 ? 0 : value >= 100 ? 1 : 2;
    return `${this.num(value, digits)} ${this.imperial ? "mi" : "km"}`;
  }

  speed(kmh, digits = 0) {
    if (kmh == null) return "–";
    return `${this.num(this.imperial ? kmh * 0.621371 : kmh, digits)} ${this.imperial ? "mph" : "km/h"}`;
  }

  altitude(m) {
    if (m == null) return "–";
    return this.imperial ? `${this.num(m * 3.28084, 0)} ft` : `${this.num(m, 0)} m`;
  }

  duration(seconds) {
    if (seconds == null) return "–";
    const minutes = Math.round(seconds / 60);
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    if (d) return `${d}d ${h}h ${m}m`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
  }

  time(ms, seconds = false) {
    return dtf(this.locale, this.tz, { hour: "numeric", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), ...this.clock }).format(new Date(ms));
  }

  dateTime(ms) {
    return dtf(this.locale, this.tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...this.clock }).format(new Date(ms));
  }

  dayTitle(ms) {
    // Long weekday: short ones are single letters in some languages (Hungarian "H").
    return dtf(this.locale, this.tz, { weekday: "long", year: "numeric", month: "short", day: "numeric" }).format(new Date(ms));
  }

  dateLabel(date, options) {
    return dtf(this.locale, "UTC", options).format(new Date(Date.UTC(date.y, date.m - 1, date.d)));
  }

  periodLabel(period, range) {
    switch (period.unit) {
      case "day":
        return this.dateLabel(period.anchor, { weekday: "long", year: "numeric", month: "short", day: "numeric" });
      case "month":
        return this.dateLabel(period.anchor, { year: "numeric", month: "long" });
      case "year":
        return String(period.anchor.y);
      default: {
        const last = addDays(range.last, -1);
        const from = this.dateLabel(range.first, { month: "short", day: "numeric" });
        const to = this.dateLabel(last, { year: "numeric", month: "short", day: "numeric" });
        return `${from} – ${to}`;
      }
    }
  }

  heading(degrees) {
    if (degrees == null) return "";
    const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return names[Math.round(((degrees % 360) + 360) % 360 / 45) % 8];
  }
}

// --- Home Assistant's map element ------------------------------------------------------

let haMapPromise;
/** Make sure <ha-map> is defined: building a map card loads its code. */
function ensureHaMap(hass, entityId) {
  if (customElements.get("ha-map")) return Promise.resolve(true);
  if (!haMapPromise) {
    haMapPromise = (async () => {
      try {
        const helpers = await window.loadCardHelpers?.();
        const card = await helpers?.createCardElement({ type: "map", entities: entityId ? [entityId] : [] });
        if (card) card.hass = hass;
      } catch (err) {
        // The map card may refuse the config; its code is loaded either way.
      }
      return Promise.race([
        customElements.whenDefined("ha-map").then(() => true),
        sleep(15_000).then(() => false),
      ]);
    })();
  }
  return haMapPromise;
}

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

/** A route point a fraction of the way from a to b. */
function between(a, b, fraction) {
  if (!b || fraction <= 0) return a;
  const mix = (x, y) => (x == null || y == null ? (fraction < 0.5 ? x : y) : x + (y - x) * fraction);
  return {
    t: Math.round(mix(a.t, b.t)), lat: mix(a.lat, b.lat), lng: mix(a.lng, b.lng),
    kmh: mix(a.kmh, b.kmh), alt: mix(a.alt, b.alt), hdg: fraction < 0.5 ? a.hdg : b.hdg,
    seg: a.seg, km: mix(a.km, b.km),
  };
}

function niceStep(max, ticks) {
  const raw = max / ticks;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / power;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * power;
}

// --- The history view (shared by the card and the panel) ----------------------------------

const STYLE = `
  :host { display: block; color: var(--primary-text-color); }
  .root { display: flex; flex-direction: column; gap: 8px; height: 100%; box-sizing: border-box; }
  button, select, input { font: inherit; color: inherit; }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
  .seg { display: inline-flex; border: 1px solid var(--divider-color); border-radius: 18px; overflow: hidden; }
  .seg button { border: 0; background: none; padding: 5px 12px; cursor: pointer; }
  .seg button.on { background: var(--primary-color); color: var(--text-primary-color, #fff); }
  .nav { display: inline-flex; align-items: center; gap: 2px; }
  .icon { border: 0; background: none; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
  .icon:hover, .seg button:hover:not(.on), .chip:hover { background: var(--secondary-background-color); }
  .icon[disabled] { opacity: .35; cursor: default; background: none; }
  .label { font-weight: 500; min-width: 9em; text-align: center; }
  .chip { border: 1px solid var(--divider-color); background: none; border-radius: 18px; padding: 5px 12px; cursor: pointer; }
  select { border: 1px solid var(--divider-color); border-radius: 18px; padding: 5px 10px; background: var(--card-background-color, transparent); }
  .range { display: none; align-items: center; gap: 6px; flex-wrap: wrap; }
  .range.on { display: flex; }
  .range input { border: 1px solid var(--divider-color); border-radius: 8px; padding: 4px 6px; background: var(--card-background-color, transparent); }
  .spacer { flex: 1; }
  .stats { display: flex; flex-wrap: wrap; gap: 6px; }
  .tile { flex: 1 1 84px; box-sizing: border-box; border: 1px solid var(--divider-color); border-radius: 10px; padding: 6px 10px; min-width: 0; }
  .root.narrow .tile { padding: 4px 8px; }
  .root.narrow .tile .v { font-size: 15px; }
  .tile .k { font-size: 12px; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tile .v { font-size: 17px; font-weight: 500; white-space: nowrap; }
  .main { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 8px; min-height: 0; flex: 1; }
  .root.card .main { align-items: start; flex: none; }
  .root.card:not(.narrow) .side { height: var(--map-height); }
  .root.panel .main { grid-template-rows: minmax(0, 1fr); }
  .root.panel .mapwrap { height: auto; min-height: 320px; }
  /* On a phone the panel scrolls: map, journal and charts stacked at natural height. */
  .root.panel.narrow { height: auto; }
  .root.panel.narrow .main { flex: none; grid-template-rows: none; }
  .root.panel.narrow .mapwrap { height: 55vh; }
  .root.narrow .main { grid-template-columns: minmax(0, 1fr); }
  .root.no-journal .main { grid-template-columns: minmax(0, 1fr); }
  .root.no-journal .side { display: none; }
  .mapwrap { position: relative; border-radius: 10px; overflow: hidden; border: 1px solid var(--divider-color); min-height: 260px; }
  .map { position: absolute; inset: 0; }
  .map ha-map { display: block; height: 100%; }
  .overlay { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.08); z-index: 500; pointer-events: none; }
  .overlay.on { display: flex; }
  .overlay span, .message { background: var(--card-background-color, #fff); border-radius: 8px; padding: 8px 12px; box-shadow: 0 1px 4px rgba(0,0,0,.3); }
  .message { position: absolute; left: 12px; right: 12px; top: 12px; z-index: 600; display: none; }
  .message.on { display: block; }
  .legend { position: absolute; left: 10px; bottom: 22px; z-index: 450; background: var(--card-background-color, #fff); border-radius: 8px; padding: 4px 8px; font-size: 11px; display: flex; gap: 8px; box-shadow: 0 1px 3px rgba(0,0,0,.25); }
  .legend i { display: inline-block; width: 14px; height: 4px; border-radius: 2px; vertical-align: middle; margin-right: 3px; }
  .side { display: flex; flex-direction: column; border: 1px solid var(--divider-color); border-radius: 10px; min-height: 0; overflow: hidden; }
  .root.narrow .side { max-height: none; }
  .tabs { display: flex; border-bottom: 1px solid var(--divider-color); }
  .tabs button { flex: 1; border: 0; background: none; padding: 8px; cursor: pointer; border-bottom: 2px solid transparent; }
  .tabs button.on { border-bottom-color: var(--primary-color); color: var(--primary-color); font-weight: 500; }
  .sidebody { overflow: auto; flex: 1; min-height: 0; }
  .root.narrow .sidebody { max-height: 520px; }
  table.sum { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.sum td { padding: 4px 10px; border-bottom: 1px solid var(--divider-color); }
  table.sum td:last-child { text-align: right; font-weight: 500; }
  .bars { padding: 6px 8px 2px; }
  .day { border-top: 1px solid var(--divider-color); }
  .dayhead { display: flex; align-items: baseline; gap: 8px; padding: 8px 10px; background: var(--secondary-background-color); cursor: pointer; position: sticky; top: 0; z-index: 1; }
  .dayhead b { font-weight: 500; }
  .dayhead span { font-size: 12px; color: var(--secondary-text-color); }
  .dayhead .open { margin-left: auto; }
  .row { display: grid; grid-template-columns: 26px 66px minmax(0, 1fr) auto; gap: 6px; align-items: center; padding: 5px 10px; cursor: pointer; font-size: 13px; border-top: 1px solid var(--divider-color); }
  .row > div { min-width: 0; }
  .row:hover { background: var(--secondary-background-color); }
  .row.sel { background: rgba(255, 111, 0, .14); }
  .row .place { color: var(--secondary-text-color); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row .right { text-align: right; white-space: nowrap; }
  .row .note { grid-column: 2 / -1; font-size: 11px; color: var(--secondary-text-color); font-style: italic; }
  .pin { width: 22px; height: 22px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); background: ${STOP_COLOR}; display: flex; align-items: center; justify-content: center; }
  .pin b { transform: rotate(45deg); color: #fff; font-size: 11px; }
  .row.sel .pin { background: ${SELECT_COLOR}; }
  .drv { width: 22px; height: 6px; border-radius: 3px; background: ${MOVING_COLOR}; }
  .empty { padding: 16px; color: var(--secondary-text-color); text-align: center; }
  .hint { padding: 4px 10px 8px; font-size: 12px; color: var(--secondary-text-color); }
  .ev { display: grid; grid-template-columns: 100px 1fr; gap: 6px; padding: 6px 10px; border-top: 1px solid var(--divider-color); font-size: 13px; cursor: pointer; }
  .ev:hover { background: var(--secondary-background-color); }
  .ev .t { color: var(--secondary-text-color); }
  .charts { border: 1px solid var(--divider-color); border-radius: 10px; padding: 6px 8px 4px; }
  .charthead { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--secondary-text-color); }
  .charthead .seg button { padding: 2px 10px; font-size: 12px; }
  .charthead .key { display: inline-flex; align-items: center; gap: 4px; }
  .charthead .key i { width: 12px; height: 8px; border-radius: 2px; display: inline-block; }
  svg { display: block; width: 100%; overflow: visible; user-select: none; }
  svg text { fill: var(--secondary-text-color); font-size: 10px; }
  svg .grid { stroke: var(--divider-color); stroke-width: 1; }
`;

class InetrackHistoryView extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._cache = new Map();
    this._detail = new Map();
    this._loadToken = 0;
    this._tab = "journal";
    this._chartMode = "speed";
    this._expanded = new Set();
    this._selected = null;
    this._hover = null;
    this._narrow = false;
  }

  setConfig(config) {
    this._config = { show_journal: true, show_chart: true, color_by_speed: true, period: "day", ...config };
    // A changed config (e.g. from the card editor) starts the view over.
    if (this._hass && this._built) this._init();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._fmt = new Fmt(hass);
    if (this._haMap) this._haMap.hass = hass;
    if (first) this._init();
    else if (this._trackersChanged()) this._renderToolbar();
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    if (this._resize) return;
    this._resize = new ResizeObserver(() => this._onResize());
    this._resize.observe(this);
    if (this.$mapwrap) this._resize.observe(this.$mapwrap);
  }

  disconnectedCallback() {
    this._resize?.disconnect();
    this._resize = undefined;
  }

  // --- Setup ---

  _trackers() {
    const hass = this._hass;
    const configured = this._config.entities?.length ? this._config.entities : null;
    const all = Object.values(hass.entities || {})
      .filter((e) => e.platform === DOMAIN && e.entity_id.startsWith("device_tracker."))
      .map((e) => e.entity_id);
    const ids = configured || (this._config.entity ? [this._config.entity, ...all.filter((id) => id !== this._config.entity)] : all);
    return [...new Set(ids)].map((id) => ({ id, name: hass.states[id]?.attributes?.friendly_name || id }));
  }

  _trackersChanged() {
    const key = this._trackers().map((t) => t.id + t.name).join();
    if (key === this._trackersKey) return false;
    this._trackersKey = key;
    return true;
  }

  _init() {
    const tz = this._fmt.tz;
    this._data = null;
    this._range = null;
    this.L = null; // map drawing waits for the new map
    this.lmap = null;
    this._haMap = null;
    this._routeLines = null;
    this._today = dateOf(Date.now(), tz);
    const trackers = this._trackers();
    this._trackersKey = trackers.map((t) => t.id + t.name).join();
    this._entity = this._config.entity || trackers[0]?.id;
    this._period = { unit: ["day", "week", "month", "year"].includes(this._config.period) ? this._config.period : "day", anchor: this._today };
    this._build();
    if (!this._entity) {
      this.$message.textContent = tr(this._hass, "no_trackers");
      this.$message.classList.add("on");
      return;
    }
    this._setupMap();
    this._load();
  }

  _build() {
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <div class="root">
        <div class="toolbar"></div>
        <div class="range"></div>
        <div class="stats"></div>
        <div class="main">
          <div class="mapwrap"><div class="map"></div><div class="legend"></div>
            <div class="overlay"><span></span></div><div class="message"></div></div>
          <div class="side"><div class="tabs"></div><div class="sidebody"></div></div>
        </div>
        <div class="charts"></div>
      </div>`;
    const $ = (sel) => this.shadowRoot.querySelector(sel);
    this.$root = $(".root");
    this.$toolbar = $(".toolbar");
    this.$range = $(".range");
    this.$stats = $(".stats");
    this.$mapwrap = $(".mapwrap");
    this.$map = $(".map");
    this.$legend = $(".legend");
    this.$overlay = $(".overlay");
    this.$message = $(".message");
    this.$tabs = $(".tabs");
    this.$side = $(".sidebody");
    this.$charts = $(".charts");
    this.$toolbar.addEventListener("click", (ev) => this._onToolbarClick(ev));
    this.$toolbar.addEventListener("change", (ev) => this._onToolbarChange(ev));
    this.$range.addEventListener("click", (ev) => this._onRangeClick(ev));
    this.$tabs.addEventListener("click", (ev) => {
      const tab = ev.target.closest("button")?.dataset.tab;
      if (tab) { this._tab = tab; this._renderSide(); }
    });
    this.$side.addEventListener("click", (ev) => this._onSideClick(ev));
    this.$charts.addEventListener("click", (ev) => this._onChartsClick(ev));
    this.$charts.addEventListener("mousemove", (ev) => this._onChartMove(ev));
    this.$charts.addEventListener("mouseleave", () => this._setHover(null));
    // The map's own size changes with the layout, not only with this element's.
    this._resize?.observe(this.$mapwrap);
    this._built = true;
    if (this.isConnected && this.clientWidth > 0) this._narrow = this.clientWidth < NARROW_WIDTH;
    this._applyLayout();
    this._renderToolbar();
    this._renderLegend();
  }

  _applyLayout() {
    const panel = this._config.mode === "panel";
    const height = panel ? null : (this._config.height || 420);
    this.$root.classList.toggle("panel", panel);
    this.$root.classList.toggle("card", !panel);
    this.$root.classList.toggle("narrow", this._narrow);
    this.$mapwrap.style.height = height ? `${height}px` : "";
    if (height) this.$root.style.setProperty("--map-height", `${height}px`);
    this.$root.classList.toggle("no-journal", this._config.show_journal === false);
    this.$charts.style.display = this._config.show_chart === false ? "none" : "";
    this._renderLegend();
  }

  _onResize() {
    const narrow = this.clientWidth > 0 && this.clientWidth < NARROW_WIDTH;
    if (narrow !== this._narrow) {
      this._narrow = narrow;
      this.$root?.classList.toggle("narrow", narrow);
    }
    if (this.lmap) {
      this.lmap.invalidateSize();
      // Keep the whole route in view until the user moves the map themselves.
      if (this._data && !this._userMoved) this._fit();
    }
    if (this._data && this.$charts && Math.max(200, this.$charts.clientWidth - 16) !== this._chartWidth) this._renderCharts();
  }

  async _setupMap() {
    const token = (this._mapToken = (this._mapToken || 0) + 1);
    const ok = await ensureHaMap(this._hass, this._entity);
    if (token !== this._mapToken) return; // the view was rebuilt meanwhile
    if (!ok) return this._showMessage(tr(this._hass, "map_unavailable"));
    const map = document.createElement("ha-map");
    map.hass = this._hass;
    map.autoFit = false;
    map.zoom = 13;
    map.clusterMarkers = false;
    map.entities = this._liveEntities();
    this.$map.appendChild(map);
    this._haMap = map;
    for (let waited = 0; !map.leafletMap && waited < 15_000; waited += 50) await sleep(50);
    if (token !== this._mapToken) return;
    if (!map.leafletMap || !map.Leaflet) return this._showMessage(tr(this._hass, "map_unavailable"));
    this.L = map.Leaflet;
    this.lmap = map.leafletMap;
    this.lmap.invalidateSize();
    for (const type of ["wheel", "mousedown", "touchstart", "keydown", "dblclick"]) {
      this.lmap.getContainer().addEventListener(type, () => { this._userMoved = true; }, { passive: true });
    }
    this._renderer = this.L.canvas({ padding: 0.5 });
    this._routeLayer = this.L.layerGroup().addTo(this.lmap);
    this._selLayer = this.L.layerGroup().addTo(this.lmap);
    this._stopLayer = this.L.layerGroup().addTo(this.lmap);
    this._hoverLayer = this.L.layerGroup().addTo(this.lmap);
    let frame = 0;
    this.lmap.on("mousemove", (ev) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => this._onMapMove(ev));
    });
    // Leaflet's canvas renderer swallows the map's own "mouseout".
    this.lmap.getContainer().addEventListener("mouseleave", () => {
      cancelAnimationFrame(frame);
      this._setHover(null);
    });
    this.lmap.on("click", (ev) => this._onMapClick(ev));
    this.lmap.on("zoomend", () => { this._projected = null; this._drawStops(); });
    if (this._data) this._drawMap(true);
  }

  _liveEntities() {
    if (!this._entity || !this._range) return [];
    return this._range.end > Date.now() && this._range.start <= Date.now() ? [{ entity_id: this._entity, color: STOP_COLOR }] : [];
  }

  _showMessage(text) {
    this.$message.textContent = text;
    this.$message.classList.toggle("on", Boolean(text));
  }

  // --- Data ---

  async _load() {
    if (!this._entity) return;
    const tz = this._fmt.tz;
    this._range = periodRange(this._period, tz);
    if (this._haMap) this._haMap.entities = this._liveEntities();
    this._renderToolbar();
    const range = this._range;
    const key = `${this._entity}|${range.start}|${range.end}`;
    const cached = this._cache.get(key);
    if (cached && (cached.final || Date.now() - cached.at < LIVE_CACHE_MS)) {
      this._setData(cached.data);
      return;
    }
    const token = ++this._loadToken;
    this.$overlay.querySelector("span").textContent = tr(this._hass, "loading");
    this.$overlay.classList.add("on");
    this._showMessage("");
    try {
      const result = await this._hass.callWS({
        type: "call_service",
        domain: DOMAIN,
        service: "get_trips",
        service_data: {
          entity_id: this._entity,
          start: new Date(range.start).toISOString(),
          end: new Date(range.end).toISOString(),
          max_points: MAX_POINTS,
        },
        return_response: true,
      });
      if (token !== this._loadToken) return;
      const data = result.response;
      this._cache.set(key, { data, at: Date.now(), final: range.end < Date.now() - FINAL_AFTER_MS });
      this._setData(data);
    } catch (err) {
      if (token !== this._loadToken) return;
      this._data = null;
      this._showMessage(tr(this._hass, "error", { e: err?.message || String(err) }));
      this._renderAll();
    } finally {
      if (token === this._loadToken) this.$overlay.classList.remove("on");
    }
  }

  _setData(data) {
    this._data = data;
    this._selected = null;
    this._hover = null;
    this._detailFor = null;
    this._expanded.clear();
    // Flat, time-ordered route points for hover and chart sync.
    const flat = [];
    for (const route of data.route || []) {
      let cumulative = 0;
      let previous = null;
      for (const p of route.points) {
        if (previous) cumulative += haversineKm([previous[1], previous[2]], [p[1], p[2]]);
        flat.push({ t: p[0], lat: p[1], lng: p[2], kmh: p[3], alt: p[4], hdg: p[5], seg: route.segment, km: cumulative });
        previous = p;
      }
    }
    flat.sort((a, b) => a.t - b.t);
    this._flat = flat;
    this._projected = null;
    this._segById = new Map((data.segments || []).map((s) => [s.id, s]));
    this._renderAll();
    this._drawMap(true);
  }

  _renderAll() {
    this._renderToolbar();
    this._renderStats();
    this._renderSide();
    this._renderCharts();
  }

  // --- Toolbar ---

  _renderToolbar() {
    if (!this._built || !this._period) return;
    const h = this._hass;
    const range = this._range || periodRange(this._period, this._fmt.tz);
    const trackers = this._trackers();
    const nextStart = periodRange(shiftPeriod(this._period, 1), this._fmt.tz).start;
    const unit = this._period.unit;
    this.$toolbar.innerHTML = `
      ${trackers.length > 1 ? `<select data-act="tracker" aria-label="${esc(tr(h, "tracker"))}">${trackers
        .map((t) => `<option value="${esc(t.id)}" ${t.id === this._entity ? "selected" : ""}>${esc(t.name)}</option>`)
        .join("")}</select>` : trackers.length ? `<b>${esc(trackers[0].name)}</b>` : ""}
      <span class="seg">${["day", "week", "month", "year"]
        .map((u) => `<button data-unit="${u}" class="${unit === u ? "on" : ""}">${esc(tr(h, u))}</button>`)
        .join("")}</span>
      <span class="nav">
        <button class="icon" data-act="prev" title="${esc(tr(h, "previous"))}" aria-label="${esc(tr(h, "previous"))}">&#x2039;</button>
        <span class="label">${esc(this._fmt.periodLabel(this._period, range))}</span>
        <button class="icon" data-act="next" title="${esc(tr(h, "next"))}" aria-label="${esc(tr(h, "next"))}" ${nextStart > Date.now() ? "disabled" : ""}>&#x203A;</button>
      </span>
      <button class="chip" data-act="today">${esc(tr(h, "today"))}</button>
      <span class="spacer"></span>
      <select data-act="preset" aria-label="${esc(tr(h, "presets"))}">
        <option value="">${esc(tr(h, "presets"))}</option>
        ${["today", "yesterday", "this_week", "last_week", "this_month", "last_month", "last_7_days", "last_30_days", "this_year", "custom"]
          .map((p) => `<option value="${p}">${esc(tr(h, `preset_${p}`))}</option>`)
          .join("")}
      </select>`;
  }

  _onToolbarClick(ev) {
    const button = ev.target.closest("button");
    if (!button || button.disabled) return;
    if (button.dataset.unit) {
      const anchor = this._period.unit === "custom" ? this._period.end : this._period.anchor;
      this._setPeriod({ unit: button.dataset.unit, anchor });
    } else if (button.dataset.act === "prev") this._setPeriod(shiftPeriod(this._period, -1));
    else if (button.dataset.act === "next") this._setPeriod(shiftPeriod(this._period, 1));
    else if (button.dataset.act === "today") {
      this._today = dateOf(Date.now(), this._fmt.tz);
      const unit = this._period.unit === "custom" ? "day" : this._period.unit;
      this._setPeriod({ unit, anchor: this._today });
    }
  }

  _onToolbarChange(ev) {
    const target = ev.target;
    if (target.dataset.act === "tracker") {
      this._entity = target.value;
      this._load();
    } else if (target.dataset.act === "preset") {
      const value = target.value;
      target.value = "";
      if (value === "custom") return this._showRange();
      this._today = dateOf(Date.now(), this._fmt.tz);
      const period = presetPeriod(value, this._today);
      if (period) this._setPeriod(period);
    }
  }

  _showRange() {
    const h = this._hass;
    const range = this._range;
    this.$range.innerHTML = `
      <label>${esc(tr(h, "from"))} <input type="date" data-k="from" value="${isoDate(range.first)}" max="${isoDate(this._today)}"></label>
      <label>${esc(tr(h, "to"))} <input type="date" data-k="to" value="${isoDate(addDays(range.last, -1))}" max="${isoDate(this._today)}"></label>
      <button class="chip" data-act="apply">${esc(tr(h, "apply"))}</button>`;
    this.$range.classList.add("on");
  }

  _onRangeClick(ev) {
    if (ev.target.closest("button")?.dataset.act !== "apply") return;
    const from = parseIsoDate(this.$range.querySelector('[data-k="from"]').value);
    const to = parseIsoDate(this.$range.querySelector('[data-k="to"]').value);
    if (!from || !to) return;
    const [start, end] = daysBetween(from, to) >= 0 ? [from, to] : [to, from];
    const capped = daysBetween(start, end) > 365 ? addDays(start, 365) : end;
    this.$range.classList.remove("on");
    this._setPeriod({ unit: "custom", anchor: capped, start, end: capped });
  }

  _setPeriod(period) {
    this._period = period;
    if (period.unit !== "custom") this.$range.classList.remove("on");
    this._load();
  }

  // --- Stats ---

  _renderStats() {
    const h = this._hass;
    const f = this._fmt;
    const s = this._data?.stats;
    const tiles = s
      ? [
          [tr(h, "distance"), f.distance(s.distance_km)],
          [tr(h, "driving"), f.duration(s.drive_s)],
          [tr(h, "stopped"), f.duration(s.stop_s)],
          [tr(h, "drives"), s.drives ?? "–"],
          [tr(h, "stops"), s.stops ?? "–"],
          [tr(h, "avg_speed"), f.speed(s.avg_kmh, 2)], // 2 decimals, as in the IneTrack apps
          [tr(h, "max_speed"), f.speed(s.max_kmh)],
        ]
      : [];
    this.$stats.innerHTML = tiles
      .map(([k, v]) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`)
      .join("");
  }

  // --- Side panel: journal and events ---

  _renderSide() {
    const h = this._hass;
    this.$tabs.innerHTML = ["journal", "events"]
      .map((tab) => `<button data-tab="${tab}" class="${this._tab === tab ? "on" : ""}">${esc(tr(h, tab))}</button>`)
      .join("");
    if (!this._data) {
      this.$side.innerHTML = "";
      return;
    }
    this.$side.innerHTML = this._tab === "events" ? this._eventsHtml() : this._journalHtml();
    this._markSelection(false);
  }

  _journalHtml() {
    const h = this._hass;
    const f = this._fmt;
    const s = this._data.stats;
    // Distance, times, counts and speeds are on the tiles above; these complete them.
    const summary = [
      [tr(h, "days"), s.days],
      [tr(h, "longest_drive"), s.longest_drive_km != null ? `${f.distance(s.longest_drive_km)} · ${f.duration(s.longest_drive_s)}` : "–"],
      [tr(h, "avg_drive"), f.distance(s.avg_drive_km)],
      [tr(h, "first_departure"), s.first_departure ? f.dateTime(s.first_departure) : "–"],
      [tr(h, "last_arrival"), s.last_arrival ? f.dateTime(s.last_arrival) : "–"],
      [tr(h, "driving_days"), s.driving_days],
    ];
    const days = this._data.days || [];
    const collapse = days.length > COLLAPSE_DAYS_OVER;
    const segments = this._data.segments || [];
    let html = `<table class="sum">${summary
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
      .join("")}</table><div class="bars">${this._barsSvg(days)}</div>`;
    if (!segments.some((seg) => seg.kind === "drive")) html += `<div class="empty">${esc(tr(h, "no_trips"))}</div>`;
    else if (collapse) html += `<div class="hint">${esc(tr(h, "only_driving_days"))}</div>`;
    for (const [index, day] of days.entries()) {
      // Long periods list only the days with drives (and start collapsed).
      if (collapse && !(day.distance_km > 0)) continue;
      const open = !collapse || this._expanded.has(index);
      html += `<div class="day"><div class="dayhead" data-day="${index}">
        <b>${esc(f.dayTitle(day.start))}</b>
        <span>${esc(f.distance(day.distance_km))} · ${esc(f.duration(day.drive_s))} · ${esc(f.speed(day.avg_kmh, 2))}</span>
        ${collapse ? `<span class="open">${open ? "▾" : "▸"}</span>` : ""}</div>`;
      if (open) {
        const dayEnd = day.end + 1;
        for (const seg of segments) {
          if (seg.end <= day.start || seg.start >= dayEnd) continue;
          html += this._rowHtml(seg, day.start, dayEnd);
        }
      }
      html += "</div>";
    }
    return html;
  }

  _rowHtml(seg, dayStart, dayEnd) {
    const h = this._hass;
    const f = this._fmt;
    const start = Math.max(seg.start, dayStart);
    const end = Math.min(seg.end, dayEnd);
    const clipped = start !== seg.start || end !== seg.end;
    const icon = seg.kind === "stop" ? `<div class="pin"><b>${seg.number}</b></div>` : `<div class="drv"></div>`;
    const right = seg.kind === "drive" ? f.distance(seg.distance_km) : tr(h, "waiting");
    const place = seg.place ? `<div class="place">${esc(seg.place)}</div>` : "";
    const name = seg.kind === "drive" ? tr(h, "drive_n", { n: seg.number }) : tr(h, "stop_n", { n: seg.number });
    const notes = [];
    if (clipped) notes.push(tr(h, seg.start < dayStart ? "continues_before" : "continues_after", { d: f.duration((seg.end - seg.start) / 1000) }));
    if (seg.ongoing) notes.push(tr(h, "ongoing"));
    if (seg.estimated) notes.push(tr(h, "estimated"));
    const note = notes.join(" · ");
    return `<div class="row" data-seg="${seg.id}" title="${esc(name)}">
      ${icon}<div>${esc(f.time(start))}</div>
      <div><div>${esc(f.duration((end - start) / 1000))}${seg.kind === "drive" && seg.avg_kmh != null ? ` · ${esc(f.speed(seg.avg_kmh))}` : ""}</div>${place}</div>
      <div class="right">${esc(right)}</div>
      ${note ? `<div class="note">${esc(note)}</div>` : ""}</div>`;
  }

  _barsSvg(days) {
    const range = this._range;
    if (!range) return "";
    const f = this._fmt;
    const tz = f.tz;
    // One bar per day (or month) of the whole period, like the Energy dashboard;
    // IneTrack only returns days up to now.
    const km = new Map();
    for (const day of days) {
      const key = isoDate(dateOf(day.start, tz));
      km.set(key, (km.get(key) || 0) + day.distance_km);
    }
    const length = daysBetween(range.first, range.last);
    let bars = [];
    if (length > MONTH_BARS_OVER) {
      const months = new Map();
      for (let i = 0; i < length; i++) {
        const date = addDays(range.first, i);
        const key = `${date.y}-${date.m}`;
        const entry = months.get(key) || { date: { y: date.y, m: date.m, d: 1 }, km: 0, month: true };
        entry.km += km.get(isoDate(date)) || 0;
        months.set(key, entry);
      }
      bars = [...months.values()].map((m) => ({ ...m, label: f.dateLabel(m.date, { month: "short" }) }));
    } else {
      for (let i = 0; i < length; i++) {
        const date = addDays(range.first, i);
        bars.push({ date, km: km.get(isoDate(date)) || 0, label: String(date.d) });
      }
    }
    if (bars.length < 2) return ""; // a single day needs no daily chart
    const width = 320;
    const height = 70;
    const max = Math.max(1, ...bars.map((b) => b.km));
    const slot = width / bars.length;
    const barWidth = Math.max(2, slot * 0.7);
    const every = Math.ceil(bars.length / 16);
    const h = this._hass;
    return `<svg viewBox="0 0 ${width} ${height + 14}" preserveAspectRatio="none" role="img">${bars
      .map((b, i) => {
        const bh = Math.max(b.km > 0 ? 2 : 0, (b.km / max) * height);
        const x = i * slot + (slot - barWidth) / 2;
        const title = `${b.month ? f.dateLabel(b.date, { year: "numeric", month: "long" }) : f.dateLabel(b.date, { month: "short", day: "numeric" })}: ${f.distance(b.km)} — ${tr(h, b.month ? "show_month" : "show_day")}`;
        return `<g data-bar="${isoDate(b.date)}" data-month="${b.month ? 1 : 0}" style="cursor:pointer">
          <rect x="${x}" y="0" width="${slot}" height="${height}" fill="transparent"></rect>
          <rect x="${x}" y="${height - bh}" width="${barWidth}" height="${bh}" rx="1.5" fill="var(--primary-color)"><title>${esc(title)}</title></rect>
          ${i % every === 0 ? `<text x="${x + barWidth / 2}" y="${height + 11}" text-anchor="middle">${esc(b.label)}</text>` : ""}</g>`;
      })
      .join("")}</svg>`;
  }

  _eventsHtml() {
    const h = this._hass;
    const f = this._fmt;
    const events = this._data.events || [];
    if (!events.length) return `<div class="empty">${esc(tr(h, "no_events"))}</div>`;
    return events
      .map((e) => {
        const name = STRINGS[lang(h)][`ev_${e.name}`] || STRINGS.en[`ev_${e.name}`] || e.name;
        return `<div class="ev" data-t="${e.t}"><span class="t">${esc(f.dateTime(e.t))}</span><span>${esc(name)}${e.message && !/^[01]$/.test(e.message) ? ` · ${esc(e.message)}` : ""}</span></div>`;
      })
      .join("");
  }

  _onSideClick(ev) {
    const row = ev.target.closest("[data-seg]");
    if (row) return this._select(Number(row.dataset.seg), { scroll: false });
    const head = ev.target.closest("[data-day]");
    if (head) {
      const index = Number(head.dataset.day);
      if ((this._data?.days || []).length > COLLAPSE_DAYS_OVER) {
        if (this._expanded.has(index)) this._expanded.delete(index);
        else this._expanded.add(index);
        const top = this.$side.scrollTop;
        this._renderSide();
        this.$side.scrollTop = top;
      }
      return;
    }
    const bar = ev.target.closest("[data-bar]");
    if (bar) {
      const date = parseIsoDate(bar.dataset.bar);
      this._setPeriod(bar.dataset.month === "1" ? { unit: "month", anchor: date } : { unit: "day", anchor: date });
      return;
    }
    const event = ev.target.closest("[data-t]");
    if (event) this._setHover({ t: Number(event.dataset.t) }, true);
  }

  // --- Map drawing ---

  _drawMap(fit) {
    if (!this.L || !this._routeLayer) return;
    const L = this.L;
    this._routeLayer.clearLayers();
    this._selLayer.clearLayers();
    this._hoverLayer.clearLayers();
    this._routeLines = new Map();
    const data = this._data;
    if (!data) return this._drawStops();
    const byColor = this._config.color_by_speed !== false;
    const routed = new Set();
    for (const route of data.route || []) {
      const lines = this._polylines(route.points, byColor);
      lines.forEach((line) => line.addTo(this._routeLayer));
      this._routeLines.set(route.segment, lines);
      routed.add(route.segment);
    }
    for (const seg of data.segments || []) {
      if (seg.kind !== "drive" || routed.has(seg.id) || !seg.from || !seg.to) continue;
      const line = L.polyline([seg.from, seg.to], { color: "#9e9e9e", weight: 2, dashArray: "6 6", renderer: this._renderer, interactive: false });
      line.addTo(this._routeLayer);
      this._routeLines.set(seg.id, [line]);
    }
    const drives = (data.segments || []).filter((s) => s.kind === "drive");
    const dot = (latlng, color, title) =>
      L.circleMarker(latlng, { radius: 6, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1, renderer: this._renderer })
        .bindTooltip(esc(title), { direction: "top" })
        .addTo(this._routeLayer);
    const firstPoint = this._flat?.[0];
    const lastPoint = this._flat?.[this._flat.length - 1];
    if (firstPoint) dot([firstPoint.lat, firstPoint.lng], MOVING_COLOR, `${this._fmt.dateTime(firstPoint.t)}`);
    if (lastPoint && drives.length) dot([lastPoint.lat, lastPoint.lng], "#212121", `${this._fmt.dateTime(lastPoint.t)}`);
    this._drawStops();
    if (fit) this._fit();
    if (this._selected != null) this._highlight();
  }

  _polylines(points, byColor) {
    const L = this.L;
    const options = (color) => ({ color, weight: 4, opacity: 0.9, renderer: this._renderer, interactive: false, lineCap: "round", lineJoin: "round" });
    const latlngs = (pts) => pts.map((p) => [p[1], p[2]]);
    if (!points.length) return [];
    if (!byColor) return [L.polyline(latlngs(points), options(ROUTE_COLOR))];
    const lines = [];
    let band = bandOf(points[0][3]);
    let run = [points[0]];
    for (let i = 1; i < points.length; i++) {
      run.push(points[i]);
      const next = bandOf(points[i][3]);
      if (next !== band || i === points.length - 1) {
        lines.push(L.polyline(latlngs(run), options(BANDS[band].color)));
        run = [points[i]];
        band = next;
      }
    }
    return lines;
  }

  _drawStops() {
    if (!this.L || !this._stopLayer) return;
    const L = this.L;
    this._stopLayer.clearLayers();
    const stops = (this._data?.segments || []).filter((s) => s.kind === "stop" && s.from);
    if (!stops.length) return;
    const zoom = this.lmap.getZoom();
    const cell = 30;
    const cells = new Map();
    for (const stop of stops) {
      const p = this.lmap.project(stop.from, zoom);
      const key = `${Math.floor(p.x / cell)}:${Math.floor(p.y / cell)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(stop);
    }
    const f = this._fmt;
    const h = this._hass;
    for (const group of cells.values()) {
      const selected = group.some((s) => s.id === this._selected);
      const color = selected ? SELECT_COLOR : STOP_COLOR;
      if (group.length === 1) {
        const stop = group[0];
        const html = `<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center"><b style="transform:rotate(45deg);color:#fff;font:600 11px sans-serif">${stop.number}</b></div>`;
        const icon = L.divIcon({ html, className: "", iconSize: [28, 28], iconAnchor: [4, 26] });
        const tip = `<b>${esc(tr(h, "stop_n", { n: stop.number }))}</b><br>${esc(f.dateTime(stop.start))} – ${esc(f.time(stop.end))} · ${esc(f.duration((stop.end - stop.start) / 1000))}${stop.place ? `<br>${esc(stop.place)}` : ""}`;
        L.marker(stop.from, { icon, zIndexOffset: selected ? 1000 : 0, keyboard: false })
          .bindTooltip(tip, { direction: "top", offset: [10, -24] })
          .on("click", (ev) => {
            L.DomEvent.stopPropagation(ev); // not also a click on the route below
            this._select(stop.id, { zoom: false });
          })
          .addTo(this._stopLayer);
      } else {
        const html = `<div style="width:30px;height:30px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:#fff;font:600 11px sans-serif">${group.length}+</div>`;
        const icon = L.divIcon({ html, className: "", iconSize: [34, 34], iconAnchor: [17, 17] });
        const numbers = group.map((s) => s.number).join(", ");
        const center = [group.reduce((a, s) => a + s.from[0], 0) / group.length, group.reduce((a, s) => a + s.from[1], 0) / group.length];
        L.marker(center, { icon, keyboard: false })
          .bindTooltip(`${esc(tr(h, "stops_n", { n: group.length }))}: ${esc(numbers)}`, { direction: "top" })
          .on("click", (ev) => {
            L.DomEvent.stopPropagation(ev);
            const bounds = L.latLngBounds(group.map((s) => s.from));
            if (this.lmap.getZoom() >= 17 || bounds.getNorthEast().equals(bounds.getSouthWest())) this._select(group[0].id, { zoom: false });
            else this.lmap.fitBounds(bounds, { padding: [40, 40], maxZoom: 18 });
          })
          .addTo(this._stopLayer);
      }
    }
  }

  _fit() {
    const L = this.L;
    this.lmap.invalidateSize();
    this._userMoved = false;
    const points = [];
    for (const p of this._flat || []) points.push([p.lat, p.lng]);
    for (const s of this._data?.segments || []) {
      if (s.from) points.push(s.from);
      if (s.to) points.push(s.to);
    }
    if (points.length) {
      this.lmap.fitBounds(L.latLngBounds(points), { padding: [28, 28], maxZoom: 16 });
      return;
    }
    const state = this._hass.states[this._entity];
    const lat = state?.attributes?.latitude;
    const lng = state?.attributes?.longitude;
    if (lat != null && lng != null) this.lmap.setView([lat, lng], 15);
  }

  _renderLegend() {
    if (!this.$legend) return;
    const f = this._fmt;
    const on = this._config.color_by_speed !== false;
    this.$legend.style.display = on ? "" : "none";
    if (!on || !f) return;
    let low = 0;
    this.$legend.innerHTML = BANDS.map((band) => {
      const text = band.max === Infinity ? `>${f.num(f.imperial ? low * 0.621371 : low, 0)}` : `${f.num(f.imperial ? band.max * 0.621371 : band.max, 0)}`;
      low = band.max;
      return `<span><i style="background:${band.color}"></i>${esc(text)}</span>`;
    }).join("") + `<span>${f.imperial ? "mph" : "km/h"}</span>`;
  }

  // --- Selection and hover ---

  _select(id, { zoom = true, scroll = true } = {}) {
    this._selected = this._selected === id ? null : id;
    this._highlight(zoom);
    this._markSelection(scroll);
    this._drawStops();
    this._renderCharts();
    const seg = this._segById?.get(this._selected);
    if (seg?.kind === "drive" && this._period.unit !== "day") this._loadDetail(seg);
  }

  _highlight(zoom = false) {
    if (!this.L || !this._routeLines) return;
    this._selLayer.clearLayers();
    const selected = this._selected;
    for (const [id, lines] of this._routeLines) {
      for (const line of lines) line.setStyle({ opacity: selected == null || id === selected ? 0.9 : 0.25 });
    }
    if (selected == null) return;
    const seg = this._segById.get(selected);
    if (!seg) return;
    const L = this.L;
    if (seg.kind === "drive") {
      const detail = this._detail.get(seg.id);
      const pts = detail || (this._flat || []).filter((p) => p.seg === seg.id).map((p) => [p.t, p.lat, p.lng]);
      const latlngs = pts.length ? pts.map((p) => [p[1], p[2]]) : [seg.from, seg.to].filter(Boolean);
      if (latlngs.length) {
        L.polyline(latlngs, { color: "#fff", weight: 9, opacity: 0.9, renderer: this._renderer, interactive: false }).addTo(this._selLayer);
        L.polyline(latlngs, { color: SELECT_COLOR, weight: 5, opacity: 1, renderer: this._renderer, interactive: false }).addTo(this._selLayer);
        if (zoom) {
          this.lmap.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40], maxZoom: 17 });
          this._userMoved = true; // a resize should not zoom back out of the selection
        }
      }
    } else if (seg.from && zoom) {
      this.lmap.setView(seg.from, Math.max(this.lmap.getZoom(), 15));
      this._userMoved = true;
    }
  }

  _markSelection(scroll) {
    if (!this.$side) return;
    let first = null;
    for (const row of this.$side.querySelectorAll(".row")) {
      const on = Number(row.dataset.seg) === this._selected;
      row.classList.toggle("sel", on);
      if (on && !first) first = row;
    }
    if (scroll && first) this._scrollToRow(first);
  }

  /** Scroll the journal so a row is visible below its (sticky) day header. */
  _scrollToRow(row) {
    const body = this.$side;
    const head = row.parentElement.querySelector(".dayhead");
    const headHeight = head ? head.offsetHeight : 0;
    const top = row.getBoundingClientRect().top - body.getBoundingClientRect().top;
    const height = row.offsetHeight;
    if (top < headHeight) body.scrollTop += top - headHeight - 4;
    else if (top + height > body.clientHeight) body.scrollTop += top + height - body.clientHeight + 4;
  }

  async _loadDetail(seg) {
    if (this._detail.has(seg.id) || this._detailFor === seg.id) return;
    this._detailFor = seg.id;
    try {
      const result = await this._hass.callWS({
        type: "call_service",
        domain: DOMAIN,
        service: "get_trips",
        service_data: {
          entity_id: this._entity,
          start: new Date(seg.start).toISOString(),
          end: new Date(seg.end + 1000).toISOString(),
          max_points: DETAIL_POINTS,
          include_events: false,
        },
        return_response: true,
      });
      const points = (result.response.route || []).flatMap((r) => r.points).filter((p) => p[0] >= seg.start - 1000 && p[0] <= seg.end + 1000);
      if (points.length) {
        this._detail.set(seg.id, points);
        // Use the detailed points for hovering this drive.
        let cumulative = 0;
        let previous = null;
        const extra = points.map((p) => {
          if (previous) cumulative += haversineKm([previous[1], previous[2]], [p[1], p[2]]);
          previous = p;
          return { t: p[0], lat: p[1], lng: p[2], kmh: p[3], alt: p[4], hdg: p[5], seg: seg.id, km: cumulative };
        });
        this._flat = this._flat.filter((p) => p.seg !== seg.id).concat(extra).sort((a, b) => a.t - b.t);
        this._projected = null;
        if (this._selected === seg.id) this._highlight(false);
      }
    } catch (err) {
      // The overview points are good enough; keep them.
    }
  }

  _onMapMove(ev) {
    const flat = this._flat;
    if (!flat?.length) return;
    const zoom = this.lmap.getZoom();
    if (!this._projected || this._projectedZoom !== zoom) {
      this._projected = flat.map((p) => this.lmap.project([p.lat, p.lng], zoom));
      this._projectedZoom = zoom;
    }
    const proj = this._projected;
    const target = this.lmap.project(ev.latlng, zoom);
    const selected = this._segById.get(this._selected);
    const only = selected?.kind === "drive" ? selected.id : null;
    // Nearest point on the drawn lines (not only on the reported points, which
    // can be far apart), within a few pixels.
    let best = null;
    let bestDistance = 12 * 12;
    for (let i = 0; i < flat.length; i++) {
      if (only != null && flat[i].seg !== only) continue;
      const a = proj[i];
      let distance = (a.x - target.x) ** 2 + (a.y - target.y) ** 2;
      let fraction = 0;
      if (flat[i + 1]?.seg === flat[i].seg) {
        const b = proj[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = dx * dx + dy * dy;
        if (length > 0) {
          const u = Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / length));
          const onLine = (a.x + u * dx - target.x) ** 2 + (a.y + u * dy - target.y) ** 2;
          if (onLine < distance) { distance = onLine; fraction = u; }
        }
      }
      if (distance < bestDistance) { bestDistance = distance; best = { i, fraction }; }
    }
    this.lmap.getContainer().style.cursor = best ? "pointer" : "";
    if (!best) return this._setHover(null);
    const point = between(flat[best.i], flat[best.i + 1], best.fraction);
    this._setHover({ t: point.t, point });
  }

  _onMapClick(ev) {
    this._onMapMove(ev);
    if (this._hover?.point) this._select(this._hover.point.seg, { zoom: false });
  }

  /** The route position at time t (interpolated inside a drive). */
  _pointAt(t) {
    const flat = this._flat || [];
    if (!flat.length) return null;
    let lo = 0;
    let hi = flat.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (flat[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    const after = flat[lo];
    const before = flat[lo - 1];
    if (before && before.seg === after.seg && before.t <= t && t <= after.t && after.t > before.t) {
      return between(before, after, (t - before.t) / (after.t - before.t));
    }
    return [after, before].filter(Boolean).reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  }

  _setHover(hover, center = false) {
    if (hover && !hover.point) {
      const stop = (this._data?.segments || []).find((s) => s.kind === "stop" && s.start <= hover.t && s.end >= hover.t);
      if (stop?.from) hover.stop = stop;
      else hover.point = this._pointAt(hover.t);
    }
    this._hover = hover;
    this._drawHover(center);
    this._drawCrosshair();
  }

  _drawHover(center) {
    if (!this.L || !this._hoverLayer) return;
    this._hoverLayer.clearLayers();
    const hover = this._hover;
    if (!hover) return;
    const L = this.L;
    const f = this._fmt;
    const h = this._hass;
    let latlng;
    let html;
    if (hover.stop) {
      const stop = hover.stop;
      latlng = stop.from;
      html = `<b>${esc(tr(h, "stop_n", { n: stop.number }))}</b> · ${esc(f.time(hover.t))}<br>${esc(f.time(stop.start))} – ${esc(f.time(stop.end))} · ${esc(f.duration((stop.end - stop.start) / 1000))}${stop.place ? `<br>${esc(stop.place)}` : ""}`;
    } else if (hover.point) {
      const p = hover.point;
      const seg = this._segById.get(p.seg);
      latlng = [p.lat, p.lng];
      html = `<b>${esc(f.time(p.t, true))}</b> · ${esc(f.speed(p.kmh))}<br>${esc(f.altitude(p.alt))}${p.hdg != null ? ` · ${esc(f.heading(p.hdg))}` : ""}${seg ? `<br>${esc(tr(h, "into_drive", { d: f.distance(p.km), n: seg.number }))}` : ""}`;
    } else return;
    L.circleMarker(latlng, { radius: 7, color: "#fff", weight: 3, fillColor: SELECT_COLOR, fillOpacity: 1, interactive: false, renderer: this._renderer })
      .bindTooltip(html, { permanent: true, direction: "top", offset: [0, -8] })
      .addTo(this._hoverLayer)
      .openTooltip();
    if (center && !this.lmap.getBounds().contains(latlng)) this.lmap.panTo(latlng);
  }

  // --- Charts: speed / altitude and the moving/stopped timeline ---

  _renderCharts() {
    if (!this.$charts || this._config.show_chart === false) return;
    const h = this._hass;
    const data = this._data;
    const width = Math.max(200, this.$charts.clientWidth - 16);
    this._chartWidth = width;
    const head = `<div class="charthead">
      <span class="seg"><button data-mode="speed" class="${this._chartMode === "speed" ? "on" : ""}">${esc(tr(h, "speed"))}</button><button data-mode="altitude" class="${this._chartMode === "altitude" ? "on" : ""}">${esc(tr(h, "altitude"))}</button></span>
      <span class="spacer"></span>
      <span class="key"><i style="background:${MOVING_COLOR}"></i>${esc(tr(h, "moving"))}</span>
      <span class="key"><i style="background:${STOPPED_COLOR}"></i>${esc(tr(h, "stopped"))}</span>
      <span class="key"><i style="background:var(--divider-color)"></i>${esc(tr(h, "no_data"))}</span></div>`;
    if (!data || !this._range) {
      this.$charts.innerHTML = head;
      return;
    }
    const range = this._range;
    const t0 = range.start;
    const t1 = range.end;
    const chartHeight = 110;
    const timelineTop = chartHeight + 8;
    const timelineHeight = 16;
    const total = timelineTop + timelineHeight + 16;
    const left = 34;
    const plotWidth = width - left - 4;
    const x = (t) => left + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * plotWidth;
    this._chartX = { t0, t1, left, plotWidth };
    const series = data.series || { t: [], min: [], max: [], alt: [] };
    const values = this._chartMode === "speed" ? series.max : series.alt;
    const f = this._fmt;
    const convert = (v) => (v == null ? null : this._chartMode === "speed" ? (f.imperial ? v * 0.621371 : v) : (f.imperial ? v * 3.28084 : v));
    const shown = values.map(convert);
    const present = shown.filter((v) => v != null);
    const minValue = this._chartMode === "speed" ? 0 : Math.min(...present, 0);
    const maxValue = Math.max(...present, this._chartMode === "speed" ? 10 : minValue + 10);
    const step = niceStep(maxValue - minValue, 4);
    const top = Math.ceil(maxValue / step) * step;
    const bottom = this._chartMode === "speed" ? 0 : Math.floor(minValue / step) * step;
    const y = (v) => chartHeight - ((v - bottom) / (top - bottom || 1)) * chartHeight;
    let grid = "";
    for (let v = bottom; v <= top + 1e-9; v += step) {
      grid += `<line class="grid" x1="${left}" x2="${left + plotWidth}" y1="${y(v)}" y2="${y(v)}"></line><text x="${left - 4}" y="${y(v) + 3}" text-anchor="end">${f.num(v, 0)}</text>`;
    }
    // Area under the line, broken where there is no data.
    let paths = "";
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        const line = run.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" L");
        const color = this._chartMode === "speed" ? "#e53935" : "#1e88e5";
        paths += `<path d="M${run[0][0].toFixed(1)},${y(bottom)} L${line} L${run[run.length - 1][0].toFixed(1)},${y(bottom)} Z" fill="${color}" fill-opacity=".18"></path><path d="M${line}" fill="none" stroke="${color}" stroke-width="1.4"></path>`;
      }
      run = [];
    };
    for (let i = 0; i < shown.length; i++) {
      if (shown[i] == null) { flush(); continue; }
      run.push([x(series.t[i]), y(shown[i])]);
    }
    flush();
    // Time axis ticks.
    const ticks = this._ticks(t0, t1, plotWidth);
    const anchor = (px) => (px > left + plotWidth - 24 ? "end" : "middle"); // keep the last label inside
    const axis = ticks.map((t) => `<line class="grid" x1="${x(t.t)}" x2="${x(t.t)}" y1="0" y2="${chartHeight}" stroke-dasharray="2 3"></line><text x="${x(t.t)}" y="${total - 2}" text-anchor="${anchor(x(t.t))}">${esc(t.label)}</text>`).join("");
    // Timeline of moving / stopped.
    const visibleEnd = Math.min(t1, Date.now());
    let timeline = `<rect x="${left}" y="${timelineTop}" width="${x(visibleEnd) - left}" height="${timelineHeight}" fill="var(--divider-color)"></rect>`;
    for (const seg of data.segments || []) {
      if (seg.end <= t0 || seg.start >= t1) continue;
      const color = seg.kind === "drive" ? MOVING_COLOR : seg.kind === "stop" ? STOPPED_COLOR : "#9e9e9e";
      const x1 = x(seg.start);
      const x2 = Math.max(x1 + 1, x(seg.end));
      timeline += `<rect data-seg="${seg.id}" x="${x1}" y="${timelineTop}" width="${x2 - x1}" height="${timelineHeight}" fill="${color}" fill-opacity="${seg.estimated ? 0.45 : 1}" style="cursor:pointer"></rect>`;
    }
    for (const event of data.events || []) {
      if (event.name !== "ACC_On" && event.name !== "ACC_Off") continue;
      timeline += `<line x1="${x(event.t)}" x2="${x(event.t)}" y1="${timelineTop - 4}" y2="${timelineTop}" stroke="${event.name === "ACC_On" ? MOVING_COLOR : "#616161"}" stroke-width="1"></line>`;
    }
    // Selected segment shading.
    let shade = "";
    const seg = this._segById?.get(this._selected);
    if (seg) shade = `<rect x="${x(seg.start)}" y="0" width="${Math.max(2, x(seg.end) - x(seg.start))}" height="${timelineTop + timelineHeight}" fill="${SELECT_COLOR}" fill-opacity=".15"></rect>`;
    this.$charts.innerHTML = `${head}<svg viewBox="0 0 ${width} ${total}" height="${total}" preserveAspectRatio="none">
      ${grid}${axis}${shade}${paths}${timeline}<g class="cross"></g></svg>`;
    this._drawCrosshair();
  }

  _ticks(t0, t1, plotWidth) {
    const f = this._fmt;
    const tz = f.tz;
    const spanDays = (t1 - t0) / 86_400_000;
    const ticks = [];
    const maxTicks = Math.max(2, Math.floor(plotWidth / 56));
    if (spanDays <= 1.5) {
      // Every few hours, as many as fit; labels show the clock time (right on DST days too).
      const step = [1, 2, 3, 4, 6, 12].find((hours) => 24 / hours + 1 <= maxTicks) || 24;
      for (let hour = 0; hour <= 24; hour += step) {
        const t = hour === 24 ? t1 : t0 + hour * 3600_000;
        if (t <= t1) ticks.push({ t, label: f.time(t) });
      }
      return ticks;
    }
    const first = dateOf(t0, tz);
    if (spanDays <= 62) {
      const every = Math.ceil(spanDays / maxTicks);
      for (let i = 0; i <= spanDays; i += every) {
        const date = addDays(first, i);
        ticks.push({ t: midnight(date, tz), label: f.dateLabel(date, { month: "short", day: "numeric" }) });
      }
      return ticks;
    }
    let date = { y: first.y, m: first.m, d: 1 };
    const months = [];
    while (midnight(date, tz) <= t1) {
      if (midnight(date, tz) >= t0) months.push(date);
      date = date.m === 12 ? { y: date.y + 1, m: 1, d: 1 } : { y: date.y, m: date.m + 1, d: 1 };
    }
    const every = Math.ceil(months.length / maxTicks);
    return months.filter((_, i) => i % every === 0).map((d) => ({ t: midnight(d, tz), label: f.dateLabel(d, { month: "short" }) }));
  }

  _chartTime(ev) {
    const svg = this.$charts.querySelector("svg");
    if (!svg || !this._chartX) return null;
    const box = svg.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * this._chartWidth;
    const { t0, t1, left, plotWidth } = this._chartX;
    if (px < left || px > left + plotWidth) return null;
    return t0 + ((px - left) / plotWidth) * (t1 - t0);
  }

  _onChartMove(ev) {
    if (!this._data) return;
    const t = this._chartTime(ev);
    if (t == null || t > Date.now()) return this._setHover(null);
    this._setHover({ t });
  }

  _onChartsClick(ev) {
    const mode = ev.target.closest("button")?.dataset.mode;
    if (mode) {
      this._chartMode = mode;
      this._renderCharts();
      return;
    }
    const rect = ev.target.closest("[data-seg]");
    if (rect) this._select(Number(rect.dataset.seg), { scroll: true });
  }

  _drawCrosshair() {
    const group = this.$charts?.querySelector(".cross");
    if (!group || !this._chartX) return;
    const hover = this._hover;
    if (!hover) {
      group.innerHTML = "";
      return;
    }
    const { t0, t1, left, plotWidth } = this._chartX;
    const px = left + ((hover.t - t0) / (t1 - t0)) * plotWidth;
    const f = this._fmt;
    const speed = hover.stop ? 0 : hover.point?.kmh;
    const label = `${f.time(hover.t)}${speed != null ? ` · ${f.speed(speed)}` : ""}`;
    const anchor = px > left + plotWidth - 80 ? "end" : "start";
    group.innerHTML = `<line x1="${px}" x2="${px}" y1="0" y2="134" stroke="${SELECT_COLOR}" stroke-width="1.5"></line><text x="${px + (anchor === "end" ? -4 : 4)}" y="10" text-anchor="${anchor}" style="fill:var(--primary-text-color);font-weight:500">${esc(label)}</text>`;
  }
}

// --- The dashboard card ---------------------------------------------------------------------

class InetrackHistoryCard extends HTMLElement {
  setConfig(config) {
    if (!config || (!config.entity && !(config.entities || []).length)) {
      throw new Error("Choose an IneTrack tracker (entity: device_tracker.…)");
    }
    this._config = config;
    if (!this._card) {
      this._card = document.createElement("ha-card");
      this._card.style.padding = "12px";
      this._view = document.createElement("inetrack-history-view");
      this._card.appendChild(this._view);
      this.appendChild(this._card);
    }
    this._view.setConfig({ ...config, mode: "card" });
    if (this._hass) this._view.hass = this._hass;
  }

  set hass(hass) {
    this._hass = hass;
    if (this._view) this._view.hass = hass;
  }

  getCardSize() {
    return 12;
  }

  getGridOptions() {
    return { columns: "full", rows: 12, min_rows: 8 };
  }

  static getConfigElement() {
    return document.createElement("inetrack-history-card-editor");
  }

  static getStubConfig(hass) {
    const entity = Object.values(hass?.entities || {}).find((e) => e.platform === DOMAIN && e.entity_id.startsWith("device_tracker."));
    return { entity: entity?.entity_id || "", period: "day" };
  }
}

class InetrackHistoryCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._hass || !this._config) return;
    const h = this._hass;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.addEventListener("value-changed", (ev) => {
        this._config = ev.detail.value;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._config }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = h;
    this._form.data = { period: "day", height: 420, show_journal: true, show_chart: true, color_by_speed: true, ...this._config };
    this._form.computeLabel = (schema) => tr(h, `ed_${schema.name}`);
    this._form.schema = [
      { name: "entity", required: true, selector: { entity: { filter: { domain: "device_tracker", integration: DOMAIN } } } },
      { name: "entities", selector: { entity: { multiple: true, filter: { domain: "device_tracker", integration: DOMAIN } } } },
      {
        name: "period",
        selector: { select: { mode: "dropdown", options: ["day", "week", "month", "year"].map((value) => ({ value, label: tr(h, value) })) } },
      },
      { name: "height", selector: { number: { min: 200, max: 1200, step: 10, mode: "box", unit_of_measurement: "px" } } },
      { name: "show_journal", selector: { boolean: {} } },
      { name: "show_chart", selector: { boolean: {} } },
      { name: "color_by_speed", selector: { boolean: {} } },
    ];
  }
}

// --- The sidebar panel ------------------------------------------------------------------------

class InetrackPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; height: 100%; background: var(--primary-background-color); color: var(--primary-text-color); }
        .page { display: flex; flex-direction: column; height: 100%; box-sizing: border-box; }
        header { display: flex; align-items: center; gap: 8px; height: 56px; padding: 0 12px; background: var(--app-header-background-color, var(--primary-color)); color: var(--app-header-text-color, #fff); flex: none; }
        header button { border: 0; background: none; color: inherit; font-size: 22px; width: 40px; height: 40px; border-radius: 50%; cursor: pointer; }
        header .title { font-size: 20px; }
        .content { flex: 1; min-height: 0; padding: 10px; box-sizing: border-box; overflow: auto; }
        inetrack-history-view { height: 100%; min-height: 640px; }
      </style>
      <div class="page">
        <header><button class="menu" aria-label="Menu">&#9776;</button><span class="title">IneTrack</span></header>
        <div class="content"><inetrack-history-view></inetrack-history-view></div>
      </div>`;
    this._view = this.shadowRoot.querySelector("inetrack-history-view");
    this._view.setConfig({ mode: "panel" });
    this.shadowRoot.querySelector(".menu").addEventListener("click", () => {
      this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
    });
  }

  set hass(hass) {
    this._view.hass = hass;
  }

  set narrow(narrow) {
    this.shadowRoot.querySelector(".menu").style.display = narrow ? "" : "none";
  }

  set panel(panel) {
    this._panel = panel;
  }
}

if (!customElements.get("inetrack-history-view")) customElements.define("inetrack-history-view", InetrackHistoryView);
if (!customElements.get("inetrack-history-card")) customElements.define("inetrack-history-card", InetrackHistoryCard);
if (!customElements.get("inetrack-history-card-editor")) customElements.define("inetrack-history-card-editor", InetrackHistoryCardEditor);
if (!customElements.get("inetrack-panel")) customElements.define("inetrack-panel", InetrackPanel);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === "inetrack-history-card")) {
  window.customCards.push({
    type: "inetrack-history-card",
    name: STRINGS.en.card_name,
    description: STRINGS.en.card_description,
    preview: false,
    documentationURL: "https://github.com/princzkeljanos/ha-inetrack",
  });
}

console.info(`%c INETRACK %c history ${VERSION} `, "background:#2e7d32;color:#fff;border-radius:3px 0 0 3px", "background:#555;color:#fff;border-radius:0 3px 3px 0");
