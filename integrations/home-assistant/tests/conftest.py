"""A Home Assistant in memory with demo devices, and a real hub on loopback. No network."""

import asyncio
import json
import os
from pathlib import Path
import re
import sys

from aiohttp import ThreadedResolver
import pytest

ROOT = Path(__file__).parents[1]
REPO = ROOT.parents[1]
sys.path.insert(0, str(ROOT))

from homeassistant import bootstrap, config_entries, core, loader, setup  # noqa: E402
from homeassistant.components import binary_sensor, light, sensor, switch  # noqa: E402
from homeassistant.components.demo.binary_sensor import DemoBinarySensor  # noqa: E402
from homeassistant.components.demo.light import DemoLight  # noqa: E402
from homeassistant.components.demo.sensor import DemoSensor  # noqa: E402
from homeassistant.components.demo.switch import DemoSwitch  # noqa: E402
from homeassistant.helpers import aiohttp_client, entity_registry as er  # noqa: E402

BUN = "bun"


class Resolver(ThreadedResolver):
    """The system's resolver, closed the way Home Assistant closes its own."""

    async def real_close(self):
        """Nothing to close."""


@pytest.fixture
async def hass(tmp_path, monkeypatch):
    """Home Assistant core with the custom component found, and the demo devices.

    The lights desk, hall and room, the switch fan, the sensors warmth and phase (of text) and the
    binary sensor door.
    """
    # The real resolver looks for mDNS on the network; these tests use loopback addresses only.
    monkeypatch.setattr(aiohttp_client, "_async_make_resolver", lambda _hass: Resolver())
    hass = core.HomeAssistant(str(tmp_path / "ha"))
    (tmp_path / "ha").mkdir()
    loader.async_setup(hass)
    hass.config.skip_pip = True
    hass.config_entries = config_entries.ConfigEntries(hass, {})
    await loader.async_get_custom_components(hass)
    assert await bootstrap.async_load_base_functionality(hass)
    for domain in ("light", "switch", "sensor", "binary_sensor"):
        assert await setup.async_setup_component(hass, domain, {})
    hass.set_state(core.CoreState.running)
    for name in ("desk", "hall", "room"):
        await add_light(hass, name)
    await add(hass, switch, "fan", DemoSwitch("fan", "Fan", False, False))
    await add_sensor(hass, "warmth", 21.5, "temperature", "measurement", "°C")
    await add_sensor(hass, "phase", "full", "enum", options=["full", "new"])
    door = DemoBinarySensor("door", "Door", True, "door")
    await add(hass, binary_sensor, "door", door)
    hass.states.async_set("light.unregistered", "on")
    yield hass
    await hass.async_stop(force=True)


async def add_light(hass, name, **attributes):
    """A dimmable demo light, registered as light.<name>. It is off."""
    lamp = DemoLight(name, name, False)
    lamp._attr_device_info = None
    lamp._attr_name = name.capitalize()
    if attributes:
        lamp._attr_extra_state_attributes = attributes
    return await add(hass, light, name, lamp)


async def add_sensor(hass, name, value, device_class=None, state_class=None, unit=None, **more):
    """A demo sensor, registered as sensor.<name>."""
    entity = DemoSensor(name, name, None, value, device_class, state_class, unit, **more)
    return await add(hass, sensor, name, entity)


async def add(hass, component, name, entity):
    """An entity without a device, registered as <domain>.<name>."""
    entity._attr_device_info = None
    entity._attr_name = name.capitalize()
    entity.entity_id = f"{component.DOMAIN}.{name}"
    await hass.data[component.DATA_COMPONENT].async_add_entities([entity])
    await hass.async_block_till_done()
    return entity


@pytest.fixture
def registry(hass):
    """The entity registry."""
    return er.async_get(hass)


class Hub:
    """The hub process, its CLI, and calls through it."""

    def __init__(self, path):
        self.path = path
        self.log = path / "hub.log"
        self.url = ""
        self.proc = None

    async def start(self):
        port = self.url.rsplit(":", 1)[-1] if self.url else "0"
        with self.log.open("ab") as log:
            self.proc = await asyncio.create_subprocess_exec(
                BUN, str(ROOT / "tests" / "hub.ts"), str(self.path), port,
                stdin=-1, stdout=-1, stderr=log, env=self.env(), limit=1 << 20,
            )  # fmt: skip
        self.url = json.loads(await self.proc.stdout.readline())["url"]

    def env(self):
        names = ("config", "data", "state")
        dirs = {f"OPENSHRIMP_{n.upper()}_DIR": str(self.path / n) for n in names}
        return {**os.environ, **dirs, "OPENSHRIMP_SECRETS": "file"}

    async def cli(self, *args):
        proc = await asyncio.create_subprocess_exec(
            BUN, str(REPO / "packages/hub/src/cli.ts"), "connection", *args,
            stdout=-1, stderr=-1, env=self.env(),
        )  # fmt: skip
        out, err = await proc.communicate()
        assert proc.returncode == 0, err
        return out.decode()

    async def add(self, name="study"):
        return re.search(r"osh_ha_[\w-]{43}", await self.cli("add", name, "--home-assistant"))[0]

    async def ask(self, tool=None, args=None, connection="study"):
        line = json.dumps({"connection": connection, "tool": tool, "args": args or {}})
        self.proc.stdin.write(line.encode() + b"\n")
        async with asyncio.timeout(15):
            return json.loads(await self.proc.stdout.readline())

    async def tools(self, connection="study"):
        """The tools by title; waits until Home Assistant is linked."""
        async with asyncio.timeout(15):
            while "ok" not in (r := await self.ask(connection=connection)):
                await asyncio.sleep(0.1)
        return {t["title"]: t["name"] for t in r["ok"]}

    async def stop(self):
        if self.proc and self.proc.returncode is None:
            self.proc.stdin.close()
            await asyncio.wait_for(self.proc.wait(), 10)


@pytest.fixture
async def hub(tmp_path):
    """A hub that runs."""
    hub = Hub(tmp_path / "hub")
    hub.path.mkdir()
    await hub.start()
    yield hub
    await hub.stop()
