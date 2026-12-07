"""Tests for trip history: periods, chunking, cache, simplification and the action."""

from __future__ import annotations

from datetime import datetime, timedelta
import math
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.inetrack.api import (
    InetrackApiError,
    JournalDay,
    TrackerEvent,
    TripSegment,
    TripStats,
)
from custom_components.inetrack.const import DOMAIN
from custom_components.inetrack.trips import (
    LIVE_TTL,
    STATE_EVENT_NAMES,
    TripCache,
    TripData,
    async_fetch_trips,
    build_response,
    merge_seams,
    month_chunks,
    resolve_period,
    simplify_routes,
    speed_series,
    week_chunks,
)

from .conftest import TRACKER_B

TZ = ZoneInfo("Europe/Budapest")


def ms(*args: int) -> int:
    return int(datetime(*args, tzinfo=TZ).timestamp() * 1000)


def drive(start: int, minutes: float, km: float, points: int = 10, kmh: float = 50) -> TripSegment:
    """A straight drive heading north with evenly spaced points."""
    end = start + int(minutes * 60_000)
    step = (end - start) // max(1, points - 1)
    pts = [(start + i * step, 47.5 + i * 0.001, 19.0, kmh, 120.0 + i, 0.0) for i in range(points)]
    return TripSegment(
        kind="drive",
        start=start,
        end=end,
        distance_km=km,
        avg_kmh=km / (minutes / 60),
        max_kmh=kmh + 10,
        start_point=(47.5, 19.0),
        end_point=(pts[-1][1], 19.0),
        points=pts,
    )


def stop(start: int, end: int, place: str = "Home", estimated: bool = False) -> TripSegment:
    return TripSegment(
        kind="stop",
        start=start,
        end=end,
        estimated=estimated,
        start_point=(47.5, 19.0),
        end_point=(47.5, 19.0),
        place=place,
    )


# --- Periods and chunks ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("period", "now", "start", "end"),
    [
        ("today", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 12, 9), (2026, 12, 10)),
        ("yesterday", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 12, 8), (2026, 12, 9)),
        ("this_week", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 12, 7), (2026, 12, 14)),
        ("last_week", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 11, 30), (2026, 12, 7)),
        ("this_month", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 12, 1), (2027, 1, 1)),
        ("last_month", datetime(2027, 1, 15, tzinfo=TZ), (2026, 12, 1), (2027, 1, 1)),
        ("this_year", datetime(2026, 12, 9, tzinfo=TZ), (2026, 1, 1), (2027, 1, 1)),
        ("last_year", datetime(2026, 12, 9, tzinfo=TZ), (2025, 1, 1), (2026, 1, 1)),
        ("last_7_days", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 12, 3), (2026, 12, 10)),
        ("last_30_days", datetime(2026, 12, 9, 15, tzinfo=TZ), (2026, 11, 10), (2026, 12, 10)),
    ],
)
def test_resolve_period(
    period: str, now: datetime, start: tuple[int, ...], end: tuple[int, ...]
) -> None:
    """Named periods are calendar-aligned in the local time zone."""
    assert resolve_period(period, now) == (datetime(*start, tzinfo=TZ), datetime(*end, tzinfo=TZ))


def test_resolve_period_dst_and_errors() -> None:
    """The day clocks go forward is 23 hours; unknown names are rejected."""
    start, end = resolve_period("today", datetime(2026, 3, 29, 12, tzinfo=TZ))
    assert start.utcoffset() == timedelta(hours=1)
    assert end.utcoffset() == timedelta(hours=2)
    # Same-zone datetime subtraction ignores the offset change; compare instants.
    assert end.timestamp() - start.timestamp() == 23 * 3600
    with pytest.raises(ValueError):
        resolve_period("fortnight", datetime(2026, 3, 29, tzinfo=TZ))


