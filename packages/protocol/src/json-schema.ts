import { z } from "zod";
import { OwnerPhoneMessage } from "./owner.ts";
import { DeviceMessage, HubMessage } from "./messages.ts";

/**
 * JSON Schemas for the device link and for requests from an enrolled phone.
 * Committed under `generated/` by `bun run generate`; a test fails when they are stale.
 */
export function jsonSchemas(): Record<string, object> {
  const opts = { target: "draft-2020-12", unrepresentable: "any" } as const;
  return {
    "owner-phone-message.schema.json": {
      $id: "https://openshrimp.dev/protocol/owner-phone-message.schema.json",
      title: "OpenShrimp owner phone → hub message",
      ...z.toJSONSchema(OwnerPhoneMessage, opts),
    },
    "device-message.schema.json": {
      $id: "https://openshrimp.dev/protocol/device-message.schema.json",
      title: "OpenShrimp device → hub message",
      ...z.toJSONSchema(DeviceMessage, opts),
    },
    "hub-message.schema.json": {
      $id: "https://openshrimp.dev/protocol/hub-message.schema.json",
      title: "OpenShrimp hub → device message",
      ...z.toJSONSchema(HubMessage, opts),
    },
  };
}

/** The contents of `generated/`, by file name. */
export function generatedFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [name, schema] of Object.entries(jsonSchemas()))
    files[name] = JSON.stringify(schema, null, 2) + "\n";
  return files;
}
