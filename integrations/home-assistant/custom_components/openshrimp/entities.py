"""What the owner shares, and what the hub may do with it.

The choice is kept in the entry's options, one record per light, switch, sensor or binary sensor:

    {"export": <opaque id>, "entry": <entity registry id>, "kind": <domain>, "writable": <bool>}

The hub only ever learns the export id. It stands for one registry entry with one kind of access:
a renamed entity keeps it, another one under the old entity id does not get it, and one that is
removed, chosen again or given other access gets a new one.
"""

import asyncio
from collections.abc import Iterable
import math
import re
import secrets
from typing import Any

from homeassistant.components.binary_sensor import DOMAIN as BINARY_SENSOR
from homeassistant.components.light import DOMAIN as LIGHT, brightness_supported
from homeassistant.components.sensor import DOMAIN as SENSOR
from homeassistant.components.sensor.const import NON_NUMERIC_DEVICE_CLASSES
from homeassistant.components.switch import DOMAIN as SWITCH
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
)
from homeassistant.core import HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er

from .const import CONF_ENTITIES, CONF_LIGHTS

# Sensors are only read. No service of theirs, or of any other domain, is ever called.
CONTROLLABLE = (LIGHT, SWITCH)
KINDS = (*CONTROLLABLE, SENSOR, BINARY_SENSOR)

# How long a device may take to confirm a command.
SET_TIMEOUT = 5
NAME_MAX = 100
UNIT_MAX = 32
DEVICE_CLASS = re.compile(r"[a-z0-9_]{1,40}")


class Refused(Exception):
    """An ask that is not carried out. The hub gets the code, nothing else."""

    def __init__(self, code: str) -> None:
        """Keep the code."""
        super().__init__(code)
        self.code = code


@callback
def is_individual(hass: HomeAssistant, entity: er.RegistryEntry) -> bool:
    """One entity, not a group: a group would reach others the owner did not choose."""
    if entity.domain not in KINDS or entity.platform == "group":
        return False
    state = hass.states.get(entity.entity_id)
    attributes = {**(entity.capabilities or {}), **(state.attributes if state else {})}
    return not any(attributes.get(k) for k in (ATTR_ENTITY_ID, "group_entities", "is_hue_group"))


def _number(state: State | None) -> float | None:
    """A sensor's value; None for text, "unknown", "nan" and the like."""
    try:
        value = float(state.state) if state else math.nan
    except ValueError:
        return None
    return value if math.isfinite(value) else None


@callback
def _is_numeric(entity: er.RegistryEntry, state: State | None) -> bool:
    """A sensor of numbers, also while it has none: it has a unit or a state class."""
    if _device_class(entity, state) in NON_NUMERIC_DEVICE_CLASSES:
        return False
    described = _unit(entity, state) or (entity.capabilities or {}).get("state_class")
    return bool(described) or _number(state) is not None


@callback
def _shares(entry: ConfigEntry) -> list[dict[str, Any]]:
    return entry.options.get(CONF_ENTITIES, [])


@callback
def eligible(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, str]:
    """What can be shared: entity id to registry id. What is shared already stays in it."""
    shared = {s["entry"] for s in _shares(entry)}
    return {
        e.entity_id: e.id
        for e in er.async_get(hass).entities.values()
        if e.domain in KINDS
        and not e.disabled_by
        and is_individual(hass, e)
        and (e.domain != SENSOR or e.id in shared or _is_numeric(e, hass.states.get(e.entity_id)))
    }


@callback
def chosen(
    hass: HomeAssistant, entry: ConfigEntry
) -> list[tuple[dict[str, Any], er.RegistryEntry]]:
    """The shares whose entity is still there, as the kind it was chosen for."""
    entries = er.async_get(hass).entities
    found = ((s, entries.get_entry(s["entry"])) for s in _shares(entry))
    return [(s, e) for s, e in found if e and e.domain == s["kind"] and is_individual(hass, e)]


def share(
    current: Iterable[dict[str, Any]], chosen_now: Iterable[er.RegistryEntry], control: set[str]
) -> list[dict[str, Any]]:
    """New records for these entities. An unchanged choice keeps its export id."""
    kept = {(s["entry"], s["kind"], s["writable"]): s["export"] for s in current}
    records = []
    for e in {e.id: e for e in chosen_now}.values():
        writable = e.id in control and e.domain in CONTROLLABLE
        export = kept.get((e.id, e.domain, writable)) or secrets.token_hex(16)
        records.append({"export": export, "entry": e.id, "kind": e.domain, "writable": writable})
    return records


