# OpenShrimp for Home Assistant

A custom integration that shares lights, switches and sensors you choose with your OpenShrimp hub.
The hub’s assistant and approved apps can read the selected entities. You can also allow them to
turn individual lights and switches on or off and dim compatible lights. Sensors are read-only.
FSL-1.1-ALv2.

Home Assistant calls the hub, never the other way round, and the hub gets no account for your home.
The integration checks your selections on every request and returns current readings on demand.

## Install

Needs Home Assistant 2026.12 (tested with 2026.12.3).

1. On the hub's machine: `openshrimp connection add <name> --home-assistant`. It prints a code,
   once.
2. Copy `custom_components/openshrimp` into the `custom_components` folder of your Home Assistant
   configuration and restart Home Assistant.
3. Settings, Devices & services, Add integration, **OpenShrimp**. Enter the hub's address
   (`https://…`, or `http://127.0.0.1:7970` when both run on one machine) and the code.
4. Select **Configure** and choose the entities the hub may read. Under **May also control**,
   select any of those lights and switches it may change. Nothing is shared by default.

Update the hub and this integration together. Both must support version 2 of the Home Assistant
link protocol. Existing light selections and approvals carry over.

To stop, remove the integration, or run `openshrimp connection remove <name>` on the hub. Home
Assistant stores the code in its configuration folder like other integrations' credentials, so a
backup contains it.

Details, limits and tests: [docs/agents/home.md](../../docs/agents/home.md#home-assistant).