def test_chunks() -> None:
    """Weeks are Monday-aligned; months are clipped to the range."""
    weeks = week_chunks(datetime(2026, 11, 11, tzinfo=TZ), datetime(2026, 11, 19, tzinfo=TZ))
    assert [w[0].date().isoformat() for w in weeks] == ["2026-11-09", "2026-11-16"]
    assert weeks[-1][1] == datetime(2026, 11, 23, tzinfo=TZ)
    months = month_chunks(datetime(2026, 11, 20, tzinfo=TZ), datetime(2027, 1, 10, tzinfo=TZ))
    assert [(a.date().isoformat(), b.date().isoformat()) for a, b in months] == [
        ("2026-11-20", "2026-12-01"),
        ("2026-12-01", "2027-01-01"),
        ("2027-01-01", "2027-01-10"),
    ]


def test_cache(freezer: FrozenDateTimeFactory) -> None:
    """Final entries stay; live entries expire; the oldest entry is evicted when full."""
    cache = TripCache(size=2)
    cache.put("final", 1, final=True)
    cache.put("live", 2, final=False)
    freezer.tick(LIVE_TTL + 1)
    assert cache.get("final") == 1
    assert cache.get("live") is None
    cache.put("a", 3, final=True)
    cache.put("b", 4, final=True)
    assert cache.get("final") is None  # evicted
    assert cache.get("b") == 4


def test_merge_seams() -> None:
    """A stop cut in two at a week boundary is joined; other neighbours are not."""
    seam = ms(2026, 11, 16)
    parts = [stop(seam - 3_600_000, seam - 1), stop(seam, seam + 3_600_000, estimated=True)]
    merged = merge_seams(parts, {seam})
    assert len(merged) == 1
    assert (merged[0].start, merged[0].end) == (seam - 3_600_000, seam + 3_600_000)
    assert not merged[0].estimated
    apart = [
        stop(ms(2026, 11, 12, 8), ms(2026, 11, 12, 9)),
        stop(ms(2026, 11, 12, 9), ms(2026, 11, 12, 10)),
    ]
    assert len(merge_seams(apart, {seam})) == 2


def test_merge_seams_duplicates() -> None:
    """IneTrack returns a segment whole from both windows: the copies become one."""
    seam = ms(2026, 11, 16)
    whole = stop(ms(2026, 11, 15, 21, 15), ms(2026, 11, 16, 7, 26), estimated=True)
    copy = stop(whole.start, whole.end, estimated=True)
    assert len(merge_seams([whole, copy], {seam})) == 1

    # A drive across the boundary: the union of its points, not double distance.
    full = drive(seam - 600_000, 20, 15.0, points=21)
    first_half = drive(seam - 600_000, 20, 15.0, points=21)
    first_half.points = full.points[:12]
    (merged,) = merge_seams([first_half, full], {seam})
    assert merged.distance_km == 15.0
    assert [p[0] for p in merged.points] == [p[0] for p in full.points]


# --- Simplification and series -----------------------------------------------------------


def test_simplify_keeps_corners_and_budget() -> None:
    """Straight runs collapse first; the corner and the ends survive; the budget holds."""
    straight = [(i, 47.5 + i * 0.0001, 19.0, 50.0, None, None) for i in range(50)]
    corner = [(50 + i, 47.505, 19.0 + i * 0.0001, 50.0, None, None) for i in range(50)]
    route = straight + corner
    (kept,) = simplify_routes([route], 3)
    assert kept[0] is route[0] and kept[-1] is route[-1]
    assert len(kept) == 3
    assert abs(kept[1][1] - 47.5049) < 0.0002  # the corner
    assert simplify_routes([route], 500) == [route]  # under budget: unchanged

    wiggly = [
        [
            (i, 47.5 + math.sin(i / 3) * 0.001, 19.0 + i * 0.0002, 50.0, None, None)
            for i in range(400)
        ]
        for _ in range(3)
    ]
    simplified = simplify_routes(wiggly, 200)
    assert sum(len(r) for r in simplified) <= 200 + 2 * len(wiggly)
    assert all(r[0] is w[0] and r[-1] is w[-1] for r, w in zip(simplified, wiggly, strict=True))


