"""Async client for the IneTrack developer API.

API description: https://api.inetrack.com (command browser)
JSON schema:     https://api.inetrack.com/apischema

Every call is an HTTP GET to ``/api`` with the command name and its parameters
in the query string, authenticated with the ``apikey`` parameter::

    /api?command=GetLastReports&deviceIds=1,2&positionType=POSITION&apikey=...

Nested parameters are flattened with dots (``searchParameters.deviceId=1``) and
array parameters are joined with commas. Every response is a JSON object with
``success``, ``message`` and ``errorId`` plus command-specific fields.

Notes from testing against the live API (November 2026):

* ``GetLastReports``, ``GetExtendedDataList``, ``GetLastOneStatusData`` and
  ``GetLastOneDeviceEvents`` work with an API key.
* The object list commands (``ListUserDevices``, ``GetTrackersByIds``,
  ``ListStatusDataRules``, ...) and ``GetConnectionStates`` answer HTTP 500 for
  every request, so tracker IDs have to be entered by the user.
* An unknown key gives HTTP 403 "Forbidden" on the working commands (and also
  when the tracker ID does not belong to the account).

Units: distances are km and timestamps epoch milliseconds, but **speeds are
knots** (e.g. a highway maximum of 78.3 is 145 km/h). Speeds are converted to
km/h when parsed, so everything outside this module works in km/h.

This module deliberately has no Home Assistant imports, so it can be used (and
tested) on its own.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
import logging
import re
from typing import Any

import aiohttp

_LOGGER = logging.getLogger(__name__)

DEFAULT_BASE_URL = "https://api.inetrack.com"
REQUEST_TIMEOUT = 30

POSITION_TYPE_POSITION = "POSITION"
POSITION_TYPE_POI = "POI"
POSITION_TYPE_REVERSE_GEOCODE = "REVERSE_GEOCODE"

KNOTS_TO_KMH = 1.852


class InetrackError(Exception):
    """Base class for IneTrack errors."""


class InetrackConnectionError(InetrackError):
    """The API could not be reached."""


class InetrackAuthError(InetrackError):
    """The API key (or the tracker ID) was rejected."""


class InetrackApiError(InetrackError):
    """The API answered, but reported a failure."""

    def __init__(
        self,
        command: str,
        message: str,
        error_id: int | None = None,
        status: int | None = None,
    ) -> None:
        """Initialize the error."""
        super().__init__(f"{command} failed: {message} (HTTP {status}, errorId {error_id})")
        self.command = command
        self.message = message
        self.error_id = error_id
        self.status = status


def _encode_params(params: Mapping[str, Any], prefix: str = "") -> dict[str, str]:
    """Flatten command parameters into query string values."""
    encoded: dict[str, str] = {}
    for key, value in params.items():
        if value is None:
            continue
        name = f"{prefix}{key}"
        if isinstance(value, Mapping):
            encoded.update(_encode_params(value, f"{name}."))
        elif isinstance(value, bool):
            encoded[name] = "true" if value else "false"
        elif isinstance(value, (list, tuple, set, frozenset)):
            encoded[name] = ",".join(str(item) for item in value)
        else:
            encoded[name] = str(value)
    return encoded


def parse_tracker_ids(text: str) -> list[int]:
    """Read tracker IDs from text: plain numbers or app.inetrack.com URLs.

    ``https://app.inetrack.com/#home/devices?...route?trackerId=100001`` gives 100001.
    """
    ids: list[int] = []
    for part in re.split(r"[\s,;]+", text.strip()):
        if not part:
            continue
        found = re.findall(r"trackerId=(\d+)", part)
        if not found and part.isdigit():
            found = [part]
        for item in found:
            if int(item) not in ids:
                ids.append(int(item))
    return ids


def ms_to_datetime(value: Any) -> datetime | None:
    """Convert an IneTrack epoch timestamp to an aware datetime.

    Most timestamps are epoch milliseconds, but ``storageTimestamp`` is in
    nanoseconds, so the unit is inferred from the magnitude.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        stamp = float(value)
    except (TypeError, ValueError):
        return None
    if stamp <= 0:
        return None
    if stamp > 1e17:  # nanoseconds
        stamp /= 1e6
    elif stamp > 1e14:  # microseconds
        stamp /= 1e3
    elif stamp < 1e11:  # seconds
        stamp *= 1e3
    try:
        return datetime.fromtimestamp(stamp / 1000, tz=UTC)
    except (OverflowError, OSError, ValueError):
        return None


