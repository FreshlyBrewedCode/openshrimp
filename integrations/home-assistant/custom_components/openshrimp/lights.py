"""Which lights the owner shares, and what the hub may do with them.

The choice is kept in the entry's options, one record per light:

    {"export": <opaque id>, "entry": <entity registry id>, "writable": <bool>}

The hub only ever learns the export id. It stands for one registry entry with one kind of access:
a renamed light keeps it, another light under the old entity id does not get it, and a light
that is removed, chosen again or given other access gets a new one.
"""

import asyncio
from collections.abc import Iterable
import secrets
from typing import Any

from homeassistant.components.light import DOMAIN as LIGHT, brightness_supported
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import ATTR_ENTITY_ID, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er

from .const import CONF_LIGHTS

# How long a light may take to confirm a command.
SET_TIMEOUT = 5
NAME_MAX = 100


class Refused(Exception):
    """An ask that is not carried out. The hub gets the code, nothing else."""

    def __init__(self, code: str) -> None:
        """Keep the code."""
        super().__init__(code)
        self.code = code


@callback
def is_individual(hass: HomeAssistant, light: er.RegistryEntry) -> bool:
    """One light, not a group: a group would reach lights the owner did not choose."""
    if light.domain != LIGHT or light.platform == "group":
        return False
    state = hass.states.get(light.entity_id)
    attributes = {**(light.capabilities or {}), **(state.attributes if state else {})}
    return not any(attributes.get(k) for k in (ATTR_ENTITY_ID, "group_entities", "is_hue_group"))


@callback
def eligible(hass: HomeAssistant) -> dict[str, str]:
    """The lights that can be shared: entity id to registry id."""
    return {
        e.entity_id: e.id
        for e in er.async_get(hass).entities.values()
        if e.domain == LIGHT and not e.disabled_by and is_individual(hass, e)
    }


@callback
def chosen(
    hass: HomeAssistant, entry: ConfigEntry
) -> list[tuple[dict[str, Any], er.RegistryEntry]]:
    """The shares whose light is still there."""
    entries = er.async_get(hass).entities
    found = ((s, entries.get_entry(s["entry"])) for s in entry.options.get(CONF_LIGHTS, []))
    return [(s, light) for s, light in found if light and is_individual(hass, light)]


def share(
    current: Iterable[dict[str, Any]], lights: Iterable[str], control: Iterable[str]
) -> list[dict[str, Any]]:
    """New records for these registry ids. An unchanged choice keeps its export id."""
    kept = {(s["entry"], s["writable"]): s["export"] for s in current}
    writable = set(control)
    return [
        {
            "export": kept.get((light, light in writable)) or secrets.token_hex(16),
            "entry": light,
            "writable": light in writable,
        }
        for light in dict.fromkeys(lights)
    ]


@callback
def prune(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Drop the shares whose light left the registry."""
    entries = er.async_get(hass).entities
    old = entry.options.get(CONF_LIGHTS, [])
    new = [s for s in old if entries.get_entry(s["entry"])]
    if len(new) != len(old):
        hass.config_entries.async_update_entry(entry, options={**entry.options, CONF_LIGHTS: new})


@callback
def _dimmable(light: er.RegistryEntry, state: State | None) -> bool:
    modes = state.attributes.get("supported_color_modes") if state else None
    return brightness_supported(modes or (light.capabilities or {}).get("supported_color_modes"))


@callback
def _resolve(
    hass: HomeAssistant, entry: ConfigEntry, export: str
) -> tuple[dict[str, Any], er.RegistryEntry, State]:
    """The share, its light and its current state."""
    for record, light in chosen(hass, entry):
        if record["export"] == export:
            state = hass.states.get(light.entity_id)
            if light.disabled_by or state is None or state.state not in (STATE_ON, STATE_OFF):
                raise Refused("unavailable")
            return record, light, state
    raise Refused("not_shared")


@callback
def describe(hass: HomeAssistant, entry: ConfigEntry) -> list[dict[str, Any]]:
    """The shared lights, for the hub."""
    lights = []
    for record, light in chosen(hass, entry):
        state = hass.states.get(light.entity_id)
        name = (state.name if state else None) or light.name or light.original_name or "Light"
        lights.append(
            {
                "export": record["export"],
                "name": str(name)[:NAME_MAX],
                "dimmable": _dimmable(light, state),
                "writable": record["writable"],
            }
        )
    return lights


@callback
def read(hass: HomeAssistant, entry: ConfigEntry, export: str) -> dict[str, Any]:
    """The light's power and, while it is on, its brightness from 1 to 100."""
    _, _, state = _resolve(hass, entry, export)
    if state.state == STATE_OFF:
        return {"on": False}
    level = state.attributes.get("brightness")
    if not isinstance(level, (int, float)):
        return {"on": True}
    return {"on": True, "brightness": min(100, max(1, round(level * 100 / 255)))}


async def set_light(
    hass: HomeAssistant,
    entry: ConfigEntry,
    export: str,
    on: bool,
    brightness: int | None,
    start_by: float,
) -> None:
    """Turn exactly this light on or off. No await between the checks and the action."""
    record, light, state = _resolve(hass, entry, export)
    if not record["writable"]:
        raise Refused("not_shared")
    data: dict[str, Any] = {ATTR_ENTITY_ID: light.entity_id}
    if on and brightness is not None:
        if not _dimmable(light, state):
            raise Refused("not_dimmable")
        data["brightness_pct"] = brightness
    if hass.loop.time() >= start_by:
        raise Refused("late")
    try:
        async with asyncio.timeout(SET_TIMEOUT):
            service = "turn_on" if on else "turn_off"
            await hass.services.async_call(LIGHT, service, data, blocking=True)
    except TimeoutError as err:
        raise Refused("unsure") from err