def test_speed_series() -> None:
    """Stops read 0 km/h, drives min/max per bucket, silence is null."""
    start, end = ms(2026, 11, 12), ms(2026, 11, 12, 1)  # one hour, 60 one-minute buckets
    segments = [
        stop(start, start + 10 * 60_000),
        drive(start + 10 * 60_000, 10, 8.0, points=11, kmh=48),
    ]
    series = speed_series(segments, start, end, buckets=60)
    assert series["max"][0] == 0.0 and series["min"][5] == 0.0
    assert series["max"][15] == 48.0
    assert series["max"][45] is None  # nothing reported in the last half hour
    assert series["alt"][15] is not None
    assert len(series["t"]) == 60 and series["t"][1] - series["t"][0] == 60_000


# --- Response -----------------------------------------------------------------------------


def make_data() -> TripData:
    day = ms(2026, 11, 12)
    segments = [
        stop(day - 3_600_000, day + 8 * 3_600_000),  # continues from the previous day
        drive(day + 8 * 3_600_000, 29, 23.08, points=30, kmh=60),
        stop(day + 8 * 3_600_000 + 29 * 60_000, day + 12 * 3_600_000, place="Work"),
    ]
    total = TripStats(distance_km=23.08, drive_s=29 * 60, avg_kmh=47.75, stops=2, drives=1)
    days = [JournalDay(start=day, end=day + 86_399_999, stats=total)]
    events = [
        TrackerEvent(tracker_id=1, name="ACC_On", timestamp=datetime(2026, 11, 12, 8, tzinfo=TZ))
    ]
    return TripData(total=total, days=days, segments=segments, events=events)


def test_build_response() -> None:
    """Stats, numbering, continuation flags, route and series are all present."""
    start, end = datetime(2026, 11, 12, tzinfo=TZ), datetime(2026, 11, 13, tzinfo=TZ)
    now = datetime(2026, 12, 1, tzinfo=TZ)
    response = build_response(make_data(), start=start, end=end, now=now, max_points=10)
    stats = response["stats"]
    assert stats["distance_km"] == 23.08 and stats["drives"] == 1 and stats["days"] == 1
    assert stats["max_kmh"] == 70.0
    assert stats["longest_drive_km"] == 23.08 and stats["avg_drive_km"] == 23.08
    assert stats["driving_days"] == 1
    assert stats["first_departure"] == ms(2026, 11, 12, 8)
    # Stopped time is clipped to the day: 8 h before the drive + the stop after it.
    assert stats["stop_s"] == 8 * 3600 + (4 * 3600 - 29 * 60)
    kinds = [(s["kind"], s["number"]) for s in response["segments"]]
    assert kinds == [("stop", 1), ("drive", 1), ("stop", 2)]
    assert response["segments"][0]["continues_before"] is True
    assert response["segments"][2]["place"] == "Work"
    (route,) = response["route"]
    assert route["segment"] == 1 and len(route["points"]) <= 10
    assert len(route["points"][0]) == 6
    assert len(response["series"]["t"]) == 600
    assert response["events"] == [{"t": ms(2026, 11, 12, 8), "name": "ACC_On", "message": None}]

    lean = build_response(
        make_data(), start=start, end=end, now=now, include_route=False, include_events=False
    )
    assert "route" not in lean and "series" not in lean and "events" not in lean


