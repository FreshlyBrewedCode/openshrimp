"""The link to the hub: this end calls, the hub answers with what it asks.

One request always waits at the hub (a long poll). What comes back is carried out and answered
in a request of its own. Nothing is sent unasked, and nothing is tried again: when the link breaks,
open asks are lost and the hub says so.
"""

import asyncio
from dataclasses import dataclass
from ipaddress import ip_address
import json
import logging
import random
import re
import secrets
from typing import Any

import aiohttp
from yarl import URL

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_TOKEN, CONF_URL
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from . import entities

_LOGGER = logging.getLogger(__name__)

PATH = "/api/home-assistant"
PROTOCOL = 2

REQUEST_TIMEOUT = 10
# The hub answers a poll after 25 s at the latest.
POLL_TIMEOUT = 40
RETRY_MAX = 60
REPLY_MAX = 64 * 1024
ASKS_MAX = 16

# What each ask names, besides its id and its time.
FIELDS = {"list": set(), "read": {"entity"}, "set": {"entity", "on"}}
ID = re.compile(r"[A-Za-z0-9_-]{16,64}")


class HubError(Exception):
    """The hub could not be used."""


class HubAuthError(HubError):
    """The hub does not know the code (any more)."""


class HubVersionError(HubError):
    """The hub and this integration don't speak the same version: one of them needs an update."""


def hub_url(raw: str) -> str:
    """The hub's address in its plain form. The code travels in clear only inside this machine.

    Raises ValueError for anything but https://host[:port], or http:// with a literal loopback
    address (a name such as localhost could resolve to another machine).
    """
    url = URL(raw.strip())
    if not url.host or url.user or url.password or url.query or url.fragment:
        raise ValueError("not an address")
    if url.path not in ("", "/"):
        raise ValueError("no path")
    if url.scheme != "https" and not (url.scheme == "http" and ip_address(url.host).is_loopback):
        raise ValueError("not https")
    return str(url.origin())


async def call(
    hass: HomeAssistant,
    url: str,
    code: str,
    path: str = "",
    body: dict[str, Any] | None = None,
    timeout: float = REQUEST_TIMEOUT,
) -> dict[str, Any]:
    """One request to the hub. The code goes to this address only: redirects are not followed."""
    try:
        async with async_get_clientsession(hass).request(
            "GET" if body is None else "POST",
            f"{hub_url(url)}{PATH}{path}",
            headers={"Authorization": f"Bearer {code}"},
            json=body,
            allow_redirects=False,
            timeout=aiohttp.ClientTimeout(total=timeout),
        ) as resp:
            if resp.status == 401:
                raise HubAuthError("unknown code")
            if resp.status == 426:
                raise HubVersionError("another version: update the hub and this integration")
            if resp.status != 200:
                raise HubError(f"status {resp.status}")
            raw = bytearray()
            async for part in resp.content.iter_chunked(8192):
                raw += part
                if len(raw) > REPLY_MAX:
                    raise HubError("reply too large")
        reply = json.loads(raw)
    except (aiohttp.ClientError, TimeoutError, ValueError) as err:
        # The kind of error only: its text may hold the address.
        raise HubError(type(err).__name__) from err
    if not isinstance(reply, dict):
        raise HubError("not a reply")
    return reply


async def identify(hass: HomeAssistant, url: str, code: str) -> tuple[str, str]:
    """The source this code belongs to: its id and its name at the hub."""
    reply = await call(hass, url, code)
    source, name = reply.get("source"), reply.get("name")
    if reply.get("v") != PROTOCOL:
        raise HubVersionError("another version")
    if not isinstance(source, str) or not isinstance(name, str):
        raise HubError("not a reply")
    if not ID.fullmatch(source) or not 1 <= len(name) <= 64:
        raise HubError("not a reply")
    return source, name


@dataclass(frozen=True)
class Ask:
    """One thing the hub asks for: the list, one entity's state, or one set."""

    id: str
    op: str
    ttl: float
    entity: str = ""
    on: bool = False
    brightness: int | None = None


