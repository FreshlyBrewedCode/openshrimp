import { rememberSecret } from "./redact.ts";
import { checkName, checkValue, type BackendInfo, type SecretStore } from "./store.ts";

/** Tests: secrets in memory only, gone with the process. */
export class MemorySecretStore implements SecretStore {
  readonly info: BackendInfo = {
    id: "memory",
    key: "memory",
    summary: "in memory (tests)",
    protects: "nothing is kept",
  };
  private readonly values = new Map<string, string>();

  async get(name: string) {
    const v = this.values.get(checkName(name)) ?? null;
    if (v !== null) rememberSecret(v);
    return v;
  }
  async set(name: string, value: string) {
    checkValue(checkName(name), value);
    rememberSecret(value);
    this.values.set(name, value);
  }
  async list() {
    return [...this.values.keys()].sort();
  }
  async remove(name: string) {
    return this.values.delete(checkName(name));
  }
}