def _as_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def knots_to_kmh(value: float | None) -> float | None:
    """Convert an API speed (knots) to km/h."""
    return None if value is None else value * KNOTS_TO_KMH


def _poi_name(data: Mapping[str, Any]) -> str | None:
    """Name of the first POI (a plain or an "assisted" object with stringValues)."""
    for poi in data.get("pois") or []:
        if not isinstance(poi, Mapping):
            continue
        strings = poi.get("stringValues")
        name = poi.get("name") or (strings.get("name") if isinstance(strings, Mapping) else None)
        if name:
            return str(name)
    return None


def _address_text(address: Any) -> str | None:
    """Readable text of a ``GeocodedAddress`` object."""
    if not isinstance(address, Mapping):
        return None
    if address.get("displayAddress"):
        return str(address["displayAddress"])
    street = " ".join(str(part) for part in (address.get("road"), address.get("houseNum")) if part)
    parts = [address.get("postcode"), address.get("city"), street]
    return ", ".join(str(part) for part in parts if part) or None


@dataclass(slots=True)
class Tracker:
    """A tracker (device) of the account."""

    id: int
    name: str
    model: str | None = None
    serial: str | None = None
    expiration: datetime | None = None

    @classmethod
    def from_api(cls, item: Mapping[str, Any]) -> Tracker:
        """Build from a ``deviceDescriptor`` object."""
        device_id = int(item["id"])
        device_type = item.get("devicetype")
        return cls(
            id=device_id,
            name=str(item.get("displayName") or f"Tracker {device_id}"),
            model=(device_type.get("name") or None) if isinstance(device_type, Mapping) else None,
            serial=str(item["nativeID"]) if item.get("nativeID") else None,
            expiration=ms_to_datetime(item.get("expiration")),
        )


@dataclass(slots=True)
class Position:
    """The last reported position of a tracker (speed in km/h)."""

    latitude: float
    longitude: float
    altitude: float | None = None
    heading: float | None = None
    speed: float | None = None  # km/h (converted from the API's knots)
    accuracy: float | None = None
    timestamp: datetime | None = None
    poi: str | None = None
    address: str | None = None

    @property
    def place(self) -> str | None:
        """POI name if the position is inside one, otherwise the address."""
        return self.poi or self.address

    @classmethod
    def from_report_wrapper(cls, wrapper: Mapping[str, Any]) -> Position | None:
        """Build from a ``ReportWrapper`` object, if it has a fix."""
        report = wrapper.get("reportOrNull") or wrapper.get("report")
        if not isinstance(report, Mapping):
            return None
        latitude = _as_float(report.get("lat"))
        longitude = _as_float(report.get("lng"))
        if latitude is None or longitude is None:
            return None
        poi_or_address = wrapper.get("poiOrAddress")
        if not isinstance(poi_or_address, Mapping):
            poi_or_address = {}
        return cls(
            latitude=latitude,
            longitude=longitude,
            altitude=_as_float(report.get("alt")),
            heading=_as_float(report.get("heading")),
            speed=knots_to_kmh(_as_float(report.get("speed"))),
            accuracy=_as_float(report.get("accuracy")),
            timestamp=ms_to_datetime(report.get("creationTimestamp")),
            poi=_poi_name(poi_or_address),
            address=_address_text(poi_or_address.get("address") or wrapper.get("addressOrNull")),
        )


@dataclass(slots=True)
class Measurement:
    """The latest value of a named data series of a tracker."""

    name: str
    value: float | str | None
    timestamp: datetime | None


