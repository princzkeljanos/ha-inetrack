"""The IneTrack GPS tracker integration."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_API_KEY, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv, device_registry as dr
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from .api import InetrackApiClient
from .const import DOMAIN
from .coordinator import InetrackConfigEntry, InetrackCoordinator
from .services import async_setup_services

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.DEVICE_TRACKER,
    Platform.SENSOR,
]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

FRONTEND_URL = "/inetrack_static"
FRONTEND_DIR = Path(__file__).parent / "static"
FRONTEND_MODULE = "inetrack-history.js"
PANEL_URL_PATH = "inetrack"
DATA_MODULE_URL = f"{DOMAIN}_module_url"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the parts shared by all IneTrack entries."""
    async_setup_services(hass)
    await _async_register_frontend(hass)
    return True


async def _async_register_frontend(hass: HomeAssistant) -> None:
    """Serve the history card / panel code and load it on every dashboard."""
    if hass.http is None or "frontend" not in hass.config.components:
        return  # e.g. in tests without the frontend
    integration = await async_get_integration(hass, DOMAIN)
    module_url = f"{FRONTEND_URL}/{FRONTEND_MODULE}?v={integration.version}"
    await hass.http.async_register_static_paths(
        [StaticPathConfig(FRONTEND_URL, str(FRONTEND_DIR), cache_headers=True)]
    )
    frontend.add_extra_js_url(hass, module_url)
    hass.data[DATA_MODULE_URL] = module_url


async def _async_register_panel(hass: HomeAssistant) -> None:
    """Add the "IneTrack" trip history page to the sidebar (once)."""
    module_url = hass.data.get(DATA_MODULE_URL)
    if module_url is None or PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        return
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name="inetrack-panel",
        sidebar_title="IneTrack",
        sidebar_icon="mdi:map-marker-path",
        module_url=module_url,
        require_admin=False,
    )


async def async_setup_entry(hass: HomeAssistant, entry: InetrackConfigEntry) -> bool:
    """Set up IneTrack from a config entry."""
    client = InetrackApiClient(async_get_clientsession(hass), entry.data[CONF_API_KEY])
    coordinator = InetrackCoordinator(hass, entry, client)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator

    # Drop devices of trackers that were removed in the options.
    device_registry = dr.async_get(hass)
    configured = {str(tracker_id) for tracker_id in coordinator.trackers}
    for device in dr.async_entries_for_config_entry(device_registry, entry.entry_id):
        if not any(
            domain == DOMAIN and identifier in configured
            for domain, identifier in device.identifiers
        ):
            device_registry.async_remove_device(device.id)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_reload_entry))
    await _async_register_panel(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: InetrackConfigEntry) -> bool:
    """Unload a config entry; the sidebar panel goes with the last one."""
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    others = [
        other
        for other in hass.config_entries.async_entries(DOMAIN)
        if other.entry_id != entry.entry_id and other.state is ConfigEntryState.LOADED
    ]
    if unloaded and not others and PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
    return unloaded


async def _async_reload_entry(hass: HomeAssistant, entry: InetrackConfigEntry) -> None:
    """Reload the entry when its options change."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_remove_config_entry_device(
    hass: HomeAssistant, entry: InetrackConfigEntry, device_entry: dr.DeviceEntry
) -> bool:
    """Allow removing a device that is no longer in the IneTrack account."""
    current = {str(tracker_id) for tracker_id in entry.runtime_data.trackers}
    return not any(
        domain == DOMAIN and identifier in current
        for domain, identifier in device_entry.identifiers
    )
