"""The component in Home Assistant, linked to a real hub (README.md says how to run this)."""

import asyncio
import json
import logging

from aiohttp import web
from conftest import add_light, add_sensor
from custom_components.openshrimp import entities, link
import pytest

from homeassistant import data_entry_flow
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import EVENT_CALL_SERVICE

DOMAIN = "openshrimp"


async def submit(manager, result, data):
    return await manager.async_configure(result["flow_id"], data)


async def set_up(hass, hub, code=None):
    """The config flow, as the owner goes through it."""
    flow = hass.config_entries.flow
    form = await flow.async_init(DOMAIN, context={"source": "user"})
    done = await submit(flow, form, {"url": hub.url, "token": code or await hub.add()})
    assert done["type"] == "create_entry", done
    await hass.async_block_till_done()
    return done["result"]


async def choose(hass, entry, read, control=()):
    """The options flow. A name without a domain is a light."""
    flow = hass.config_entries.options
    form = await flow.async_init(entry.entry_id)
    ids = [[n if "." in n else f"light.{n}" for n in names] for names in (read, control)]
    done = await submit(flow, form, {"entities": ids[0], "control": ids[1]})
    await hass.async_block_till_done()
    return done


def exports(entry):
    return {s["entry"]: s["export"] for s in entry.options.get("entities", [])}


@pytest.fixture
def calls(hass):
    """Every service call."""
    seen = []
    hass.bus.async_listen(
        EVENT_CALL_SERVICE,
        lambda e: seen.append((e.data["service"], e.data["service_data"])),
    )
    return seen


async def test_reads_and_sets_only_what_is_shared(hass, hub, calls, caplog):
    caplog.set_level(logging.DEBUG, "custom_components")
    code = await hub.add()
    entry = await set_up(hass, hub, code)
    assert entry.title == "OpenShrimp (study)"
    assert await hub.tools() == {}

    assert (await choose(hass, entry, ["desk", "hall"], ["desk"]))["type"] == "create_entry"
    tools = await hub.tools()
    while not tools:  # the link of before the choice may still have answered
        tools = await hub.tools()
    assert set(tools) == {"Read Desk", "Set Desk", "Read Hall"}
    assert await hub.ask(tools["Read Desk"]) == {"ok": {"on": False}}
    assert await hub.ask(tools["Set Desk"], {"on": True, "brightness": 30}) == {
        "ok": {"accepted": True}
    }
    assert await hub.ask(tools["Read Desk"]) == {"ok": {"on": True, "brightness": 30}}
    assert hass.states.is_state("light.hall", "off")
    assert await hub.ask(tools["Set Desk"], {"on": False}) == {"ok": {"accepted": True}}
    assert calls == [
        ("turn_on", {"entity_id": "light.desk", "brightness_pct": 30}),
        ("turn_off", {"entity_id": "light.desk"}),
    ]
    # A change made in Home Assistant is seen at the next read.
    await hass.services.async_call("light", "turn_on", {"entity_id": "light.hall"}, blocking=True)
    assert (await hub.ask(tools["Read Hall"]))["ok"]["on"] is True

    hass.states.async_set("light.desk", "unavailable")
    assert "unavailable" in (await hub.ask(tools["Read Desk"]))["problem"]
    assert "unavailable" in (await hub.ask(tools["Set Desk"], {"on": True}))["problem"]
    assert len(calls) == 3
    # Neither side writes the code down in its log, nor the hub in its files.
    assert code not in caplog.text and code not in hub.log.read_text()
    for file in hub.path.rglob("*"):
        assert not file.is_file() or code.encode() not in file.read_bytes()


