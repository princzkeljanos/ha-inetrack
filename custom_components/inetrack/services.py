"""Actions of the IneTrack integration."""

from __future__ import annotations

from datetime import datetime
from functools import partial
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_DEVICE_ID, ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .api import InetrackAuthError, InetrackError
from .const import DOMAIN
from .trips import (
    DEFAULT_MAX_POINTS,
    MAX_RANGE,
    PERIODS,
    async_fetch_trips,
    build_response,
    resolve_period,
)

if TYPE_CHECKING:
    from .coordinator import InetrackCoordinator

SERVICE_GET_TRIPS = "get_trips"
ATTR_PERIOD = "period"
ATTR_START = "start"
ATTR_END = "end"
ATTR_INCLUDE_ROUTE = "include_route"
ATTR_INCLUDE_EVENTS = "include_events"
ATTR_MAX_POINTS = "max_points"

GET_TRIPS_SCHEMA = vol.All(
    vol.Schema(
        {
            vol.Optional(ATTR_DEVICE_ID): cv.string,
            vol.Optional(ATTR_ENTITY_ID): cv.entity_id,
            vol.Optional(ATTR_PERIOD): vol.In(PERIODS),
            vol.Optional(ATTR_START): cv.datetime,
            vol.Optional(ATTR_END): cv.datetime,
            vol.Optional(ATTR_INCLUDE_ROUTE, default=True): cv.boolean,
            vol.Optional(ATTR_INCLUDE_EVENTS, default=True): cv.boolean,
            vol.Optional(ATTR_MAX_POINTS, default=DEFAULT_MAX_POINTS): vol.All(
                vol.Coerce(int), vol.Range(min=100, max=20_000)
            ),
        }
    ),
    cv.has_at_least_one_key(ATTR_DEVICE_ID, ATTR_ENTITY_ID),
)


def _error(key: str, **placeholders: str) -> ServiceValidationError:
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key=key,
        translation_placeholders=placeholders or None,
    )


def _resolve_tracker(
    hass: HomeAssistant, data: dict[str, Any]
) -> tuple[InetrackCoordinator, int, str]:
    """Find the coordinator and tracker ID of the device or entity in the call."""
    device_id = data.get(ATTR_DEVICE_ID)
    if entity_id := data.get(ATTR_ENTITY_ID):
        entity = er.async_get(hass).async_get(entity_id)
        if entity is None or entity.platform != DOMAIN or entity.device_id is None:
            raise _error("unknown_entity", entity_id=entity_id)
        device_id = entity.device_id
    device = dr.async_get(hass).async_get(device_id) if device_id else None
    tracker_ids = [
        int(identifier)
        for domain, identifier in (device.identifiers if device else ())
        if domain == DOMAIN and identifier.isdigit()
    ]
    if device is None or not tracker_ids:
        raise _error("unknown_device", device_id=str(device_id))
    for entry in hass.config_entries.async_entries(DOMAIN):
        if entry.state is ConfigEntryState.LOADED and tracker_ids[0] in entry.runtime_data.trackers:
            return entry.runtime_data, tracker_ids[0], device.id
    raise _error("not_loaded")


def _local(moment: datetime) -> datetime:
    """Interpret a naive time in Home Assistant's time zone."""
    if moment.tzinfo is None:
        return moment.replace(tzinfo=dt_util.get_default_time_zone())
    return dt_util.as_local(moment)


async def _async_get_trips(call: ServiceCall) -> ServiceResponse:
    """Return the drives, stops, statistics and route of a tracker for a period."""
    hass = call.hass
    coordinator, tracker_id, device_id = _resolve_tracker(hass, call.data)
    now = dt_util.now()
    if period := call.data.get(ATTR_PERIOD):
        start, end = resolve_period(period, now)
    elif ATTR_START in call.data and ATTR_END in call.data:
        start, end = _local(call.data[ATTR_START]), _local(call.data[ATTR_END])
    else:
        raise _error("period_or_range")
    if end <= start:
        raise _error("end_before_start")
    if end - start > MAX_RANGE:
        raise _error("range_too_long")

    include_route = call.data[ATTR_INCLUDE_ROUTE]
    include_events = call.data[ATTR_INCLUDE_EVENTS]
    try:
        data = await async_fetch_trips(
            coordinator.client,
            coordinator.trip_cache,
            tracker_id=tracker_id,
            start=start,
            end=end,
            now=now,
            time_zone=str(dt_util.get_default_time_zone()),
            include_route=include_route,
            include_events=include_events,
        )
    except InetrackAuthError as err:
        raise HomeAssistantError(translation_domain=DOMAIN, translation_key="auth_failed") from err
    except InetrackError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="api_error",
            translation_placeholders={"error": str(err)},
        ) from err

    response = await hass.async_add_executor_job(
        partial(
            build_response,
            data,
            start=start,
            end=end,
            now=now,
            max_points=call.data[ATTR_MAX_POINTS],
            include_route=include_route,
            include_events=include_events,
        )
    )
    tracker = coordinator.trackers[tracker_id]
    return {
        "tracker": {"id": tracker_id, "name": tracker.name, "device_id": device_id},
        "start": start.isoformat(),
        "end": end.isoformat(),
        "time_zone": str(dt_util.get_default_time_zone()),
        **response,
    }


def async_setup_services(hass: HomeAssistant) -> None:
    """Register the integration's actions."""
    hass.services.async_register(
        DOMAIN,
        SERVICE_GET_TRIPS,
        _async_get_trips,
        schema=GET_TRIPS_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