@callback
def migrate(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Take over the lights shared before other kinds could be, with their export ids."""
    if (entry.version, entry.minor_version) != (1, 1):
        return
    options = dict(entry.options)
    old = options.pop(CONF_LIGHTS, [])
    if old:
        options[CONF_ENTITIES] = [{**s, "kind": LIGHT} for s in old]
    hass.config_entries.async_update_entry(entry, options=options, minor_version=2)


@callback
def prune(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Drop the shares whose entity left the registry."""
    entries = er.async_get(hass).entities
    old = _shares(entry)
    new = [s for s in old if entries.get_entry(s["entry"])]
    if len(new) != len(old):
        hass.config_entries.async_update_entry(entry, options={**entry.options, CONF_ENTITIES: new})


@callback
def _dimmable(light: er.RegistryEntry, state: State | None) -> bool:
    modes = state.attributes.get("supported_color_modes") if state else None
    return brightness_supported(modes or (light.capabilities or {}).get("supported_color_modes"))


@callback
def _unit(entity: er.RegistryEntry, state: State | None) -> str | None:
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) if state else None
    unit = unit or entity.unit_of_measurement
    return unit if isinstance(unit, str) and 0 < len(unit) <= UNIT_MAX else None


@callback
def _device_class(entity: er.RegistryEntry, state: State | None) -> str | None:
    found = state.attributes.get(ATTR_DEVICE_CLASS) if state else None
    found = found or entity.device_class or entity.original_device_class
    return str(found) if found and DEVICE_CLASS.fullmatch(str(found)) else None


@callback
def _meaning(entity: er.RegistryEntry, state: State | None) -> dict[str, str]:
    """A sensor's unit and device class, as far as Home Assistant knows them."""
    found = {"deviceClass": _device_class(entity, state)}
    if entity.domain == SENSOR:
        found["unit"] = _unit(entity, state)
    return {k: v for k, v in found.items() if v}


@callback
def _resolve(
    hass: HomeAssistant, entry: ConfigEntry, export: str
) -> tuple[dict[str, Any], er.RegistryEntry, State]:
    """The share, its entity and its current state."""
    for record, entity in chosen(hass, entry):
        if record["export"] == export:
            state = hass.states.get(entity.entity_id)
            if entity.disabled_by or state is None or state.state == STATE_UNAVAILABLE:
                raise Refused("unavailable")
            if entity.domain != SENSOR and state.state not in (STATE_ON, STATE_OFF):
                raise Refused("unavailable")
            return record, entity, state
    raise Refused("not_shared")


@callback
def describe(hass: HomeAssistant, entry: ConfigEntry) -> list[dict[str, Any]]:
    """What is shared, for the hub: each with its kind and what it can do."""
    found = []
    for record, entity in chosen(hass, entry):
        kind = entity.domain
        state = hass.states.get(entity.entity_id)
        name = (state.name if state else None) or entity.name or entity.original_name or kind
        found.append(
            {
                "export": record["export"],
                "name": str(name)[:NAME_MAX],
                "kind": kind,
                **({"writable": record["writable"]} if kind in CONTROLLABLE else {}),
                **({"dimmable": _dimmable(entity, state)} if kind == LIGHT else {}),
                **(_meaning(entity, state) if kind not in CONTROLLABLE else {}),
            }
        )
    return found


@callback
def read(hass: HomeAssistant, entry: ConfigEntry, export: str) -> dict[str, Any]:
    """The state now: power (with a light's brightness from 1 to 100), or a sensor's value."""
    _, entity, state = _resolve(hass, entry, export)
    kind = entity.domain
    if kind == SENSOR:
        value = _number(state)
        if value is None:
            raise Refused("no_value")
        return {"value": value, **_meaning(entity, state)}
    on = state.state == STATE_ON
    if kind == BINARY_SENSOR:
        return {"value": on, **_meaning(entity, state)}
    level = state.attributes.get("brightness")
    if kind != LIGHT or not on or not isinstance(level, (int, float)):
        return {"on": on}
    return {"on": True, "brightness": min(100, max(1, round(level * 100 / 255)))}


async def set_power(
    hass: HomeAssistant,
    entry: ConfigEntry,
    export: str,
    on: bool,
    brightness: int | None,
    start_by: float,
) -> None:
    """Turn exactly this light or switch on or off. No await between the checks and the action."""
    record, entity, state = _resolve(hass, entry, export)
    if not record["writable"] or entity.domain not in CONTROLLABLE:
        raise Refused("not_shared")
    data: dict[str, Any] = {ATTR_ENTITY_ID: entity.entity_id}
    if on and brightness is not None:
        if entity.domain != LIGHT or not _dimmable(entity, state):
            raise Refused("not_dimmable")
        data["brightness_pct"] = brightness
    if hass.loop.time() >= start_by:
        raise Refused("late")
    try:
        async with asyncio.timeout(SET_TIMEOUT):
            service = "turn_on" if on else "turn_off"
            await hass.services.async_call(entity.domain, service, data, blocking=True)
    except TimeoutError as err:
        raise Refused("unsure") from err
