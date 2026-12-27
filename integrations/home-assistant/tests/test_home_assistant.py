"""The component in Home Assistant, linked to a real hub (README.md says how to run this)."""

import asyncio
import json
import logging

from aiohttp import web
from conftest import add_light
from custom_components.openshrimp import link, lights
import pytest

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
    """The options flow."""
    flow = hass.config_entries.options
    form = await flow.async_init(entry.entry_id)
    ids = [[f"light.{n}" for n in names] for names in (read, control)]
    done = await submit(flow, form, {"lights": ids[0], "control": ids[1]})
    await hass.async_block_till_done()
    return done


def exports(entry):
    return {s["entry"]: s["export"] for s in entry.options.get("lights", [])}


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
    assert entry.options["lights"] == []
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
    picker = form["data_schema"].schema["lights"]
    assert set(picker.config["include_entities"]) == {"light.desk", "light.hall", "light.room"}
    # Another light took the entity id while the form was open.
    registry.async_update_entity("light.desk", new_entity_id="light.moved")
    registry.async_update_entity("light.hall", new_entity_id="light.desk")
    await hass.async_block_till_done()
    again = await submit(hass.config_entries.options, form, {"lights": ["light.desk"]})
    assert again["errors"] == {"base": "changed"}
    assert not entry.options.get("lights")
    # A shared light that turns into a group is not reached any more.
    entry2 = await choose(hass, entry, ["room"], ["room"])
    assert entry2["type"] == "create_entry"
    export = exports(entry)[registry.async_get("light.room").id]
    hass.states.async_set("light.room", "on", {"entity_id": ["light.desk"]})
    with pytest.raises(lights.Refused, match="not_shared"):
        await lights.set_light(hass, entry, export, False, None, hass.loop.time() + 1)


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
    export = entry.options["lights"][0]["export"]
    with pytest.raises(lights.Refused, match="late"):
        await lights.set_light(hass, entry, export, True, None, hass.loop.time() - 0.01)
    assert calls == []

    async def slow(*_args, **_kwargs):
        await asyncio.sleep(60)

    monkeypatch.setattr(lights, "SET_TIMEOUT", 0.05)
    monkeypatch.setattr(type(hass.services), "async_call", slow)
    with pytest.raises(lights.Refused, match="unsure"):
        await lights.set_light(hass, entry, export, True, None, hass.loop.time() + 1)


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
        {"op": "read", "light": "light.desk"},
        {"op": "read", "light": ID, "on": True},
        {"op": "set", "light": ID},
        {"op": "set", "light": [ID], "on": True},
        {"op": "set", "light": ID, "on": 1},
        {"op": "set", "light": ID, "on": False, "brightness": 5},
        {"op": "set", "light": ID, "on": True, "brightness": 0},
        {"op": "set", "light": ID, "on": True, "brightness": True},
        {"op": "set", "light": ID, "on": True, "brightness": 5.0},
        {"op": "set", "light": ID, "on": True, "effect": "colorloop"},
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
        return web.json_response({"v": 1, "source": ID, "name": "study"})

    async def hub(request):
        if request.headers["Authorization"] == "Bearer flood":
            return web.Response(body=b" " * (link.REPLY_MAX + 1))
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
    assert seen == []
    await runner.cleanup()


def test_every_word_is_there():
    """Each error the flows give has its text."""
    path = f"{lights.__file__.rsplit('/', 1)[0]}/translations/en.json"
    with open(path, encoding="utf8") as file:
        words = json.load(file)
    assert {"invalid_url", "invalid_auth", "cannot_connect"} == set(words["config"]["error"])
    assert {"changed", "control_not_shared", "too_many"} == set(words["options"]["error"])
    # Home Assistant parses angle brackets as translation tags, even in inline code.
    for step in words["config"]["step"].values():
        assert "<" not in step["description"]