async def test_switches_and_sensors(hass, hub, calls):
    entry = await set_up(hass, hub)
    read = ["desk", "switch.fan", "sensor.warmth", "binary_sensor.door"]
    assert (await choose(hass, entry, read, ["switch.fan"]))["type"] == "create_entry"
    while not (tools := await hub.tools()):
        pass
    # Only the switch can be set: the light is shared for reading, a sensor has no such tool.
    assert set(tools) == {"Read Desk", "Read Fan", "Set Fan", "Read Warmth", "Read Door"}
    assert await hub.ask(tools["Read Fan"]) == {"ok": {"on": False}}
    assert await hub.ask(tools["Set Fan"], {"on": True}) == {"ok": {"accepted": True}}
    assert await hub.ask(tools["Read Fan"]) == {"ok": {"on": True}}
    assert "can't be dimmed" in str(await hub.ask(tools["Set Fan"], {"on": True, "brightness": 5}))
    assert calls == [("turn_on", {"entity_id": "switch.fan"})]
    warmth = {"value": 21.5, "unit": "°C", "deviceClass": "temperature"}
    assert await hub.ask(tools["Read Warmth"]) == {"ok": warmth}
    door = {"value": True, "deviceClass": "door", "meaning": "open"}
    assert await hub.ask(tools["Read Door"]) == {"ok": door}
    hass.states.async_set("binary_sensor.door", "off", {"device_class": "door"})
    closed = {**door, "value": False, "meaning": "closed"}
    assert await hub.ask(tools["Read Door"]) == {"ok": closed}

    # Without a number (or a state) there is no reading, and the tools stay.
    for state in ("unknown", "full", "nan", "inf", ""):
        hass.states.async_set("sensor.warmth", state)
        assert "no number" in (await hub.ask(tools["Read Warmth"]))["problem"]
    for state in ("unknown", "unavailable"):
        hass.states.async_set("binary_sensor.door", state)
        assert "unavailable" in (await hub.ask(tools["Read Door"]))["problem"]
    hass.states.async_set("sensor.warmth", "unavailable")
    assert "unavailable" in (await hub.ask(tools["Read Warmth"]))["problem"]
    assert set((await hub.tools()).values()) == set(tools.values())
    # A form opened now still has it chosen.
    form = await hass.config_entries.options.async_init(entry.entry_id)
    marker = next(k for k in form["data_schema"].schema if k == "entities")
    assert set(marker.description["suggested_value"]) == {"light.desk", *read[1:]}


async def test_no_service_for_a_sensor(hass, hub, registry, calls):
    entry = await set_up(hass, hub)
    flow = hass.config_entries.options
    form = await flow.async_init(entry.entry_id)
    with pytest.raises(data_entry_flow.InvalidData):
        picked = {"entities": ["sensor.warmth"], "control": ["sensor.warmth"]}
        await submit(flow, form, picked)
    # By its registry id the form lets it through; the flow does not.
    warmth = registry.async_get("sensor.warmth").id
    done = await submit(flow, form, {"entities": [warmth], "control": [warmth]})
    assert done["errors"] == {"base": "changed"}
    # Even a damaged record sets nothing.
    export = "0123456789abcdef"
    record = {"export": export, "entry": warmth, "kind": "sensor", "writable": True}
    hass.config_entries.async_update_entry(entry, options={"entities": [record]})
    with pytest.raises(entities.Refused, match="not_shared"):
        await entities.set_power(hass, entry, export, True, None, hass.loop.time() + 1)
    assert "writable" not in entities.describe(hass, entry)[0]
    # Nor does a record that was made for another kind.
    record = {**record, "kind": "switch"}
    hass.config_entries.async_update_entry(entry, options={"entities": [record]})
    assert entities.describe(hass, entry) == []
    assert calls == []


async def test_only_numeric_sensors(hass, hub):
    entry = await set_up(hass, hub)
    await add_sensor(hass, "plain", 5)
    await add_sensor(hass, "words", "hello")
    await add_sensor(hass, "waiting", None, "power", "measurement", "W")
    await add_sensor(hass, "long", 1, None, None, "x" * 40)
    can = entities.eligible(hass, entry)
    assert {e for e in can if e.startswith("sensor.")} == {
        "sensor.warmth", "sensor.plain", "sensor.waiting", "sensor.long",
    }  # fmt: skip
    await choose(hass, entry, ["sensor.plain", "sensor.long"])
    # A unit the hub would not take is left out.
    assert [set(e) for e in entities.describe(hass, entry)] == [{"export", "name", "kind"}] * 2