def test_build_response_ends_the_current_stop_now() -> None:
    """IneTrack reports the current stop lasting until tomorrow: it ends now instead."""
    day = ms(2026, 12, 7)
    now = datetime(2026, 12, 7, 15, tzinfo=TZ)
    stats = TripStats(distance_km=5.0, drive_s=600, stops=1, drives=1)
    data = TripData(
        total=stats,
        days=[
            JournalDay(start=day, end=ms(2026, 12, 8) - 1, stats=stats),
            JournalDay(start=ms(2026, 12, 8), end=ms(2026, 12, 9) - 1, stats=TripStats()),
        ],
        segments=[
            drive(ms(2026, 12, 7, 7), 10, 5.0, points=5, kmh=40),
            stop(ms(2026, 12, 7, 7) + 600_000, ms(2026, 12, 8, 3)),
        ],
    )
    response = build_response(
        data,
        start=datetime(2026, 12, 7, tzinfo=TZ),
        end=datetime(2026, 12, 14, tzinfo=TZ),
        now=now,
    )
    drive_out, current = response["segments"]
    assert current["end"] == ms(2026, 12, 7, 15) and current["ongoing"] is True
    assert current["continues_after"] is False
    assert drive_out["ongoing"] is False
    assert [d["start"] for d in response["days"]] == [day]  # no empty day from the future
    assert response["stats"]["stop_s"] == 8 * 3600 - 600
    series = response["series"]
    later = [v for t, v in zip(series["t"], series["max"], strict=True) if t > ms(2026, 12, 7, 16)]
    assert later and all(v is None for v in later)


# --- Fetching -----------------------------------------------------------------------------


def fake_client() -> MagicMock:
    client = MagicMock()
    client.get_journal = AsyncMock(
        side_effect=lambda tid, a, b, tz: (
            TripStats(distance_km=10, drive_s=1200, stops=3, drives=2, wait_s=600),
            [JournalDay(start=a, end=b, stats=TripStats(distance_km=10, drive_s=1200))],
        )
    )
    client.get_segments = AsyncMock(
        side_effect=lambda tid, a, b, with_reports: [drive(a + 3_600_000, 30, 20.0)]
    )
    client.get_events = AsyncMock(
        return_value=[
            TrackerEvent(
                tracker_id=1, name="KeyEvent", timestamp=datetime(2026, 11, 12, tzinfo=TZ)
            ),
            TrackerEvent(
                tracker_id=1, name="ACC_On", timestamp=datetime(2026, 11, 12, 1, tzinfo=TZ)
            ),
        ]
    )
    return client


async def test_fetch_week_uses_one_journal_call_and_caches() -> None:
    """A short past range: one journal call, Monday-aligned weeks, then all from cache."""
    client, cache = fake_client(), TripCache()
    start, end = datetime(2026, 11, 11, tzinfo=TZ), datetime(2026, 11, 19, tzinfo=TZ)
    now = datetime(2026, 12, 9, tzinfo=TZ)
    kwargs = {
        "tracker_id": 1,
        "start": start,
        "end": end,
        "now": now,
        "time_zone": "Europe/Budapest",
    }
    data = await async_fetch_trips(client, cache, **kwargs)

    client.get_journal.assert_called_once_with(
        1, ms(2026, 11, 11), ms(2026, 11, 19) - 1, "Europe/Budapest"
    )
    assert [c.args[1] for c in client.get_segments.call_args_list] == [
        ms(2026, 11, 9),
        ms(2026, 11, 16),
    ]
    # Only drives inside the range are kept (the Nov 9 one starts before it).
    assert [s.start for s in data.segments] == [ms(2026, 11, 16, 1)]
    assert [e.name for e in data.events] == ["ACC_On"]  # KeyEvent noise dropped
    # 8 days is over the 7-day limit for all events: ignition/connection only.
    assert client.get_events.call_args.args[3] == STATE_EVENT_NAMES

    await async_fetch_trips(client, cache, **kwargs)
    assert client.get_journal.call_count == 1
    assert client.get_segments.call_count == 2
    assert client.get_events.call_count == 1

    # A week or less gets every event type.
    await async_fetch_trips(client, cache, **(kwargs | {"end": datetime(2026, 11, 18, tzinfo=TZ)}))
    assert client.get_events.call_args.args[3] is None


