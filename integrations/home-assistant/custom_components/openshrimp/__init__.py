"""Share chosen lights with an OpenShrimp hub.

This integration calls the hub and waits for what it asks (link.py). Which lights it may
read and set is decided here, for every single ask (lights.py).
"""

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.typing import ConfigType

from .const import DOMAIN
from .lights import prune
from .link import Link

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Withdraw a light the moment it leaves the registry.

    Home Assistant gives a light that comes back its old registry id. The owner has to choose
    it again, so the export must not wait for its return. Also while an entry is not loaded.
    """

    @callback
    def removed(_event: Event | None = None) -> None:
        for entry in hass.config_entries.async_entries(DOMAIN):
            prune(hass, entry)

    @callback
    def is_removal(data: er.EventEntityRegistryUpdatedData) -> bool:
        return data["action"] == "remove"

    hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, removed, event_filter=is_removal)
    removed()
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Link to the hub. The entry cancels the task when it unloads, which ends the link."""
    link = Link(hass, entry)
    entry.async_create_background_task(hass, link.run(), "openshrimp link")
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Nothing but the entry's own tasks to stop."""
    return True
