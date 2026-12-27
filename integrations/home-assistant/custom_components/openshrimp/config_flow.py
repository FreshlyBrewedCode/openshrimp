"""Link a hub, and choose what it gets."""

from collections.abc import Mapping
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlowWithReload,
)
from homeassistant.const import CONF_TOKEN, CONF_URL
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import (
    EntitySelector,
    EntitySelectorConfig,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from .const import CONF_CONTROL, CONF_ENTITIES, DOMAIN, ENTITIES_MAX
from .entities import CONTROLLABLE, KINDS, chosen, eligible, share
from .link import HubAuthError, HubError, HubVersionError, hub_url, identify

LINK_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_URL): TextSelector(TextSelectorConfig(type=TextSelectorType.URL)),
        vol.Required(CONF_TOKEN): TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD)),
    }
)


class OpenShrimpConfigFlow(ConfigFlow, domain=DOMAIN):
    """The hub's address and the code `connection add` printed."""

    VERSION = 1
    # 2: every kind in one list (entities.py).
    MINOR_VERSION = 2

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> "OpenShrimpOptionsFlow":
        """Choose what to share."""
        return OpenShrimpOptionsFlow()

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Link a hub."""
        return await self._link("user", user_input)

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Link the entry anew: another address, or another code."""
        return await self._link("reconfigure", user_input, self._get_reconfigure_entry())

    async def async_step_reauth(self, entry_data: Mapping[str, Any]) -> ConfigFlowResult:
        """The hub does not know the code any more."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for a new code."""
        return await self._link("reauth_confirm", user_input, self._get_reauth_entry())

    async def _link(
        self, step: str, user_input: dict[str, Any] | None, entry: ConfigEntry | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                url = hub_url(user_input[CONF_URL])
            except ValueError:
                errors[CONF_URL] = "invalid_url"
            else:
                code = user_input[CONF_TOKEN].strip()
                try:
                    source, name = await identify(self.hass, url, code)
                except HubAuthError:
                    errors[CONF_TOKEN] = "invalid_auth"
                except HubVersionError:
                    errors["base"] = "wrong_version"
                except HubError:
                    errors["base"] = "cannot_connect"
                else:
                    data = {CONF_URL: url, CONF_TOKEN: code}
                    return await self._linked(entry, source, name, data)
        # The address comes back into the form, the code never.
        shown = user_input or (entry.data if entry else {})
        schema = self.add_suggested_values_to_schema(
            LINK_SCHEMA, {k: v for k, v in shown.items() if k == CONF_URL}
        )
        return self.async_show_form(step_id=step, data_schema=schema, errors=errors)

    async def _linked(
        self, entry: ConfigEntry | None, source: str, name: str, data: dict[str, Any]
    ) -> ConfigFlowResult:
        title = f"OpenShrimp ({name})"
        other = await self.async_set_unique_id(source, raise_on_progress=entry is None)
        if entry is None:
            self._abort_if_unique_id_configured()
            return self.async_create_entry(title=title, data=data)
        if other and other.entry_id != entry.entry_id:
            return self.async_abort(reason="already_configured")
        return self.async_update_reload_and_abort(entry, unique_id=source, title=title, data=data)


class OpenShrimpOptionsFlow(OptionsFlowWithReload):
    """What the hub may read, and which lights and switches of it it may set."""

    # Which entity each entity id meant when the form was shown.
    _shown: dict[str, str]

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Both choices on one form. Nothing is shared until the owner picks it."""
        entry = self.config_entry
        errors: dict[str, str] = {}
        if user_input is not None:
            entities = self._picked(user_input.get(CONF_ENTITIES, []), KINDS)
            control = self._picked(user_input.get(CONF_CONTROL, []), CONTROLLABLE)
            if entities is None or control is None:
                errors["base"] = "changed"
            elif not control.keys() <= entities.keys():
                errors[CONF_CONTROL] = "control_not_shared"
            elif len(entities) > ENTITIES_MAX:
                errors[CONF_ENTITIES] = "too_many"
            else:
                current = entry.options.get(CONF_ENTITIES, [])
                records = share(current, entities.values(), set(control))
                return self.async_create_entry(data={CONF_ENTITIES: records})
        self._shown = eligible(self.hass, entry)
        schema = vol.Schema(
            {
                vol.Optional(CONF_ENTITIES, default=list): self._picker(KINDS),
                vol.Optional(CONF_CONTROL, default=list): self._picker(CONTROLLABLE),
            }
        )
        now = [(s, e.entity_id) for s, e in chosen(self.hass, entry) if e.entity_id in self._shown]
        suggested = {
            CONF_ENTITIES: [e for _, e in now],
            CONF_CONTROL: [e for s, e in now if s["writable"]],
        }
        if user_input and "base" not in errors:
            suggested = user_input
        return self.async_show_form(
            step_id="init",
            data_schema=self.add_suggested_values_to_schema(schema, suggested),
            errors=errors,
        )

    @callback
    def _picker(self, kinds: tuple[str, ...]) -> EntitySelector:
        ids = [e for e in self._shown if split_entity_id(e)[0] in kinds]
        return EntitySelector(
            EntitySelectorConfig(domain=list(kinds), multiple=True, include_entities=ids)
        )

    @callback
    def _picked(
        self, picked: list[str], kinds: tuple[str, ...]
    ) -> dict[str, er.RegistryEntry] | None:
        """The entities by registry id; None when an id stands for another one than on the form."""
        registry = er.async_get(self.hass)
        now = eligible(self.hass, self.config_entry)
        found = {}
        for picked_id in picked:
            entity = registry.async_get(picked_id)
            if not entity or entity.domain not in kinds or now.get(entity.entity_id) != entity.id:
                return None
            if picked_id != entity.id and self._shown.get(picked_id) != entity.id:
                return None
            found[entity.id] = entity
        return found