async def test_fetch_long_range_sums_months() -> None:
    """Over 62 days: monthly journal calls summed; only ignition/connection events."""
    client, cache = fake_client(), TripCache()
    start, end = datetime(2026, 1, 1, tzinfo=TZ), datetime(2026, 4, 1, tzinfo=TZ)
    data = await async_fetch_trips(
        client,
        cache,
        tracker_id=1,
        start=start,
        end=end,
        now=datetime(2026, 12, 9, tzinfo=TZ),
        time_zone="Europe/Budapest",
    )
    assert client.get_journal.call_count == 3
    assert data.total.distance_km == 30
    assert data.total.drives == 6 and data.total.stops == 9
    assert data.total.avg_kmh == pytest.approx(30 / (3600 / 3600))
    assert client.get_events.call_args.args[3] == STATE_EVENT_NAMES


async def test_fetch_current_week_reads_until_now() -> None:
    """The current week is read up to now and only cached briefly; future weeks are skipped."""
    client, cache = fake_client(), TripCache()
    now = datetime(2026, 12, 9, 15, tzinfo=TZ)
    kwargs = {"tracker_id": 1, "now": now, "time_zone": "Europe/Budapest", "include_events": False}
    await async_fetch_trips(
        client,
        cache,
        start=datetime(2026, 12, 1, tzinfo=TZ),
        end=datetime(2027, 1, 1, tzinfo=TZ),
        **kwargs,
    )
    calls = client.get_segments.call_args_list
    assert [c.args[1] for c in calls] == [ms(2026, 11, 30), ms(2026, 12, 7)]
    assert calls[-1].args[2] == int(now.timestamp() * 1000) - 1
    client.get_events.assert_not_called()
    # The journal stops at the end of today (no phantom stop "until tomorrow").
    client.get_journal.assert_called_once_with(
        1, ms(2026, 12, 1), ms(2026, 12, 10) - 1, "Europe/Budapest"
    )

    # Nothing to ask the journal about a period that has not started yet.
    data = await async_fetch_trips(
        client,
        cache,
        start=datetime(2026, 12, 10, tzinfo=TZ),
        end=datetime(2026, 12, 11, tzinfo=TZ),
        **kwargs,
    )
    assert client.get_journal.call_count == 1
    assert data.total.distance_km == 0 and data.days == [] and data.segments == []


async def test_fetch_drops_filler_before_the_first_report() -> None:
    """The stop IneTrack makes up for the time before a tracker's first report is no data."""
    week, first_drive = ms(2026, 8, 24), ms(2026, 8, 26, 12)
    kwargs = {
        "tracker_id": 1,
        "start": datetime(2026, 8, 24, tzinfo=TZ),
        "end": datetime(2026, 8, 31, tzinfo=TZ),
        "now": datetime(2026, 12, 9, tzinfo=TZ),
        "time_zone": "Europe/Budapest",
        "include_events": False,
    }
    day = 86_400_000
    client = fake_client()
    client.get_journal = AsyncMock(
        return_value=(
            TripStats(distance_km=5, drive_s=600, stops=4, drives=1),
            [  # one filler "stop" a day until the first report, as IneTrack counts it
                JournalDay(start=week, end=week + day - 1, stats=TripStats(stops=1)),
                JournalDay(start=week + day, end=week + 2 * day - 1, stats=TripStats(stops=1)),
                JournalDay(start=week + 2 * day, end=week + 3 * day - 1, stats=TripStats(stops=2)),
            ],
        )
    )
    client.get_segments = AsyncMock(
        return_value=[stop(week, first_drive), drive(first_drive, 10, 5)]
    )
    data = await async_fetch_trips(client, TripCache(), **kwargs)
    assert [s.kind for s in data.segments] == ["drive"]
    assert data.total.stops == 1
    assert [d.stats.stops for d in data.days] == [0, 0, 1]

    # A stop that really began before the window comes back whole and stays.
    client.get_segments = AsyncMock(
        return_value=[stop(week - 3_600_000, first_drive), drive(first_drive, 10, 5)]
    )
    data = await async_fetch_trips(client, TripCache(), **kwargs)
    assert [s.kind for s in data.segments] == ["stop", "drive"]
    assert data.total.stops == 4


