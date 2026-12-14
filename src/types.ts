// ─── Plugin identity ─────────────────────────────────────────────────────────
export const PLUGIN_NAME = 'homebridge-hubspace-platform';
export const PLATFORM_NAME = 'HubspacePlatform';

// ─── Homebridge config ────────────────────────────────────────────────────────
export interface HubspaceConfig {
  platform: string;
  name: string;
  username: string;
  password: string;
  /** Polling interval in seconds (default 300 with Conclave, 30 without). */
  pollingInterval?: number;
  /** Override path for the token cache JSON file. */
  tokenCachePath?: string;
  /** Log API/network activity: GET STATE, SET STATE, token refresh, Conclave connection, unsupported device details. */
  debug?: boolean;
  /** Log full device state on every poll cycle (very noisy). Implies debug. */
  verbose?: boolean;
  /** Expose Comfort Breeze as a separate HomeKit switch tile (default false). */
  exposeComfortBreeze?: boolean;
  /** Expose ceiling-fan master power (power[primary]) as a separate HomeKit switch tile (default false). */
  exposeMasterPowerSwitch?: boolean;
  /** Expose supported on-device light effects as separate HomeKit switches (default false). */
  exposeEffectSwitches?: boolean;
  /** Expose StatusFault on fans and lights when offline (non-standard — may not render in Apple Home; default false). */
  exposeStatusFault?: boolean;
  /** Set to true to disable the Conclave push connection and rely only on polling. */
  disableConclave?: boolean;
  /** Invert outlet/plug on-state (for devices that report state backwards; default false). */
  invertOutletStatus?: boolean;
  /** Rain-delay duration used by water timers when enabled from HomeKit. */
  rainDelayDays?: number;
  /** Comma-separated friendly names of devices to skip during discovery (e.g. "Ceiling Light, Bulb"). */
  excludedDevices?: string;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
export interface AuthTokens {
  /** Username the tokens were issued for — used to detect account changes. */
  username?: string;
  accessToken: string;
  refreshToken: string;
  /** Unix timestamp (ms) when the access token expires. */
  expiresAt: number;
  /** Unix timestamp (ms) when the refresh token expires. */
  refreshExpiresAt: number;
  /** Stable UUID identifying this client to the Conclave push service. */
  mobileDeviceId?: string;
}

/** Raw Keycloak token response. */
export interface KeycloakTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;          // seconds
  refresh_expires_in: number;  // seconds
  token_type: string;
  error?: string;
  error_description?: string;
}

// ─── Afero / Hubspace API ─────────────────────────────────────────────────────
export interface DeviceStateValue {
  functionClass: string;
  functionInstance: string | undefined;
  value: string | number | boolean | Record<string, unknown>;
  lastUpdateTime?: number;
}

export interface SemanticValueDefinition {
  name?: string;
  range?: {
    min?: number | null;
    max?: number | null;
    step?: number | null;
  };
}

export interface SemanticFunctionDefinition {
  functionClass?: string;
  functionInstance?: string;
  type?: string;
  values?: SemanticValueDefinition[];
  [key: string]: unknown;
}

/** Raw shape returned by semantics2 metadevices API. */
export interface HubspaceMetadeviceRaw {
  id: string;
  version?: number;
  typeId: string;
  friendlyName: string;
  deviceId?: string;
  semanticDescriptionKey?: string;
  description?: {
    device?: {
      deviceClass?: string;
      manufacturerName?: string;
      model?: string;
      defaultName?: string;
    };
    functions?: SemanticFunctionDefinition[];
  };
  state?: {
    metadeviceId: string;
    values: DeviceStateValue[];
  };
  children?: string[];
}

/** Normalised device used throughout the plugin. */
export interface HubspaceDevice {
  id: string;
  /** All device IDs that contribute state for this device (used when fan+ceiling-fan are merged). */
  allIds: string[];
  typeId: string;
  friendlyName: string;
  deviceClass: string;
  manufacturerName?: string;
  model?: string;
  /** Current state values for this device. */
  values: DeviceStateValue[];
  /** Discrete color-temperature category names advertised by semantics2, keyed by functionInstance. */
  colorTempCategories?: Record<string, Array<string | number>>;
  /** Discrete fan-speed category names advertised by semantics2, keyed by functionInstance. */
  fanSpeedCategories?: Record<string, string[]>;
  /** Raw semantic capability definitions retained for unsupported-device diagnostics. */
  semanticFunctions?: SemanticFunctionDefinition[];
}

// ─── Accessory context (persisted in PlatformAccessory.context) ───────────────
export interface HubspaceAccessoryContext {
  deviceId: string;
  deviceClass: string;
  typeId: string;
  friendlyName: string;
  manufacturerName?: string;
  model?: string;
  /** Set on companion accessories (e.g. Comfort Breeze) — skip in handler restore. */
  companionFor?: string;
  /** Last HomeKit watering duration selected for each water-timer spigot, in seconds. */
  waterTimerDurations?: Record<string, number>;
  /** Last non-zero fan speed reported or selected, in Hubspace's native format. */
  rememberedFanSpeed?: string | number;
}

// ─── Supported device classes ─────────────────────────────────────────────────
export const SUPPORTED_DEVICE_CLASSES = new Set([
  'light',
  'fan',
  'ceiling-fan',
  'outlet',
  'switch',
  'plug',
  'power-outlet',
  'portable-air-conditioner',
  'landscape-transformer',
  'door-lock',
  'water-leak-sensor',
  'water-timer',
]);

// ─── Function class constants (Hubspace / Afero capability names) ─────────────
export const FC = {
  POWER: 'power',
  TOGGLE: 'toggle',
  BRIGHTNESS: 'brightness',
  BRIGHTNESS_PRESETS: 'brightness-presets',
  COLOR_TEMP: 'color-temperature',
  COLOR_RGB: 'color-rgb',
  COLOR_MODE: 'color-mode',
  COLOR_SEQUENCE: 'color-sequence',
  FAN_SPEED: 'fan-speed',
  FAN_REVERSE: 'fan-reverse',
  AVAILABLE: 'available',
  MODE: 'mode',
  TEMPERATURE: 'temperature',
  OVERLOAD_STATE: 'overload-state',
  LOCK_CONTROL: 'lock-control',
  BATTERY_LEVEL: 'battery-level',
  WATER_DETECTED: 'water-detected',
  TIMER: 'timer',
  MAX_ON_TIME: 'max-on-time',
  SCHEDULE_PAUSE: 'schedule-pause',
} as const;

export type FunctionClass = (typeof FC)[keyof typeof FC];
