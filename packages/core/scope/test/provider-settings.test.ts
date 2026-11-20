import { describe, expect, it } from "vitest";

import { MemoryScopeStore, resolveProviderSettings, resolveSecretRef } from "../src/index.ts";

describe("resolveSecretRef", () => {
  it("reads env:NAME from the environment and passes a literal through", () => {
    expect(resolveSecretRef("env:FAKE_KEY", { FAKE_KEY: "sk-fake" })).toBe("sk-fake");
    expect(resolveSecretRef("env:MISSING", {})).toBeUndefined();
    expect(resolveSecretRef("sk-literal", {})).toBe("sk-literal");
    expect(resolveSecretRef(undefined, {})).toBeUndefined();
    expect(resolveSecretRef("", {})).toBeUndefined();
  });
});

describe("resolveProviderSettings", () => {
  const fallback = { type: "openai-compat" as const, baseURL: "http://fallback/v1", model: "m0" };

  it("uses the fallback when nothing is configured", () => {
    const scope = new MemoryScopeStore();
    const out = resolveProviderSettings(scope, "embedding", fallback);
    expect(out).toEqual({
      providerName: "default",
      base: fallback,
      baseURL: "http://fallback/v1",
      model: "m0",
      apiKey: undefined,
    });
  });

  it("picks the named provider, then lets per-key settings win", () => {
    const scope = new MemoryScopeStore();
    scope.set("voice.tts.provider", "remote", "global");
    scope.set("voice.tts.providers", {
      remote: { type: "openai-compat", baseURL: "http://remote/v1", model: "tts-1", apiKey: "env:FAKE" },
    }, "global");
    scope.set("voice.tts.model", "tts-2", "global");
    const out = resolveProviderSettings(scope, "voice.tts", fallback);
    expect(out.providerName).toBe("remote");
    expect(out.base.baseURL).toBe("http://remote/v1");
    expect(out.baseURL).toBe("http://remote/v1");
    expect(out.model).toBe("tts-2");
    expect(out.apiKey).toBe("env:FAKE");
  });

  it("falls back when the named provider is missing from the map", () => {
    const scope = new MemoryScopeStore();
    scope.set("image.provider", "nope", "global");
    scope.set("image.apiKey", "literal", "global");
    const imageFallback: { type: "codex"; baseURL?: string; apiKey?: string } = { type: "codex" };
    const out = resolveProviderSettings(scope, "image", imageFallback);
    expect(out.providerName).toBe("nope");
    expect(out.base).toEqual({ type: "codex" });
    expect(out.apiKey).toBe("literal");
    expect(out.baseURL).toBeUndefined();
  });
});