async def test_lights_shared_before_keep_their_exports(hass, hub, registry):
    """An entry of the version that knew lights only."""
    code = await hub.add()
    desk, hall = (registry.async_get(f"light.{n}").id for n in ("desk", "hall"))
    old = [
        {"export": "0123456789abcdef", "entry": desk, "writable": True},
        {"export": "fedcba9876543210", "entry": hall, "writable": False},
        {"export": "00000000deadbeef", "entry": "gone", "writable": True},
    ]
    source, _ = await link.identify(hass, hub.url, code)
    entry = ConfigEntry(
        version=1, minor_version=1, domain=DOMAIN, title="x", source="user", unique_id=source,
        data={"url": hub.url, "token": code}, options={"lights": old},
        discovery_keys={}, subentries_data=(),
    )  # fmt: skip
    await hass.config_entries.async_add(entry)
    await hass.async_block_till_done()
    assert (entry.minor_version, entry.state.value) == (2, "loaded")
    assert entry.options == {"entities": [{**s, "kind": "light"} for s in old[:2]]}
    assert set(await hub.tools()) == {"Read Desk", "Set Desk", "Read Hall"}
    before = exports(entry)
    await choose(hass, entry, ["desk", "hall", "sensor.warmth"], ["desk"])
    assert {k: exports(entry)[k] for k in before} == before


async def test_a_share_is_bound_to_the_light_not_to_its_entity_id(hass, hub, registry, calls):
    entry = await set_up(hass, hub)
    await choose(hass, entry, ["desk"], ["desk"])
    while "Set Desk" not in (tools := await hub.tools()):
        pass
    # Renamed, and another light takes the old entity id: the grant follows the light.
    registry.async_update_entity("light.desk", new_entity_id="light.moved")
    registry.async_update_entity("light.hall", new_entity_id="light.desk")
    await hass.async_block_till_done()
    assert await hub.ask(tools["Set Desk"], {"on": True}) == {"ok": {"accepted": True}}
    assert calls[-1] == ("turn_on", {"entity_id": "light.moved"})
    assert hass.states.is_state("light.desk", "off")

    # Removed: gone at once, and for good, though the registry gives it back its old id.
    light_id = registry.async_get("light.moved").id
    registry.async_remove("light.moved")
    await hass.async_block_till_done()
    assert entry.options["entities"] == []
    await add_light(hass, "desk")
    assert light_id in [e.id for e in registry.entities.values()]
    assert "not shared" in (await hub.ask(tools["Set Desk"], {"on": True}))["problem"]
    assert len(calls) == 1


async def test_other_access_is_a_new_export(hass, hub, registry):
    entry = await set_up(hass, hub)
    await choose(hass, entry, ["desk", "hall"], ["desk"])
    desk, hall = (registry.async_get(f"light.{n}").id for n in ("desk", "hall"))
    first = exports(entry)
    await choose(hass, entry, ["hall", "desk", "room"], ["desk"])
    assert {k: exports(entry)[k] for k in first} == first  # nothing changed for these two
    seen = [first[desk]]
    for control in ([], ["desk"]):
        await choose(hass, entry, ["desk", "hall"], control)
        assert exports(entry)[hall] == first[hall]
        assert exports(entry)[desk] not in seen
        seen.append(exports(entry)[desk])
    await choose(hass, entry, [])
    await choose(hass, entry, ["hall"])
    assert exports(entry)[hall] != first[hall]