# --- The action ---------------------------------------------------------------------------


@pytest.fixture
def trips_client(mock_client: MagicMock) -> MagicMock:
    """The mocked API client with trip history responses."""
    fake = fake_client()
    mock_client.get_journal = fake.get_journal
    mock_client.get_segments = fake.get_segments
    mock_client.get_events = fake.get_events
    return mock_client


async def _setup(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    await hass.config.async_set_time_zone("Europe/Budapest")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


async def test_get_trips_action(
    hass: HomeAssistant, trips_client: MagicMock, config_entry: MockConfigEntry
) -> None:
    """The action resolves the entity to its tracker and returns the trip data."""
    await _setup(hass, config_entry)
    response = await hass.services.async_call(
        DOMAIN,
        "get_trips",
        {
            "entity_id": "device_tracker.mazda6",
            "start": "2026-11-11T00:00:00+01:00",
            "end": "2026-11-19T00:00:00+01:00",
        },
        blocking=True,
        return_response=True,
    )
    assert response["tracker"]["name"] == "Mazda6"
    assert response["start"] == "2026-11-11T00:00:00+01:00"
    assert response["time_zone"] == "Europe/Budapest"
    assert response["stats"]["distance_km"] == 10
    assert {"days", "segments", "route", "series", "events"} <= response.keys()
    tracker_id, start_ms, end_ms, time_zone = trips_client.get_journal.call_args.args
    assert tracker_id == TRACKER_B
    assert (start_ms, end_ms) == (ms(2026, 11, 11), ms(2026, 11, 19) - 1)
    assert time_zone == "Europe/Budapest"


@pytest.mark.parametrize(
    ("data", "key"),
    [
        ({"entity_id": "device_tracker.mazda6"}, "period_or_range"),
        (
            {
                "entity_id": "device_tracker.mazda6",
                "start": "2026-11-12T00:00:00",
                "end": "2026-11-11T00:00:00",
            },
            "end_before_start",
        ),
        (
            {
                "entity_id": "device_tracker.mazda6",
                "start": "2025-01-01T00:00:00",
                "end": "2026-03-01T00:00:00",
            },
            "range_too_long",
        ),
        ({"entity_id": "sun.sun", "period": "today"}, "unknown_entity"),
        ({"device_id": "nope", "period": "today"}, "unknown_device"),
    ],
)
async def test_get_trips_validation(
    hass: HomeAssistant,
    trips_client: MagicMock,
    config_entry: MockConfigEntry,
    data: dict,
    key: str,
) -> None:
    """Bad input is rejected with a translated validation error."""
    await _setup(hass, config_entry)
    with pytest.raises(ServiceValidationError) as err:
        await hass.services.async_call(
            DOMAIN, "get_trips", data, blocking=True, return_response=True
        )
    assert err.value.translation_key == key


async def test_get_trips_api_error(
    hass: HomeAssistant, trips_client: MagicMock, config_entry: MockConfigEntry
) -> None:
    """API failures surface as a HomeAssistantError."""
    await _setup(hass, config_entry)
    trips_client.get_journal.side_effect = InetrackApiError("GetJournal", "boom", status=500)
    with pytest.raises(HomeAssistantError) as err:
        await hass.services.async_call(
            DOMAIN,
            "get_trips",
            {"entity_id": "device_tracker.mazda6", "period": "yesterday"},
            blocking=True,
            return_response=True,
        )
    assert err.value.translation_key == "api_error"