@dataclass(slots=True)
class TrackerEvent:
    """An event reported for a tracker (e.g. ``ACC_On``, ``connected``)."""

    tracker_id: int
    name: str
    timestamp: datetime | None
    message: str | None = None
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_wrapper(cls, wrapper: Mapping[str, Any]) -> TrackerEvent | None:
        """Build from a ``DeviceEventWrapper`` object."""
        event = wrapper.get("deviceEvent")
        if not isinstance(event, Mapping):
            event = wrapper
        tracker_id = wrapper.get("trackerId") or event.get("trackerId") or event.get("deviceId")
        name = wrapper.get("name") or event.get("name")
        if tracker_id is None or not name:
            return None
        return cls(
            tracker_id=int(tracker_id),
            name=str(name),
            timestamp=ms_to_datetime(
                event.get("creationTimestamp") or wrapper.get("creationTimestamp")
            ),
            message=event.get("message") or None,
            raw=dict(event),
        )


def coerce_value(value: Any) -> float | str | None:
    """Return numbers as float and keep anything else as text."""
    if value is None:
        return None
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    try:
        return float(text)
    except ValueError:
        return text


def _as_int(value: Any) -> int | None:
    number = _as_float(value)
    return None if number is None else int(number)


# IneTrack segment types -> our kinds. "*_NO_REPORTS" segments are inferred from
# the gap between reports (e.g. a sleeping tracker), so they are marked estimated.
SEGMENT_KINDS: dict[str, str] = {
    "DRIVING": "drive",
    "DRIVING_NO_REPORTS": "drive",
    "WAITING": "stop",
    "WAITING_NO_REPORTS": "stop",
}

# One route point: (epoch ms, latitude, longitude, km/h, altitude m, heading degrees).
type RoutePoint = tuple[int, float, float, float | None, float | None, float | None]


@dataclass(slots=True)
class TripSegment:
    """A drive or a stop, as segmented by IneTrack (``Segment``). Times are epoch ms."""

    kind: str  # "drive", "stop" or "unknown"
    start: int
    end: int
    estimated: bool = False
    distance_km: float = 0.0
    avg_kmh: float | None = None
    max_kmh: float | None = None
    start_point: tuple[float, float] | None = None
    end_point: tuple[float, float] | None = None
    place: str | None = None
    points: list[RoutePoint] = field(default_factory=list, repr=False)

    @property
    def duration_s(self) -> float:
        """Length of the segment in seconds."""
        return max(0, self.end - self.start) / 1000

    @classmethod
    def from_api(cls, item: Mapping[str, Any]) -> TripSegment | None:
        """Build from a ``Segment`` object, converting speeds from knots."""
        start, end = _as_int(item.get("start")), _as_int(item.get("stop"))
        if start is None or end is None:
            return None
        raw_type = str(item.get("type") or "")
        address = item.get("address")
        if not isinstance(address, Mapping):
            address = {}
        points: list[RoutePoint] = []
        for report in item.get("reportList") or []:
            if not isinstance(report, Mapping):
                continue
            stamp = _as_int(report.get("creationTimestamp"))
            lat, lng = _as_float(report.get("lat")), _as_float(report.get("lng"))
            if stamp is None or lat is None or lng is None:
                continue
            points.append(
                (
                    stamp,
                    lat,
                    lng,
                    knots_to_kmh(_as_float(report.get("speed"))),
                    _as_float(report.get("alt")),
                    _as_float(report.get("heading")),
                )
            )
        points.sort(key=lambda point: point[0])
        return cls(
            kind=SEGMENT_KINDS.get(raw_type, "unknown"),
            start=start,
            end=end,
            estimated=raw_type.endswith("_NO_REPORTS"),
            distance_km=_as_float(item.get("distance")) or 0.0,
            avg_kmh=knots_to_kmh(_as_float(item.get("avarageSpeed"))),
            max_kmh=knots_to_kmh(_as_float(item.get("maximumSpeed"))),
            start_point=_point(item.get("startLat"), item.get("startLng")),
            end_point=_point(item.get("stopLat"), item.get("stopLng")),
            place=_poi_name(address) or _address_text(address.get("address")),
            points=points,
        )


def _point(lat: Any, lng: Any) -> tuple[float, float] | None:
    latitude, longitude = _as_float(lat), _as_float(lng)
    return None if latitude is None or longitude is None else (latitude, longitude)