async def test_the_choice_is_checked(hass, hub, registry):
    entry = await set_up(hass, hub)
    assert (await choose(hass, entry, ["desk"], ["hall"]))["errors"] == {
        "control": "control_not_shared"
    }
    # A group reaches lights that were not chosen; an unregistered light has no identity.
    await add_light(hass, "group", entity_id=["light.hall"])
    form = await hass.config_entries.options.async_init(entry.entry_id)
    picker = form["data_schema"].schema["entities"]
    assert set(picker.config["include_entities"]) == {
        "light.desk", "light.hall", "light.room", "switch.fan",
        "sensor.warmth", "binary_sensor.door",
    }  # fmt: skip
    control = form["data_schema"].schema["control"]
    assert set(control.config["include_entities"]) == {
        "light.desk", "light.hall", "light.room", "switch.fan",
    }  # fmt: skip
    # Another light took the entity id while the form was open.
    registry.async_update_entity("light.desk", new_entity_id="light.moved")
    registry.async_update_entity("light.hall", new_entity_id="light.desk")
    await hass.async_block_till_done()
    again = await submit(hass.config_entries.options, form, {"entities": ["light.desk"]})
    assert again["errors"] == {"base": "changed"}
    assert not entry.options.get("entities")
    # A shared light that turns into a group is not reached any more.
    entry2 = await choose(hass, entry, ["room"], ["room"])
    assert entry2["type"] == "create_entry"
    export = exports(entry)[registry.async_get("light.room").id]
    hass.states.async_set("light.room", "on", {"entity_id": ["light.desk"]})
    with pytest.raises(entities.Refused, match="not_shared"):
        await entities.set_power(hass, entry, export, False, None, hass.loop.time() + 1)


async def test_removed_at_the_hub_then_linked_again(hass, hub):
    code = await hub.add()
    entry = await set_up(hass, hub, code)
    await choose(hass, entry, ["desk"], ["desk"])
    while not (old := await hub.tools()):
        pass
    flow = hass.config_entries.flow
    # One source, one entry.
    form = await flow.async_init(DOMAIN, context={"source": "user"})
    assert (await submit(flow, form, {"url": hub.url, "token": code}))["type"] == "abort"

    await hub.cli("remove", "study")
    assert "no connection" in (await hub.ask(old["Set Desk"], {"on": True}))["problem"]
    async with asyncio.timeout(10):
        while not (waiting := flow.async_progress()):
            await asyncio.sleep(0.05)
    assert waiting[0]["context"]["source"] == "reauth"
    wrong = await submit(flow, waiting[0], {"url": hub.url, "token": code})
    assert wrong["errors"] == {"token": "invalid_auth"}
    new = await hub.add()
    done = await submit(flow, waiting[0], {"url": hub.url, "token": new})
    assert done["reason"] == "reauth_successful"
    await hass.async_block_till_done()
    tools = await hub.tools()
    assert set(tools) == set(old) and not set(tools.values()) & set(old.values())


async def test_the_hub_goes_and_comes_back(hass, hub, calls):
    entry = await set_up(hass, hub)
    await choose(hass, entry, ["desk"], ["desk"])
    while not (tools := await hub.tools()):
        pass
    await hub.stop()
    await hub.start()
    assert await hub.tools() == tools  # linked again by itself, the same grants
    assert await hub.ask(tools["Set Desk"], {"on": True}) == {"ok": {"accepted": True}}
    # Unloaded: the hub knows at once.
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert "not connected" in (await hub.ask(tools["Set Desk"], {"on": False}))["problem"]
    assert len(calls) == 1


