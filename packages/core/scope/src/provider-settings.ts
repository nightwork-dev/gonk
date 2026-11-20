import type { ScopeStore } from "./types.ts";

/** Resolve a secret setting. `env:NAME` reads `NAME` from the environment; any
 *  other value is the secret itself. Empty or missing gives `undefined`. */
export function resolveSecretRef(
  value: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (!value) return undefined;
  return value.startsWith("env:") ? env[value.slice(4)] : value;
}

/** The endpoint fields every provider config may carry. */
export interface ProviderEndpointConfig {
  baseURL?: string;
  model?: string;
  apiKey?: string;
}

export interface ResolvedProviderSettings<C extends ProviderEndpointConfig> {
  /** `<prefix>.provider`, or `"default"`. */
  providerName: string;
  /** The named entry in `<prefix>.providers`, or the fallback. */
  base: C;
  /** `<prefix>.baseURL`, else the base config's. */
  baseURL: string | C["baseURL"];
  /** `<prefix>.model`, else the base config's. */
  model: string | C["model"];
  /** `<prefix>.apiKey`, else the base config's. Still a reference: pass it
   *  through {@link resolveSecretRef} at the point of use. */
  apiKey: string | C["apiKey"];
}

/** Read a named provider from scope settings: `<prefix>.provider` names an
 *  entry in `<prefix>.providers` (else `fallback`), and `<prefix>.baseURL`,
 *  `<prefix>.model` and `<prefix>.apiKey` override that entry's fields. */
export function resolveProviderSettings<C extends ProviderEndpointConfig>(
  scope: ScopeStore,
  prefix: string,
  fallback: C,
): ResolvedProviderSettings<C> {
  const providerName = scope.get<string>(`${prefix}.provider`) ?? "default";
  const providers = scope.get<Record<string, C>>(`${prefix}.providers`) ?? {};
  const base = providers[providerName] ?? fallback;
  // TypeScript widens `base.baseURL` to the constraint (`string | undefined`);
  // the casts restore `C`'s own field types, which `??` preserves.
  return {
    providerName,
    base,
    baseURL: (scope.get<string>(`${prefix}.baseURL`) ?? base.baseURL) as string | C["baseURL"],
    model: (scope.get<string>(`${prefix}.model`) ?? base.model) as string | C["model"],
    apiKey: (scope.get<string>(`${prefix}.apiKey`) ?? base.apiKey) as string | C["apiKey"],
  };
}
