"""Trip history for a period: fetching with a cache, statistics and route simplification.

Nothing here touches Home Assistant entities: :func:`async_fetch_trips` reads the
IneTrack API (journal stats, drives/stops with route points, events) and
:func:`build_response` turns that into the compact JSON the history card and the
``inetrack.get_trips`` action return. ``build_response`` is CPU-bound for long
periods, so callers run it in an executor.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Hashable, Iterable
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
import math
import time
from typing import Any

from .api import InetrackApiClient, JournalDay, RoutePoint, TrackerEvent, TripSegment, TripStats

PERIODS = (
    "today",
    "yesterday",
    "this_week",
    "last_week",
    "this_month",
    "last_month",
    "this_year",
    "last_year",
    "last_7_days",
    "last_30_days",
)
MAX_RANGE = timedelta(days=366)
DEFAULT_MAX_POINTS = 3000
SERIES_BUCKETS = 600

# Stats come from one GetJournal call up to this length, so they match the IneTrack
# apps exactly; longer periods sum monthly calls.
SINGLE_JOURNAL_MAX = timedelta(days=62)
# Data of windows that ended longer ago than this no longer changes.
FINAL_AFTER = timedelta(hours=2)
LIVE_TTL = 60.0  # seconds a not-yet-final window stays cached
CACHE_SIZE = 256
MAX_CONCURRENCY = 3
# Events: everything (minus noise) for short periods, ignition/connection for long ones.
ALL_EVENTS_MAX_RANGE = timedelta(days=7)
NOISE_EVENTS = frozenset({"KeyEvent"})
STATE_EVENT_NAMES = ("ACC_On", "ACC_Off", "connected", "disconnected", "trackerKicked")


def _ms(moment: datetime) -> int:
    return int(moment.timestamp() * 1000)


def _midnight(day: date, tz: Any) -> datetime:
    """Local midnight of ``day`` (zoneinfo picks the right DST offset)."""
    return datetime(day.year, day.month, day.day, tzinfo=tz)


def _month_start(day: date) -> date:
    return day.replace(day=1)


def _next_month(day: date) -> date:
    return (day.replace(day=1) + timedelta(days=32)).replace(day=1)


def resolve_period(period: str, now: datetime) -> tuple[datetime, datetime]:
    """Start (inclusive) and end (exclusive) of a named period, in ``now``'s time zone.

    Weeks start on Monday.
    """
    tz = now.tzinfo
    today = now.date()
    if period == "today":
        first, last = today, today + timedelta(days=1)
    elif period == "yesterday":
        first, last = today - timedelta(days=1), today
    elif period in ("this_week", "last_week"):
        monday = today - timedelta(days=today.weekday())
        if period == "last_week":
            monday -= timedelta(days=7)
        first, last = monday, monday + timedelta(days=7)
    elif period == "this_month":
        first, last = _month_start(today), _next_month(today)
    elif period == "last_month":
        last = _month_start(today)
        first = _month_start(last - timedelta(days=1))
    elif period == "this_year":
        first, last = date(today.year, 1, 1), date(today.year + 1, 1, 1)
    elif period == "last_year":
        first, last = date(today.year - 1, 1, 1), date(today.year, 1, 1)
    elif period == "last_7_days":
        first, last = today - timedelta(days=6), today + timedelta(days=1)
    elif period == "last_30_days":
        first, last = today - timedelta(days=29), today + timedelta(days=1)
    else:
        raise ValueError(f"Unknown period: {period}")
    return _midnight(first, tz), _midnight(last, tz)


def week_chunks(start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    """Monday-aligned weeks covering ``[start, end)``, so views share cache entries."""
    tz = start.tzinfo
    monday = start.date() - timedelta(days=start.weekday())
    chunks: list[tuple[datetime, datetime]] = []
    current = _midnight(monday, tz)
    while current < end:
        following = _midnight(current.date() + timedelta(days=7), tz)
        chunks.append((current, following))
        current = following
    return chunks


def month_chunks(start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    """Calendar months covering ``[start, end)``, clipped to it."""
    tz = start.tzinfo
    chunks: list[tuple[datetime, datetime]] = []
    current = start
    while current < end:
        following = min(end, _midnight(_next_month(current.date()), tz))
        chunks.append((current, following))
        current = following
    return chunks


class TripCache:
    """Small LRU cache. Entries of windows that are final never expire."""

    def __init__(self, size: int = CACHE_SIZE) -> None:
        """Initialize the cache."""
        self._size = size
        self._data: OrderedDict[Hashable, tuple[float | None, Any]] = OrderedDict()

    def get(self, key: Hashable) -> Any | None:
        """Return a cached value, or None when missing or expired."""
        item = self._data.get(key)
        if item is None:
            return None
        expires, value = item
        if expires is not None and time.monotonic() > expires:
            del self._data[key]
            return None
        self._data.move_to_end(key)
        return value

    def put(self, key: Hashable, value: Any, *, final: bool) -> None:
        """Store a value; non-final values expire after ``LIVE_TTL`` seconds."""
        self._data[key] = (None if final else time.monotonic() + LIVE_TTL, value)
        self._data.move_to_end(key)
        while len(self._data) > self._size:
            self._data.popitem(last=False)

    async def get_or_fetch(
        self, key: Hashable, fetch: Callable[[], Awaitable[Any]], *, final: bool
    ) -> Any:
        """Return the cached value or fetch, store and return it."""
        value = self.get(key)
        if value is None:
            value = await fetch()
            self.put(key, value, final=final)
        return value


@dataclass(slots=True)
class TripData:
    """Everything fetched for one tracker and period."""

    total: TripStats
    days: list[JournalDay]
    segments: list[TripSegment]
    events: list[TrackerEvent] = field(default_factory=list)


def _sum_stats(parts: Iterable[TripStats]) -> TripStats:
    total = TripStats()
    stops = drives = 0
    wait = 0.0
    for part in parts:
        total.distance_km += part.distance_km
        total.drive_s += part.drive_s
        stops += part.stops or 0
        drives += part.drives or 0
        wait += part.wait_s or 0.0
    total.stops, total.drives, total.wait_s = stops, drives, wait
    if total.drive_s > 0:
        total.avg_kmh = total.distance_km / (total.drive_s / 3600)
    return total


def merge_seams(segments: list[TripSegment], seams: set[int]) -> list[TripSegment]:
    """Stitch the segments of consecutive chunks into one list.

    IneTrack returns a segment whole even past the requested window, so a stop
    spanning a chunk boundary comes back from both chunks (overlapping copies).
    A segment may also be cut exactly at a boundary (``seams``, ms) into two
    touching halves. Both cases are joined into one segment.
    """
    merged: list[TripSegment] = []
    for segment in sorted(segments, key=lambda s: (s.start, s.end)):
        previous = merged[-1] if merged else None
        if previous is None or previous.kind != segment.kind:
            merged.append(segment)
            continue
        overlapping = segment.start < previous.end - 1000
        cut_at_seam = abs(segment.start - previous.end) <= 1000 and any(
            abs(previous.end - seam) <= 1000 for seam in seams
        )
        if not (overlapping or cut_at_seam):
            merged.append(segment)
            continue
        if overlapping:  # the same segment seen from two windows: take the union
            by_time = {point[0]: point for point in previous.points + segment.points}
            points = [by_time[stamp] for stamp in sorted(by_time)]
            distance = max(previous.distance_km, segment.distance_km)
        else:  # two halves
            points = previous.points + segment.points
            distance = previous.distance_km + segment.distance_km
        start, end = min(previous.start, segment.start), max(previous.end, segment.end)
        duration_h = (end - start) / 3_600_000
        later = segment if segment.end >= previous.end else previous
        merged[-1] = replace(
            previous,
            start=start,
            end=end,
            estimated=previous.estimated and segment.estimated,
            distance_km=distance,
            avg_kmh=distance / duration_h if previous.kind == "drive" and duration_h else None,
            max_kmh=max(
                (v for v in (previous.max_kmh, segment.max_kmh) if v is not None),
                default=None,
            ),
            end_point=later.end_point,
            place=previous.place or segment.place,
            points=points,
        )
    return merged


def _before_first_report(segment: TripSegment, window_start: int) -> bool:
    """Whether a segment is IneTrack's filler for the time before a tracker's first report.

    A real stop that began before the requested window comes back whole, with its
    real start. When the tracker has no earlier data at all, IneTrack instead
    reports a stop starting exactly at the window start (and at a made-up place):
    that time has no data rather than being a stop.
    """
    return segment.kind == "stop" and segment.start == window_start


async def async_fetch_trips(
    client: InetrackApiClient,
    cache: TripCache,
    *,
    tracker_id: int,
    start: datetime,
    end: datetime,
    now: datetime,
    time_zone: str,
    include_route: bool = True,
    include_events: bool = True,
) -> TripData:
    """Read journal stats, drives/stops and events of ``[start, end)`` for a tracker."""
    semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
    final_before = now - FINAL_AFTER

    async def limited(fetch: Callable[[], Awaitable[Any]]) -> Any:
        async with semaphore:
            return await fetch()

    def journal(a: datetime, b: datetime) -> Awaitable[tuple[TripStats, list[JournalDay]]]:
        return cache.get_or_fetch(
            ("journal", tracker_id, _ms(a), _ms(b)),
            lambda: limited(lambda: client.get_journal(tracker_id, _ms(a), _ms(b) - 1, time_zone)),
            final=b <= final_before,
        )

    def segments(a: datetime, b: datetime) -> Awaitable[list[TripSegment]]:
        # The current week is only read up to now; the API has nothing later anyway.
        stop = min(b, now)
        return cache.get_or_fetch(
            ("segments", tracker_id, _ms(a), include_route),
            lambda: limited(
                lambda: client.get_segments(
                    tracker_id, _ms(a), _ms(stop) - 1, with_reports=include_route
                )
            ),
            final=b <= final_before,
        )

    async def events() -> list[TrackerEvent]:
        names = None if end - start <= ALL_EVENTS_MAX_RANGE else STATE_EVENT_NAMES
        found = await cache.get_or_fetch(
            ("events", tracker_id, _ms(start), _ms(end)),
            lambda: limited(lambda: client.get_events(tracker_id, _ms(start), _ms(end) - 1, names)),
            final=end <= final_before,
        )
        return [event for event in found if event.name not in NOISE_EVENTS]

    # IneTrack stretches the current stop hours into the future; a journal that
    # reaches into tomorrow would count that phantom part as one more stop.
    tz = start.tzinfo
    journal_end = min(end, _midnight(now.astimezone(tz).date() + timedelta(days=1), tz))
    journal_windows: list[tuple[datetime, datetime]] = []
    if start < journal_end:
        journal_windows = (
            [(start, journal_end)]
            if journal_end - start <= SINGLE_JOURNAL_MAX
            else month_chunks(start, journal_end)
        )
    weeks = [week for week in week_chunks(start, end) if week[0] < now]
    results = await asyncio.gather(
        asyncio.gather(*(journal(a, b) for a, b in journal_windows)),
        asyncio.gather(*(segments(a, b) for a, b in weeks)),
        events() if include_events else asyncio.sleep(0, result=[]),
    )
    journals, weekly, found_events = results

    total = journals[0][0] if len(journals) == 1 else _sum_stats(part[0] for part in journals)
    days = [day for part in journals for day in part[1]]
    seams = {_ms(b) for _a, b in weeks[:-1]}
    all_segments = merge_seams([s for week in weekly for s in week], seams)
    if weeks and all_segments and _before_first_report(all_segments[0], _ms(weeks[0][0])):
        filler_end = all_segments[0].end
        all_segments = all_segments[1:]
        # The journal counts that filler as a stop on every day it touches.
        touched = [day.start < filler_end for day in days]
        days = [
            replace(day, stats=replace(day.stats, stops=max(0, (day.stats.stops or 0) - 1)))
            if hit
            else day
            for day, hit in zip(days, touched, strict=True)
        ]
        total = replace(total, stops=max(0, (total.stops or 0) - sum(touched)))
    start_ms, end_ms = _ms(start), _ms(end)
    in_range = [s for s in all_segments if s.start < end_ms and s.end > start_ms]
    return TripData(total=total, days=days, segments=in_range, events=found_events)


# --- Route simplification ------------------------------------------------------------


def _importance(points: list[RoutePoint]) -> list[float]:
    """Ramer-Douglas-Peucker importance of every point (meters).

    RDP with tolerance ``eps`` keeps exactly the points whose importance is above
    ``eps``, so one pass ranks all points and any point budget can then be met
    by keeping the most important ones.
    """
    count = len(points)
    importance = [0.0] * count
    if count == 0:
        return importance
    importance[0] = importance[-1] = math.inf
    if count < 3:
        return importance
    lat0 = math.radians(sum(p[1] for p in points) / count)
    xs = [p[2] * 111_320.0 * math.cos(lat0) for p in points]
    ys = [p[1] * 110_540.0 for p in points]
    stack = [(0, count - 1, math.inf)]
    while stack:
        first, last, ceiling = stack.pop()
        if last - first < 2:
            continue
        x1, y1, x2, y2 = xs[first], ys[first], xs[last], ys[last]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy)
        best, best_index = -1.0, first + 1
        for index in range(first + 1, last):
            if length == 0:
                distance = math.hypot(xs[index] - x1, ys[index] - y1)
            else:
                distance = abs(dy * xs[index] - dx * ys[index] + x2 * y1 - y2 * x1) / length
            if distance > best:
                best, best_index = distance, index
        value = min(best, ceiling)
        importance[best_index] = value
        stack.append((first, best_index, value))
        stack.append((best_index, last, value))
    return importance


def simplify_routes(routes: list[list[RoutePoint]], max_points: int) -> list[list[RoutePoint]]:
    """Keep at most ``max_points`` points over all routes (always each route's ends)."""
    total = sum(len(route) for route in routes)
    if total <= max_points:
        return routes
    # Rank by importance and take exactly the budget (a threshold would keep every
    # tied point, e.g. all of a perfectly straight drive).
    ranked = sorted(
        (
            (value, route_index, point_index)
            for route_index, route in enumerate(routes)
            for point_index, value in enumerate(_importance(route))
        ),
        key=lambda item: item[0],
        reverse=True,
    )
    keep: list[set[int]] = [{0, len(route) - 1} if route else set() for route in routes]
    for _value, route_index, point_index in ranked[: max(0, max_points)]:
        keep[route_index].add(point_index)
    return [[route[i] for i in sorted(kept)] for route, kept in zip(routes, keep, strict=True)]


def speed_series(
    segments: list[TripSegment],
    start_ms: int,
    end_ms: int,
    buckets: int = SERIES_BUCKETS,
    *,
    visible_end: int | None = None,
) -> dict[str, list[Any]]:
    """Min/max speed and average altitude per time bucket for the speed chart.

    Buckets inside a stop read 0 km/h; buckets with no data at all are null, so
    the chart shows gaps where the tracker was silent. Nothing is drawn after
    ``visible_end`` (now), even if the current stop is reported to last longer.
    """
    width = max(1, (end_ms - start_ms) / buckets)
    low: list[float | None] = [None] * buckets
    high: list[float | None] = [None] * buckets
    alt_sum = [0.0] * buckets
    alt_count = [0] * buckets
    stop_until = end_ms if visible_end is None else min(end_ms, visible_end)
    for segment in segments:
        if segment.kind == "stop":
            if segment.start >= stop_until or segment.end <= start_ms:
                continue
            first = max(0, int((segment.start - start_ms) / width))
            last = min(buckets - 1, int((min(segment.end, stop_until) - 1 - start_ms) / width))
            for index in range(first, last + 1):
                low[index] = 0.0 if low[index] is None else min(low[index], 0.0)
                high[index] = 0.0 if high[index] is None else high[index]
            continue
        for stamp, _lat, _lng, kmh, alt, _heading in segment.points:
            if not start_ms <= stamp < end_ms:
                continue
            index = min(buckets - 1, int((stamp - start_ms) / width))
            if kmh is not None:
                low[index] = kmh if low[index] is None else min(low[index], kmh)
                high[index] = kmh if high[index] is None else max(high[index], kmh)
            if alt is not None:
                alt_sum[index] += alt
                alt_count[index] += 1
    return {
        "t": [round(start_ms + i * width) for i in range(buckets)],
        "min": [None if v is None else round(v, 1) for v in low],
        "max": [None if v is None else round(v, 1) for v in high],
        "alt": [round(alt_sum[i] / alt_count[i]) if alt_count[i] else None for i in range(buckets)],
    }


def _round(value: float | None, digits: int) -> float | int | None:
    if value is None:
        return None
    return round(value) if digits == 0 else round(value, digits)


def _stats_dict(total: TripStats) -> dict[str, Any]:
    return {
        "distance_km": round(total.distance_km, 2),
        "drive_s": round(total.drive_s),
        "avg_kmh": _round(total.avg_kmh, 2),  # the IneTrack apps show 2 decimals
        "stops": total.stops,
        "drives": total.drives,
    }


def build_response(
    data: TripData,
    *,
    start: datetime,
    end: datetime,
    now: datetime,
    max_points: int = DEFAULT_MAX_POINTS,
    include_route: bool = True,
    include_events: bool = True,
) -> dict[str, Any]:
    """Turn fetched trip data into the JSON the history card uses.

    Times are epoch milliseconds, distances km, speeds km/h, durations seconds.
    """
    start_ms, end_ms, now_ms = _ms(start), _ms(end), _ms(now)
    visible_end = min(end_ms, now_ms)
    drives = [s for s in data.segments if s.kind == "drive"]
    stops = [s for s in data.segments if s.kind == "stop"]

    segments_out: list[dict[str, Any]] = []
    numbers = {"drive": 0, "stop": 0, "unknown": 0}
    for index, segment in enumerate(data.segments):
        numbers[segment.kind] += 1
        segments_out.append(
            {
                "id": index,
                "kind": segment.kind,
                "number": numbers[segment.kind],
                "start": segment.start,
                # IneTrack stretches the current segment hours into the future.
                "end": min(segment.end, now_ms),
                "ongoing": segment.end > now_ms,
                "estimated": segment.estimated,
                "distance_km": round(segment.distance_km, 2),
                "avg_kmh": _round(segment.avg_kmh, 1) if segment.kind == "drive" else None,
                "max_kmh": _round(segment.max_kmh, 1) if segment.kind == "drive" else None,
                "from": segment.start_point,
                "to": segment.end_point,
                "place": segment.place,
                "continues_before": segment.start < start_ms,
                "continues_after": min(segment.end, now_ms) > end_ms,
            }
        )

    def clipped(segment: TripSegment) -> float:
        return max(0, min(segment.end, visible_end) - max(segment.start, start_ms)) / 1000

    longest = max(drives, key=lambda s: s.distance_km, default=None)
    total = data.total
    stats = _stats_dict(total) | {
        "days": (end.date() - start.date()).days,
        "stop_s": round(sum(clipped(s) for s in stops)),
        "max_kmh": _round(max((s.max_kmh or 0 for s in drives), default=None), 1),
        "longest_drive_km": round(longest.distance_km, 2) if longest else None,
        "longest_drive_s": round(longest.duration_s) if longest else None,
        "avg_drive_km": round(total.distance_km / total.drives, 2) if total.drives else None,
        "first_departure": drives[0].start if drives else None,
        "last_arrival": drives[-1].end if drives else None,
        "driving_days": sum(1 for day in data.days if day.stats.distance_km > 0),
    }

    response: dict[str, Any] = {
        "stats": stats,
        "days": [
            {"start": day.start, "end": day.end} | _stats_dict(day.stats)
            for day in data.days
            if day.start <= now_ms  # no empty days from the future
        ],
        "segments": segments_out,
    }
    if include_route:
        drive_ids = [i for i, s in enumerate(data.segments) if s.kind == "drive" and s.points]
        routes = simplify_routes([data.segments[i].points for i in drive_ids], max_points)
        response["route"] = [
            {
                "segment": segment_id,
                "points": [
                    [
                        t,
                        round(lat, 6),
                        round(lng, 6),
                        _round(kmh, 1),
                        _round(alt, 0),
                        _round(hdg, 0),
                    ]
                    for t, lat, lng, kmh, alt, hdg in points
                ],
            }
            for segment_id, points in zip(drive_ids, routes, strict=True)
        ]
        response["series"] = speed_series(data.segments, start_ms, end_ms, visible_end=visible_end)
    if include_events:
        response["events"] = [
            {"t": _ms(event.timestamp), "name": event.name, "message": event.message}
            for event in data.events
            if event.timestamp is not None
        ]
    return response