async def test_late_or_unconfirmed(hass, hub, calls, monkeypatch):
    entry = await set_up(hass, hub)
    await choose(hass, entry, ["desk"], ["desk"])
    export = entry.options["entities"][0]["export"]
    with pytest.raises(entities.Refused, match="late"):
        await entities.set_power(hass, entry, export, True, None, hass.loop.time() - 0.01)
    assert calls == []

    async def slow(*_args, **_kwargs):
        await asyncio.sleep(60)

    monkeypatch.setattr(entities, "SET_TIMEOUT", 0.05)
    monkeypatch.setattr(type(hass.services), "async_call", slow)
    with pytest.raises(entities.Refused, match="unsure"):
        await entities.set_power(hass, entry, export, True, None, hass.loop.time() + 1)


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("https://hub.example/", "https://hub.example"),
        (" https://hub.example:8443 ", "https://hub.example:8443"),
        ("http://127.0.0.1:7970", "http://127.0.0.1:7970"),
        ("http://[::1]:7970", "http://[::1]:7970"),
        ("http://localhost:7970", None),
        ("http://192.0.2.1:7970", None),
        ("http://127.0.0.1.example", None),
        ("http://127.0.0.1@hub.example", None),
        ("https://user:pw@hub.example", None),
        ("https://hub.example/path", None),
        ("https://hub.example/?q=1", None),
        ("https://hub.example:port", None),
        ("ftp://127.0.0.1", None),
        ("hub.example", None),
        ("", None),
    ],
)
def test_the_address(raw, clean):
    if clean:
        assert link.hub_url(raw) == clean
    else:
        with pytest.raises(ValueError):
            link.hub_url(raw)


ID = "0123456789abcdef"


@pytest.mark.parametrize(
    "extra",
    [
        {"op": "toggle"},
        {"op": ["set"]},
        {"op": "read"},
        {"op": "read", "light": ID},
        {"op": "read", "entity": "light.desk"},
        {"op": "read", "entity": ID, "on": True},
        {"op": "set", "entity": ID},
        {"op": "set", "entity": [ID], "on": True},
        {"op": "set", "entity": ID, "on": 1},
        {"op": "set", "entity": ID, "on": False, "brightness": 5},
        {"op": "set", "entity": ID, "on": True, "brightness": 0},
        {"op": "set", "entity": ID, "on": True, "brightness": True},
        {"op": "set", "entity": ID, "on": True, "brightness": 5.0},
        {"op": "set", "entity": ID, "on": True, "effect": "colorloop"},
        {"op": "list", "ttlMs": 10**9},
        {"op": "list", "id": 1},
    ],
)
def test_an_ask_is_exact(extra):
    with pytest.raises(ValueError):
        link.parse_ask({"id": ID, "ttlMs": 1000, **extra})


async def test_no_redirect_and_no_flood(hass, unused_tcp_port):
    """The code goes to the address the owner gave, and a reply has a limit."""
    seen = []

    async def elsewhere(request):
        seen.append(request.headers)
        return web.json_response({"v": link.PROTOCOL, "source": ID, "name": "study"})

    async def hub(request):
        if request.headers["Authorization"] == "Bearer flood":
            return web.Response(body=b" " * (link.REPLY_MAX + 1))
        if request.headers["Authorization"] == "Bearer old":
            return web.json_response({"v": 1, "source": ID, "name": "study"})
        if request.headers["Authorization"] == "Bearer new":
            return web.json_response({}, status=426)
        raise web.HTTPTemporaryRedirect("/elsewhere")

    app = web.Application()
    app.add_routes([web.get(link.PATH, hub), web.get("/elsewhere", elsewhere)])
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", unused_tcp_port).start()
    url = f"http://127.0.0.1:{unused_tcp_port}"
    for code, why in (("x", "status 307"), ("flood", "too large")):
        with pytest.raises(link.HubError, match=why):
            await link.identify(hass, url, code)
    # A hub of another version, by its answer or by its refusal.
    for code in ("old", "new"):
        with pytest.raises(link.HubVersionError):
            await link.identify(hass, url, code)
    assert seen == []
    await runner.cleanup()


def test_every_word_is_there():
    """Each error the flows give has its text."""
    path = f"{entities.__file__.rsplit('/', 1)[0]}/translations/en.json"
    with open(path, encoding="utf8") as file:
        words = json.load(file)
    linking = {"invalid_url", "invalid_auth", "cannot_connect", "wrong_version"}
    assert linking == set(words["config"]["error"])
    assert {"changed", "control_not_shared", "too_many"} == set(words["options"]["error"])
    # Home Assistant parses angle brackets as translation tags, even in inline code.
    for step in words["config"]["step"].values():
        assert "<" not in step["description"]
