export type {
  CustomPickFn,
  ExtensionSpec,
  HookHandler,
  HostCapabilityProfile,
  NoArgsHandler,
  KeyedByConfig,
  KeyedBySourceFn,
  ParsedSubcommandArgs,
  PositionalArg,
  PresetField,
  PresetsSpec,
  SettingsItem,
  SettingsItemType,
  SettingsSection,
  SettingsSpec,
  SlashCommandSpec,
  SubcommandContext,
  SubcommandHandler,
  SubcommandSpec,
} from "./types.ts";

export type { CapabilityReadiness, CapabilityState } from "@gonk/tool-registry";

export { parseSubcommandArgs, stripVerb } from "./parse-args.ts";

export {
  deleteKeyedSetting,
  readKeyedSetting,
  resolveKeyedIndex,
  writeKeyedSetting,
} from "./keyed-by.ts";

export {
  applyPreset,
  deletePreset,
  readPresetCatalog,
  runPresetSubcommand,
  savePreset,
  snapshotPreset,
} from "./presets.ts";
export type { PresetCatalog, PresetSnapshot } from "./presets.ts";

export {
  clearSettingValue,
  coerceSettingValue,
  cycleValue,
  findItem,
  isCyclable,
  readSettingValue,
  renderSettingsStatus,
  runSetSubcommand,
  writeSettingValue,
} from "./settings.ts";

export { buildCommandHandler } from "./command.ts";

export {
  clearGonkExtensions,
  findGonkExtension,
  listGonkExtensions,
  probeReadiness,
  recordGonkExtension,
} from "./process-registry.ts";
export type { CapabilityReport, GonkExtensionRecord } from "./process-registry.ts";