def parse_ask(raw: Any) -> Ask:
    """Exactly the three known asks; anything else raises ValueError."""
    if not isinstance(raw, dict):
        raise ValueError("not an ask")
    op = raw.get("op")
    if not isinstance(op, str) or op not in FIELDS:
        raise ValueError("unknown op")
    want = FIELDS[op]
    optional = {"brightness"} if op == "set" and raw.get("on") is True else set()
    extra = raw.keys() - {"id", "op", "ttlMs"} - want
    if want - raw.keys() or extra - optional:
        raise ValueError("wrong fields")
    ids = [raw.get("id"), *([raw["entity"]] if "entity" in want else [])]
    if not all(isinstance(i, str) and ID.fullmatch(i) for i in ids):
        raise ValueError("wrong id")
    ttl, on, level = raw.get("ttlMs"), raw.get("on", False), raw.get("brightness")
    if type(ttl) is not int or not 0 <= ttl <= 10_000 or type(on) is not bool:
        raise ValueError("wrong value")
    if "brightness" in raw and (type(level) is not int or not 1 <= level <= 100):
        raise ValueError("wrong brightness")
    return Ask(raw["id"], op, ttl / 1000, raw.get("entity", ""), on, level)


class Link:
    """The link of one entry."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Every load is a new session."""
        self.hass = hass
        self.entry = entry
        self.session = secrets.token_hex(16)

    async def _call(self, path: str, body: dict[str, Any], timeout: float) -> dict[str, Any]:
        data = self.entry.data
        body = {"session": self.session, **body}
        return await call(self.hass, data[CONF_URL], data[CONF_TOKEN], path, body, timeout)

    async def run(self) -> None:
        """Poll until the entry unloads. Only the poll is repeated, never an ask."""
        delay = 1
        failed = 0
        while True:
            began = self.hass.loop.time()
            try:
                reply = await self._call("/poll", {"v": PROTOCOL}, POLL_TIMEOUT)
                asks, held = reply.get("asks"), reply.get("heldMs")
                if not isinstance(asks, list) or len(asks) > ASKS_MAX or type(held) is not int:
                    raise HubError("not a reply")
            except HubError as err:
                failed += 1
                # Once per outage. Not the first: after a reload the hub may still wait for the
                # session before.
                if failed == 2:
                    _LOGGER.warning("The OpenShrimp hub can't be reached (%s); trying again", err)
                if isinstance(err, HubVersionError):
                    delay = RETRY_MAX
                if isinstance(err, HubAuthError):
                    # Removed at the hub: the owner links it again. Its file may also be damaged
                    # for now, so go on slowly.
                    self.entry.async_start_reauth(self.hass)
                    delay = RETRY_MAX
                await asyncio.sleep(delay * random.uniform(0.8, 1.2))
                delay = min(delay * 2, RETRY_MAX)
                continue
            if failed > 1:
                _LOGGER.info("Linked to the OpenShrimp hub again")
            failed, delay = 0, 1
            # An ask's time runs from when the hub sent it. That was `held` after the poll reached
            # the hub, so counting from the poll's start can only make it shorter.
            sent = began + max(0, held) / 1000
            for raw in asks:
                try:
                    ask = parse_ask(raw)
                except ValueError as err:
                    _LOGGER.warning("The OpenShrimp hub asked for something unknown: %s", err)
                    continue
                self.entry.async_create_background_task(
                    self.hass, self._answer(ask, sent + ask.ttl), "openshrimp ask"
                )

    async def _answer(self, ask: Ask, start_by: float) -> None:
        try:
            body = await self._carry_out(ask, start_by)
        except entities.Refused as err:
            body = {"error": err.code}
        except Exception:  # noqa: BLE001 (any device's integration may raise anything)
            _LOGGER.exception("A command or reading asked for by the OpenShrimp hub failed")
            body = {"error": "failed"}
        try:
            await self._call("/answer", {"id": ask.id, **body}, REQUEST_TIMEOUT)
        except HubError as err:
            _LOGGER.debug("An answer did not reach the OpenShrimp hub (%s)", err)

    async def _carry_out(self, ask: Ask, start_by: float) -> dict[str, Any]:
        if ask.op == "list":
            return {"entities": entities.describe(self.hass, self.entry)}
        if ask.op == "read":
            return {"state": entities.read(self.hass, self.entry, ask.entity)}
        await entities.set_power(
            self.hass, self.entry, ask.entity, ask.on, ask.brightness, start_by
        )
        return {"accepted": True}