@dataclass(slots=True)
class TripStats:
    """Totals of a period as IneTrack computes them (``SegmentListStat``)."""

    distance_km: float = 0.0
    drive_s: float = 0.0
    avg_kmh: float | None = None
    stops: int | None = None
    drives: int | None = None
    wait_s: float | None = None

    @classmethod
    def from_api(cls, stat: Mapping[str, Any]) -> TripStats:
        """Build from a ``SegmentListStat`` requested in default units (km, knots)."""
        wait = _as_float(stat.get("waitingTimeDuringTrackerAlive"))
        return cls(
            distance_km=_as_float(stat.get("fullDriveDistance")) or 0.0,
            drive_s=(_as_float(stat.get("fullDriveDuration")) or 0.0) / 1000,
            avg_kmh=knots_to_kmh(_as_float(stat.get("avgSpeed"))),
            stops=_as_int(stat.get("waitCount")),
            # The live API sends "driveNumber"; the published schema says "drivesNumber".
            drives=_as_int(stat.get("driveNumber", stat.get("drivesNumber"))),
            wait_s=None if wait is None else wait / 1000,
        )


@dataclass(slots=True)
class JournalDay:
    """One day of the journal, with IneTrack's statistics for it. Times are epoch ms."""

    start: int
    end: int
    stats: TripStats


