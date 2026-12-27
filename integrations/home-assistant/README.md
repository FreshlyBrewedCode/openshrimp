# OpenShrimp for Home Assistant

A custom integration that shares lights you choose with your OpenShrimp hub. The hub's assistant
and the apps you approve there can read them and, where you allow it, switch and dim them.
FSL-1.1-ALv2.

Home Assistant calls the hub, never the other way round, and the hub gets no account for your home.
It learns the names, power and brightness of the lights you choose, when it asks for them. Which
light it may use is checked here for every command.

## Install

Needs Home Assistant 2026.12 (tested with 2026.12.3).

1. On the hub's machine: `openshrimp connection add <name> --home-assistant`. It prints a code,
   once.
2. Copy `custom_components/openshrimp` into the `custom_components` folder of your Home Assistant
   configuration and restart Home Assistant.
3. Settings, Devices & services, Add integration, **OpenShrimp**. Enter the hub's address
   (`https://…`, or `http://127.0.0.1:7970` when both run on one machine) and the code.
4. **Configure**: choose the lights the hub may read, and those of them it may also set. Nothing is
   shared before that.

To stop, remove the integration, or run `openshrimp connection remove <name>` on the hub. Home
Assistant stores the code in its configuration folder like other integrations' credentials, so a
backup contains it.

Details, limits and tests: [docs/agents/home.md](../../docs/agents/home.md#home-assistant).