class InetrackApiClient:
    """Talk to the IneTrack API with an API key."""

    def __init__(
        self,
        session: aiohttp.ClientSession,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
    ) -> None:
        """Initialize the client."""
        self._session = session
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")

    async def request(self, command: str, **params: Any) -> dict[str, Any]:
        """Run an API command and return the decoded response object."""
        query = {"command": command, **_encode_params(params), "apikey": self._api_key}
        url = f"{self._base_url}/api"
        try:
            async with asyncio.timeout(REQUEST_TIMEOUT):
                async with self._session.get(url, params=query) as response:
                    status = response.status
                    text = await response.text()
        except (aiohttp.ClientError, TimeoutError) as err:
            raise InetrackConnectionError(
                f"Error talking to the IneTrack API ({command}): {type(err).__name__}"
            ) from err

        _LOGGER.debug("%s -> HTTP %s: %.300s", command, status, text)

        if status in (401, 403):
            raise InetrackAuthError(f"{command}: rejected by the API (HTTP {status})")
        if status in (502, 503, 504):
            raise InetrackConnectionError(f"{command}: IneTrack API unavailable (HTTP {status})")

        try:
            data = json.loads(text)
        except ValueError as err:
            raise InetrackApiError(command, "response is not JSON", status=status) from err
        if not isinstance(data, dict):
            raise InetrackApiError(command, "unexpected response type", status=status)

        if status >= 400 or data.get("success") is False:
            message = str(data.get("message") or "unknown error")
            if message.strip().lower() in ("forbidden", "unauthorized", "not authorized"):
                raise InetrackAuthError(f"{command}: {message}")
            raise InetrackApiError(command, message, data.get("errorId"), status)
        return data

    async def list_devices(self) -> list[dict[str, Any]]:
        """Return the trackers of the account (currently fails server-side, see above)."""
        data = await self.request("ListUserDevices", firstResult=0, numMaxResult=1000)
        return [item for item in data.get("list") or [] if isinstance(item, dict)]

    async def get_last_reports(
        self, tracker_ids: Iterable[int], position_type: str = POSITION_TYPE_POSITION
    ) -> list[dict[str, Any]]:
        """Return the last position report of each tracker (``ReportWrapper``)."""
        data = await self.request(
            "GetLastReports", deviceIds=list(tracker_ids), positionType=position_type
        )
        return [item for item in data.get("repList") or [] if isinstance(item, dict)]

    async def get_extended_data(
        self,
        tracker_id: int,
        start_ms: int,
        end_ms: int,
        names: Iterable[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Return raw tracker values (voltage, odometer, I/O, ...) in a time window."""
        data = await self.request(
            "GetExtendedDataList",
            deviceId=tracker_id,
            minCreationTimestamp=start_ms,
            maxCreationTimestamp=end_ms,
            names=list(names) if names else None,
        )
        return [item for item in data.get("extDataList") or [] if isinstance(item, dict)]

    async def get_last_status_data(self, tracker_ids: Iterable[int]) -> list[dict[str, Any]]:
        """Return the newest value of every status data series of the trackers."""
        data = await self.request("GetLastOneStatusData", trackerIds=list(tracker_ids))
        return [item for item in data.get("statusDatas") or [] if isinstance(item, dict)]

    async def get_last_events(
        self, tracker_ids: Iterable[int], names: Iterable[str] | None = None
    ) -> list[TrackerEvent]:
        """Return the newest events of the trackers."""
        data = await self.request(
            "GetLastOneDeviceEvents",
            trackerIds=list(tracker_ids),
            names=list(names) if names else None,
        )
        events = (TrackerEvent.from_wrapper(item) for item in data.get("deviceEvents") or [])
        return [event for event in events if event is not None]

    async def get_segments(
        self,
        tracker_id: int,
        start_ms: int,
        end_ms: int,
        *,
        with_reports: bool = True,
        with_address: bool = True,
    ) -> list[TripSegment]:
        """Return the drives and stops of a time window (``GetSegmentList``).

        ``end_ms`` is inclusive. With ``with_reports`` every drive carries its
        route points.
        """
        data = await self.request(
            "GetSegmentList",
            segmentationDescriptor={
                "deviceId": tracker_id,
                "routeStartTimeStamp": start_ms,
                "routeStopTimeStamp": end_ms,
            },
            withReports=with_reports,
            withAddress=with_address,
            excludePois=False,
        )
        route = data.get("routeDescriptor")
        items = route.get("segmentList") if isinstance(route, Mapping) else None
        segments = (TripSegment.from_api(item) for item in items or [] if isinstance(item, Mapping))
        return sorted((s for s in segments if s is not None), key=lambda s: s.start)

    async def get_journal(
        self, tracker_id: int, start_ms: int, end_ms: int, time_zone: str
    ) -> tuple[TripStats, list[JournalDay]]:
        """Return total and per-day statistics of a time window (``GetJournal``).

        Days are split at midnight in ``time_zone`` (e.g. "Europe/Budapest");
        ``end_ms`` is inclusive (an exclusive midnight adds an empty extra day).
        """
        data = await self.request(
            "GetJournal",
            # Default units (km, knots) regardless of the account's display units.
            useDefaultUnit=True,
            getSegmentList={
                "segmentationDescriptor": {
                    "deviceId": tracker_id,
                    "routeStartTimeStamp": start_ms,
                    "routeStopTimeStamp": end_ms,
                    "splitSegmentsAtMidnight": True,
                    "splitSegmentAtMidnightTimeZone": time_zone,
                },
                "withReports": False,
                "withAddress": False,
            },
        )
        dto = data.get("dayDto")
        if not isinstance(dto, Mapping):
            dto = {}
        days: list[JournalDay] = []
        for day in dto.get("journalDays") or []:
            if not isinstance(day, Mapping):
                continue
            start, end = _as_int(day.get("dataStart")), _as_int(day.get("dataEnd"))
            stat = day.get("segmentListStat")
            if start is None or end is None or not isinstance(stat, Mapping):
                continue
            days.append(JournalDay(start=start, end=end, stats=TripStats.from_api(stat)))
        total = dto.get("basicStat")
        stats = TripStats.from_api(total if isinstance(total, Mapping) else {})
        return stats, sorted(days, key=lambda day: day.start)

    async def get_events(
        self,
        tracker_id: int,
        start_ms: int,
        end_ms: int,
        names: Iterable[str] | None = None,
    ) -> list[TrackerEvent]:
        """Return the events of a time window, oldest first (``GetDeviceEventList``)."""
        data = await self.request(
            "GetDeviceEventList",
            deviceId=tracker_id,
            minCreationTimeStamp=start_ms,
            maxCreationTimeStamp=end_ms,
            nameList=list(names) if names else None,
        )
        events = (
            TrackerEvent.from_wrapper(item)
            for item in data.get("deviceEvents") or []
            if isinstance(item, Mapping)
        )
        found = [event for event in events if event is not None and event.timestamp]
        return sorted(found, key=lambda event: event.timestamp)
