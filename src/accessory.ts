import type {
  PlatformAccessory,
  Service,
  CharacteristicValue,
  Logger,
} from 'homebridge';
import { isAxiosError } from 'axios';
import type { HubspacePlatform } from './platform';
import { HubspaceDevice, DeviceStateValue, FC, HubspaceAccessoryContext } from './types';
import {
  createLogger,
  hsvToRgb,
  rgbToHsv,
  parseColorRgb,
  kelvinToMired,
  parseKelvin,
  formatKelvinForHubspace,
  miredToKelvin,
  hubspeedToPercent,
  percentToHubspeed,
  formatStateValueForLog,
} from './utils';

type ColorTempCategory = {
  kelvin: number;
  value: string | number;
};

type EffectOption = {
  value: string;
  label: string;
};

const BRIGHTNESS_PRESET_LEVELS: Record<string, number> = {
  low: 33,
  medium: 66,
  high: 100,
};

const EFFECT_INSTANCE = 'preset';
const EFFECT_SUBTYPE_PREFIX = 'effect-';
const HIDDEN_EFFECTS = new Set(['demo-mcu']);
const SIRI_WARM_WHITE_HUE = { min: 28, max: 34 };
const SIRI_WARM_WHITE_SATURATION = { min: 30, max: 36 };
const SIRI_WARM_WHITE_KELVIN = 2825;
const SIRI_COOL_WHITE_HUE = { min: 204, max: 212 };
const SIRI_COOL_WHITE_SATURATION = { min: 14, max: 20 };
const SIRI_COOL_WHITE_KELVIN = 6200;
const KNOWN_EFFECTS: readonly EffectOption[] = [
  { value: 'steady-warm-white-mcu', label: 'Steady Warm White' },
  { value: 'steady-multi-mcu', label: 'Steady Multicolor' },
  { value: 'twinkle-warm-white-mcu', label: 'Twinkle Warm White' },
  { value: 'slow-fade-warm-white-mcu', label: 'Slow Fade Warm White' },
  { value: 'slow-fade-multi-mcu', label: 'Slow Fade Multicolor' },
  { value: 'slow-color-variable-mcu', label: 'Slow Color Variable' },
  { value: 'fast-flip-mcu', label: 'Fast Flip' },
  { value: 'slow-flip-mcu', label: 'Slow Flip' },
  { value: 'slow-fade-mcu', label: 'Slow Fade' },
];

function effectLabel(value: string): string {
  const known = KNOWN_EFFECTS.find(effect => effect.value === value);
  if (known) return known.label;
  return value
    .replace(/-mcu$/, '')
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// ─── Base accessory ───────────────────────────────────────────────────────────

export abstract class BaseHubspaceAccessory {
  protected readonly log: Logger;
  /** Map key: `functionClass:functionInstance` → latest value object. */
  protected stateMap: Map<string, DeviceStateValue> = new Map();
  /** Learned category values for color-temperature devices that reject arbitrary Kelvin writes. */
  private readonly colorTempCategories = new Map<string, ColorTempCategory[]>();
  protected offline = false;
  private pollFails = 0;
  private static readonly OFFLINE_THRESHOLD = 3;
  /**
   * When true, `available=false` in REST state sets No Response.
   * Most device classes opt in because `available` is the cloud's authoritative
   * reachability signal. Sleeping battery sensors override this because they
   * normally advertise unavailable between reports.
   */
  protected readonly availableOffline: boolean = true;

  constructor(
    protected readonly platform: HubspacePlatform,
    protected readonly accessory: PlatformAccessory,
    public device: HubspaceDevice,
  ) {
    this.log = createLogger(platform.log, 'Device');
    this.rebuildStateMap(device.values);
    this.loadColorTempCategories(device.colorTempCategories);
    this.setupAccessoryInfo();
    this.setupServices();
  }

  // ── Info service ─────────────────────────────────────────────────────────────

  private setupAccessoryInfo(): void {
    const info = this.accessory.getService(this.platform.Service.AccessoryInformation)
      ?? this.accessory.addService(this.platform.Service.AccessoryInformation);

    const maxInfoLength = 64;
    const safeName = (s: string | undefined, fallback: string): string =>
      ((s?.trim().length ?? 0) > 1 ? s!.trim() : fallback).slice(0, maxInfoLength);
    const reportedModel = this.device.model?.trim();
    const model = reportedModel && reportedModel.length > maxInfoLength && reportedModel.includes(',')
      ? reportedModel.split(',')[0]
      : reportedModel;

    info
      .setCharacteristic(this.platform.Characteristic.Manufacturer,
        safeName(this.device.manufacturerName, 'Hubspace'))
      .setCharacteristic(this.platform.Characteristic.Model,
        safeName(model, this.device.typeId))
      .setCharacteristic(this.platform.Characteristic.SerialNumber,
        safeName(this.device.id, this.device.id))
      .setCharacteristic(this.platform.Characteristic.Name,
        safeName(this.device.friendlyName, this.device.friendlyName));
  }

  // ── State map ─────────────────────────────────────────────────────────────────

  protected rebuildStateMap(values: DeviceStateValue[]): void {
    this.stateMap.clear();
    for (const v of values) {
      this.stateMap.set(`${v.functionClass}:${v.functionInstance}`, v);
    }
  }

  /** Find the first DeviceStateValue whose functionClass matches. */
  protected findValue(
    functionClass: string,
    functionInstance?: string,
  ): DeviceStateValue | undefined {
    for (const [, v] of this.stateMap) {
      if (v.functionClass !== functionClass) continue;
      if (functionInstance !== undefined && v.functionInstance !== functionInstance) continue;
      return v;
    }
    return undefined;
  }

  // ── Polling update ────────────────────────────────────────────────────────────

  /** Called by the platform on each poll cycle with fresh state data. */
  updateState(values: DeviceStateValue[]): void {
    const wasOffline = this.offline;
    this.pollFails = 0;
    this.rebuildStateMap(values);

    if (this.availableOffline) {
      const avail = this.findValue(FC.AVAILABLE);
      const isAvailable = avail === undefined
        || avail.value === true
        || avail.value === 'true'
        || avail.value === 1;
      this.offline = !isAvailable;
    } else {
      this.offline = false;
    }

    if (this.platform.verbose) {
      this.log.info(
        `State for "${this.device.friendlyName}": ` +
        values.map(formatStateValueForLog).join(', '),
      );
    }
    if (wasOffline && !this.offline) {
      this.log.info(`"${this.device.friendlyName}" is back online — clearing No Response.`);
    } else if (!wasOffline && this.offline) {
      this.log.warn(`"${this.device.friendlyName}" is offline (not available) — setting No Response.`);
    }
    this.pushCharacteristics();
  }

  /** Called by the platform when a poll attempt fails for this device. */
  markPollFailed(): void {
    this.pollFails++;
    if (this.pollFails >= BaseHubspaceAccessory.OFFLINE_THRESHOLD && !this.offline) {
      this.offline = true;
      this.log.warn(`"${this.device.friendlyName}" unreachable after ${this.pollFails} failed polls — setting No Response.`);
      this.pushCharacteristics();
    }
  }

  // ── Fault status ──────────────────────────────────────────────────────────────

  /** Returns a HapStatusError for use with updateCharacteristic when offline. */
  protected get noResponse(): Error {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new (this.platform.api.hap as any).HapStatusError(
      this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    ) as Error;
  }

  protected getStatusFault(): CharacteristicValue {
    if (this.offline) return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
    for (const [key, v] of this.stateMap) {
      if (key.startsWith('error-flag:') && v.value === true) {
        return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
      }
      // Devices that report error[name]=normal|<fault-code> (e.g. portable AC)
      if (key.startsWith('error:') && v.value !== 'normal') {
        return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
      }
    }
    return this.platform.Characteristic.StatusFault.NO_FAULT;
  }

  // ── Abstract interface ────────────────────────────────────────────────────────

  protected abstract setupServices(): void;

  /** Push the latest cached state into HomeKit characteristics. */
  protected abstract pushCharacteristics(): void;

  // ── Helpers ───────────────────────────────────────────────────────────────────

  // Coalescing write queue: patches enqueued within the same event-loop tick are
  // merged into a single PUT, preventing concurrent-request 400s from the API.
  private readonly pendingWrites = new Map<string, Partial<DeviceStateValue>>();
  private writeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private writeInFlight = false;

  protected setDeviceValues(values: Partial<DeviceStateValue>[]): void {
    this.applyOptimisticUpdate(values);
    for (const patch of values) {
      const key = `${patch.functionClass}:${patch.functionInstance ?? ''}`;
      this.pendingWrites.set(key, patch);
    }
    this.scheduleWriteFlush();
  }

  private scheduleWriteFlush(): void {
    if (!this.writeFlushTimer) {
      this.writeFlushTimer = setTimeout(() => void this.flushWrites(), 0);
    }
  }

  private async flushWrites(): Promise<void> {
    this.writeFlushTimer = null;
    if (this.writeInFlight) return;
    if (this.pendingWrites.size === 0) return;
    const patches = [...this.pendingWrites.values()];
    this.pendingWrites.clear();
    this.writeInFlight = true;
    try {
      await this.platform.client.setDeviceState(this.device.id, patches);
      this.platform.scheduleQuickPoll(this.device.id, 3000);
    } catch (err) {
      if (await this.retryWithAllowedColorTemperature(err, patches)) {
        this.platform.scheduleQuickPoll(this.device.id, 3000);
        return;
      }
      const detail = isAxiosError(err)
        ? `HTTP ${err.response?.status} — ${err.response?.data?.error ?? JSON.stringify(err.response?.data) ?? err.message}` +
          (err.response?.data?.requestId ? ` (requestId: ${err.response.data.requestId})` : '')
        : String(err);
      const patchSummary = patches.map(p => `${p.functionClass}[${p.functionInstance}]=${JSON.stringify(p.value)}`).join(', ');
      this.log.error(`Failed to set state for "${this.device.friendlyName}": ${detail} | sent: ${patchSummary}`);
      this.platform.scheduleQuickPoll(this.device.id, 0);
    } finally {
      this.writeInFlight = false;
      if (this.pendingWrites.size > 0) {
        this.scheduleWriteFlush();
      }
    }
  }

  private applyOptimisticUpdate(patches: Partial<DeviceStateValue>[]): void {
    for (const patch of patches) {
      if (!patch.functionClass) continue;
      const key = `${patch.functionClass}:${patch.functionInstance}`;
      const existing = this.stateMap.get(key);
      if (existing) {
        this.stateMap.set(key, { ...existing, value: patch.value as DeviceStateValue['value'] });
      } else {
        this.stateMap.set(key, patch as DeviceStateValue);
      }
    }
    this.pushCharacteristics();
  }

  /** Build a minimal state patch using the existing functionInstance. */
  protected buildPatch(
    functionClass: string,
    value: DeviceStateValue['value'],
    functionInstance?: string,
  ): Partial<DeviceStateValue> {
    const existing = this.findValue(functionClass, functionInstance);
    return {
      functionClass,
      functionInstance: existing !== undefined ? existing.functionInstance : (functionInstance ?? 'primary'),
      value,
    };
  }

  protected colorTempPatchValue(kelvin: number, current: DeviceStateValue | undefined): string | number {
    const allowed = this.colorTempCategories.get(this.stateKey(FC.COLOR_TEMP, current?.functionInstance));
    if (allowed) {
      return this.nearestColorTempCategory(kelvin, allowed).value;
    }
    return formatKelvinForHubspace(kelvin, current?.value);
  }

  private async retryWithAllowedColorTemperature(
    err: unknown,
    patches: Partial<DeviceStateValue>[],
  ): Promise<boolean> {
    if (!isAxiosError(err) || err.response?.status !== 400) return false;

    const allowed = this.parseAllowedKelvinValues(err.response?.data?.error);
    if (allowed.length === 0) return false;

    let changed = false;
    const retryPatches = patches.map((patch) => {
      if (patch.functionClass !== FC.COLOR_TEMP) return patch;

      const requestedKelvin = parseKelvin(patch.value);
      if (requestedKelvin === null) return patch;

      const snapped = this.nearestColorTempCategory(requestedKelvin, allowed);
      const retryPatch = {
        ...patch,
        value: snapped.value,
      };
      this.colorTempCategories.set(this.stateKey(FC.COLOR_TEMP, patch.functionInstance), allowed);
      changed = changed || retryPatch.value !== patch.value;
      return retryPatch;
    });

    if (!changed) return false;

    await this.platform.client.setDeviceState(this.device.id, retryPatches);
    this.applyOptimisticUpdate(retryPatches);
    if (this.platform.debug) {
      this.log.info(
        `Retried color-temperature for "${this.device.friendlyName}" with nearest supported value: ` +
        retryPatches
          .filter(p => p.functionClass === FC.COLOR_TEMP)
          .map(p => `${p.functionClass}[${p.functionInstance}]=${JSON.stringify(p.value)}`)
          .join(', '),
      );
    }
    return true;
  }

  private parseAllowedKelvinValues(error: unknown): ColorTempCategory[] {
    if (typeof error !== 'string' || !error.includes('color-temperature')) return [];

    const values = new Map<number, string>();
    const re = /\bname=([0-9]+(?:\.[0-9]+)?)\s*K\b/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(error)) !== null) {
      const kelvin = Number(match[1]);
      if (Number.isFinite(kelvin)) values.set(kelvin, `${match[1]}K`);
    }

    return [...values.entries()]
      .map(([kelvin, value]) => ({ kelvin, value }))
      .sort((a, b) => a.kelvin - b.kelvin);
  }

  private nearestColorTempCategory(kelvin: number, allowed: ColorTempCategory[]): ColorTempCategory {
    return allowed.reduce((nearest, candidate) =>
      Math.abs(candidate.kelvin - kelvin) < Math.abs(nearest.kelvin - kelvin) ? candidate : nearest,
    allowed[0]);
  }

  private loadColorTempCategories(categories: Record<string, Array<string | number>> | undefined): void {
    for (const [instance, values] of Object.entries(categories ?? {})) {
      const parsed = values
        .map(value => ({ kelvin: parseKelvin(value), value }))
        .filter((item): item is ColorTempCategory => item.kelvin !== null);
      if (parsed.length > 0) {
        this.colorTempCategories.set(this.stateKey(FC.COLOR_TEMP, instance === 'undefined' ? undefined : instance), parsed);
      }
    }
  }

  private stateKey(functionClass: string, functionInstance: string | undefined): string {
    return `${functionClass}:${functionInstance}`;
  }
}

// ─── Light accessory ──────────────────────────────────────────────────────────

export class LightAccessory extends BaseHubspaceAccessory {
  declare private svcs: Map<string | undefined, Service>;
  declare private effects: EffectOption[];
  declare private effectSvcs: Map<string, Service>;
  /** Tracks pending HomeKit hue/saturation by light endpoint so they can be combined. */
  private readonly pendingHue = new Map<string | undefined, number>();
  private readonly pendingSat = new Map<string | undefined, number>();

  private get lightInstances(): Array<string | undefined> {
    const instances = new Set<string>();
    const endpointClasses: string[] = [
      FC.POWER,
      FC.BRIGHTNESS,
      FC.BRIGHTNESS_PRESETS,
      FC.COLOR_TEMP,
      FC.COLOR_RGB,
      FC.COLOR_MODE,
    ];
    for (const [, v] of this.stateMap) {
      if (!endpointClasses.includes(v.functionClass)) {
        continue;
      }
      const instance = v.functionInstance;
      if (instance === undefined || instance === 'default' || instance === 'global' || instance === 'primary') {
        continue;
      }
      instances.add(instance);
    }
    return instances.size > 1 ? [...instances].sort() : [undefined];
  }

  protected setupServices(): void {
    const instances = this.lightInstances;
    this.svcs = new Map();
    if (instances.length > 1 && this.platform.debug) {
      this.log.info(
        `Registered split light "${this.device.friendlyName}" with endpoints: ${instances.join(', ')}`,
      );
    }

    for (const instance of instances) {
      const svc = this.getLightService(instance, instances.length > 1);
      this.svcs.set(instance, svc);

      // Power (always present).
      svc.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getPower(instance);
        })
        .onSet((v) => { void this.setPower(instance, v as boolean); });

      // Brightness.
      if (this.findLightValue(FC.BRIGHTNESS, instance) ||
          this.findLightValue(FC.BRIGHTNESS_PRESETS, instance)) {
        svc.getCharacteristic(this.platform.Characteristic.Brightness)
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getBrightness(instance);
          })
          .onSet((v) => { void this.setBrightness(instance, v as number); });
      }

      // Color temperature.
      if (this.findLightValue(FC.COLOR_TEMP, instance)) {
        const minK = 2700, maxK = 6500;
        svc.getCharacteristic(this.platform.Characteristic.ColorTemperature)
          .setProps({ minValue: kelvinToMired(maxK), maxValue: kelvinToMired(minK) })
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getColorTemp(instance);
          })
          .onSet((v) => { void this.setColorTemp(instance, v as number); });
      }

      // RGB color (Hue + Saturation).
      if (this.findLightValue(FC.COLOR_RGB, instance)) {
        svc.getCharacteristic(this.platform.Characteristic.Hue)
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getHue(instance);
          })
          .onSet((v) => { void this.setPendingHue(instance, v as number); });

        svc.getCharacteristic(this.platform.Characteristic.Saturation)
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getSaturation(instance);
          })
          .onSet((v) => { void this.setPendingSat(instance, v as number); });
      }

      // Non-standard: StatusFault for offline detection (opt-in; may not render in Apple Home).
      if (this.platform.exposeStatusFault) {
        svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        svc.getCharacteristic(this.platform.Characteristic.StatusFault)
          .onGet(() => this.getStatusFault());
      }
    }

    this.setupEffectSwitches(instances.length === 1 ? this.svcs.get(instances[0]) : undefined);
  }

  private advertisedEffects(): string[] {
    const definition = this.device.semanticFunctions?.find(fn =>
      fn.functionClass === FC.COLOR_SEQUENCE && fn.functionInstance === EFFECT_INSTANCE && fn.type === 'category');
    return (definition?.values ?? [])
      .map(value => value.name)
      .filter((value): value is string => typeof value === 'string' && value.length > 0);
  }

  private availableEffects(): EffectOption[] {
    if (!this.findValue(FC.COLOR_SEQUENCE, EFFECT_INSTANCE) || !this.findValue(FC.BRIGHTNESS_PRESETS)) {
      return [];
    }

    const advertised = this.advertisedEffects();
    const names = advertised.length > 0 ? advertised : KNOWN_EFFECTS.map(effect => effect.value);
    const order = new Map(KNOWN_EFFECTS.map((effect, index) => [effect.value, index]));
    return [...new Set(names)]
      .filter(name => !HIDDEN_EFFECTS.has(name))
      .sort((a, b) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size))
      .map(value => ({ value, label: effectLabel(value) }));
  }

  private setupEffectSwitches(lightSvc: Service | undefined): void {
    this.effectSvcs = new Map();
    this.effects = this.platform.exposeEffectSwitches ? this.availableEffects() : [];

    if (!this.platform.exposeEffectSwitches || this.stateMap.size > 0) {
      this.removeStaleEffectSwitches();
    }
    if (this.effects.length === 0) return;

    lightSvc?.setPrimaryService(true);
    for (const effect of this.effects) {
      const subtype = `${EFFECT_SUBTYPE_PREFIX}${effect.value}`;
      const name = `${this.device.friendlyName} ${effect.label}`;
      let service = this.accessory.services.find(
        (candidate: { subtype?: string }) => candidate.subtype === subtype,
      ) as Service | undefined;
      if (!service) {
        service = this.accessory.addService(this.platform.Service.Switch, name, subtype);
        service.addOptionalCharacteristic(this.platform.Characteristic.ConfiguredName);
        service.setCharacteristic(this.platform.Characteristic.ConfiguredName, name);
      }

      service.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getSelectedEffect() === effect.value;
        })
        .onSet(value => {
          if (value === true) {
            this.setEffect(effect.value);
          } else {
            setTimeout(() => this.pushEffectCharacteristics(), 0);
          }
        });
      this.effectSvcs.set(effect.value, service);
    }
  }

  private removeStaleEffectSwitches(): void {
    const keep = new Set(this.effects.map(effect => `${EFFECT_SUBTYPE_PREFIX}${effect.value}`));
    const stale = this.accessory.services.filter(
      (service: { subtype?: string }) =>
        service.subtype?.startsWith(EFFECT_SUBTYPE_PREFIX) && !keep.has(service.subtype),
    );
    for (const service of stale) {
      this.accessory.removeService(service as Service);
    }
  }

  private getLightService(instance: string | undefined, multiEndpoint: boolean): Service {
    if (!multiEndpoint) {
      return this.accessory.getService(this.platform.Service.Lightbulb) ??
        this.accessory.addService(this.platform.Service.Lightbulb, this.device.friendlyName);
    }

    const existing = this.accessory.services.find((s: { subtype?: string }) => s.subtype === instance);
    if (existing) return existing as Service;

    const label = this.lightInstanceLabel(instance);
    return this.accessory.addService(
      this.platform.Service.Lightbulb,
      `${this.device.friendlyName} ${label}`,
      instance,
    );
  }

  private lightInstanceLabel(instance: string | undefined): string {
    if (!instance) return this.device.friendlyName;
    return instance
      .split(/[-_ ]+/)
      .filter(Boolean)
      .map(part => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private findLightValue(functionClass: string, instance: string | undefined): DeviceStateValue | undefined {
    return instance === undefined ? this.findValue(functionClass) : this.findValue(functionClass, instance);
  }

  private buildLightPatch(
    functionClass: string,
    value: DeviceStateValue['value'],
    instance: string | undefined,
  ): Partial<DeviceStateValue> {
    return this.buildPatch(functionClass, value, instance);
  }

  // ── Getters ───────────────────────────────────────────────────────────────────

  private getPower(instance: string | undefined): CharacteristicValue {
    const v = this.findLightValue(FC.POWER, instance);
    return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
  }

  private getBrightness(instance: string | undefined): CharacteristicValue {
    const v = this.findLightValue(FC.BRIGHTNESS, instance);
    if (v) return Math.round(Number(v.value));
    const preset = this.findLightValue(FC.BRIGHTNESS_PRESETS, instance)?.value;
    return BRIGHTNESS_PRESET_LEVELS[String(preset).toLowerCase()] ?? 100;
  }

  private getSelectedEffect(): string | undefined {
    const value = this.findValue(FC.COLOR_SEQUENCE, EFFECT_INSTANCE)?.value;
    return typeof value === 'string' ? value : undefined;
  }

  private getColorTemp(instance: string | undefined): CharacteristicValue {
    const v = this.findLightValue(FC.COLOR_TEMP, instance);
    if (!v) return 370; // 2702 K default
    const kelvin = parseKelvin(v.value);
    if (kelvin === null) return 370;
    const minMired = kelvinToMired(6500); // 154
    const maxMired = kelvinToMired(2700); // 370
    return Math.min(maxMired, Math.max(minMired, kelvinToMired(kelvin)));
  }

  private getHue(instance: string | undefined): CharacteristicValue {
    const v = this.findLightValue(FC.COLOR_RGB, instance);
    if (!v) return 0;
    return rgbToHsv(...parseColorRgb(v.value))[0];
  }

  private getSaturation(instance: string | undefined): CharacteristicValue {
    const v = this.findLightValue(FC.COLOR_RGB, instance);
    if (!v) return 0;
    return rgbToHsv(...parseColorRgb(v.value))[1];
  }

  // ── Setters ───────────────────────────────────────────────────────────────────

  private async setPower(instance: string | undefined, on: boolean): Promise<void> {
    this.setDeviceValues([this.buildLightPatch(FC.POWER, on ? 'on' : 'off', instance)]);
  }

  private readonly brightnessTimers = new Map<string | undefined, ReturnType<typeof setTimeout>>();

  private async setBrightness(instance: string | undefined, value: number): Promise<void> {
    const existingTimer = this.brightnessTimers.get(instance);
    if (existingTimer) clearTimeout(existingTimer);
    this.brightnessTimers.set(instance, setTimeout(async () => {
      this.brightnessTimers.delete(instance);
      const rounded = Math.round(value);
      const usesPresets = !this.findLightValue(FC.BRIGHTNESS, instance)
        && this.findLightValue(FC.BRIGHTNESS_PRESETS, instance) !== undefined;

      if (usesPresets && rounded <= 0) {
        this.setDeviceValues([this.buildLightPatch(FC.POWER, 'off', instance)]);
        return;
      }
      const patches: Partial<DeviceStateValue>[] = [
        usesPresets
          ? this.buildLightPatch(FC.BRIGHTNESS_PRESETS, this.brightnessToPreset(rounded), instance)
          : this.buildLightPatch(FC.BRIGHTNESS, rounded, instance),
      ];
      if (rounded > 0 && !this.getPower(instance)) {
        patches.push(this.buildLightPatch(FC.POWER, 'on', instance));
      }
      this.setDeviceValues(patches);
    }, 300));
  }

  private brightnessToPreset(value: number): string {
    if (value <= 33) return 'low';
    if (value <= 66) return 'medium';
    return 'high';
  }

  private setEffect(effect: string): void {
    const patches: Partial<DeviceStateValue>[] = [
      this.buildPatch(FC.COLOR_SEQUENCE, effect, EFFECT_INSTANCE),
    ];
    if (this.findValue(FC.COLOR_MODE)) {
      patches.push(this.buildPatch(FC.COLOR_MODE, 'sequence'));
    }
    if (!this.getPower(undefined)) {
      patches.push(this.buildPatch(FC.POWER, 'on'));
    }
    this.setDeviceValues(patches);
  }

  private pushEffectCharacteristics(): void {
    for (const [value, service] of this.effectSvcs) {
      if (this.offline) {
        service.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      } else {
        service.updateCharacteristic(
          this.platform.Characteristic.On,
          this.getSelectedEffect() === value,
        );
      }
    }
  }

  private readonly colorTempTimers = new Map<string | undefined, ReturnType<typeof setTimeout>>();

  private async setColorTemp(instance: string | undefined, mireds: number): Promise<void> {
    const existingTimer = this.colorTempTimers.get(instance);
    if (existingTimer) clearTimeout(existingTimer);
    this.colorTempTimers.set(instance, setTimeout(async () => {
      const k = miredToKelvin(mireds);
      const current = this.findLightValue(FC.COLOR_TEMP, instance);
      const patches: Partial<DeviceStateValue>[] = [
        this.buildLightPatch(FC.COLOR_TEMP, this.colorTempPatchValue(k, current), instance),
      ];
      if (this.findLightValue(FC.COLOR_MODE, instance)) {
        patches.push(this.buildLightPatch(FC.COLOR_MODE, 'white', instance));
      }
      this.setDeviceValues(patches);
      this.colorTempTimers.delete(instance);
    }, 300));
  }

  private async setPendingHue(instance: string | undefined, h: number): Promise<void> {
    this.pendingHue.set(instance, h);
    await this.flushColor(instance);
  }

  private async setPendingSat(instance: string | undefined, s: number): Promise<void> {
    this.pendingSat.set(instance, s);
    await this.flushColor(instance);
  }

  /** Debounce hue + saturation into a single RGB set call. */
  private readonly flushColorTimers = new Map<string | undefined, ReturnType<typeof setTimeout>>();

  private async flushColor(instance: string | undefined): Promise<void> {
    const existingTimer = this.flushColorTimers.get(instance);
    if (existingTimer) clearTimeout(existingTimer);
    this.flushColorTimers.set(instance, setTimeout(async () => {
      const h = this.pendingHue.get(instance) ?? this.getHue(instance) as number;
      const s = this.pendingSat.get(instance) ?? this.getSaturation(instance) as number;
      const colorMode = this.findLightValue(FC.COLOR_MODE, instance);
      const colorTemp = this.findLightValue(FC.COLOR_TEMP, instance);
      const supportsDedicatedWhite = colorMode !== undefined && colorTemp !== undefined;
      const brightness = this.getBrightness(instance) as number;
      const isSiriWarmWhite = supportsDedicatedWhite
        && h >= SIRI_WARM_WHITE_HUE.min && h <= SIRI_WARM_WHITE_HUE.max
        && s >= SIRI_WARM_WHITE_SATURATION.min && s <= SIRI_WARM_WHITE_SATURATION.max;
      const isSiriCoolWhite = supportsDedicatedWhite
        && h >= SIRI_COOL_WHITE_HUE.min && h <= SIRI_COOL_WHITE_HUE.max
        && s >= SIRI_COOL_WHITE_SATURATION.min && s <= SIRI_COOL_WHITE_SATURATION.max;
      const route = isSiriWarmWhite
        ? 'warm-white'
        : isSiriCoolWhite
          ? 'cool-white'
          : s === 0 && supportsDedicatedWhite ? 'white' : 'rgb';
      if (this.platform.debug) {
        this.log.info(
          `HomeKit color selection for "${this.device.friendlyName}" ` +
          `[${instance ?? 'default'}]: hue=${h}, saturation=${s}, brightness=${brightness}, route=${route}`,
        );
      }
      let patches: Partial<DeviceStateValue>[];

      if (route === 'warm-white' || route === 'cool-white') {
        const kelvin = route === 'warm-white' ? SIRI_WARM_WHITE_KELVIN : SIRI_COOL_WHITE_KELVIN;
        patches = [
          this.buildLightPatch(
            FC.COLOR_TEMP,
            this.colorTempPatchValue(kelvin, colorTemp),
            instance,
          ),
          this.buildLightPatch(FC.COLOR_MODE, 'white', instance),
        ];
      } else if (route === 'white') {
        // A neutral HomeKit color should use the bulb's brighter white LEDs,
        // retaining the last selected white temperature.
        patches = [this.buildLightPatch(FC.COLOR_MODE, 'white', instance)];
      } else {
        const [r, g, b] = hsvToRgb(h, s, brightness);
        const rgbPatch = this.buildLightPatch(FC.COLOR_RGB, '', instance);
        rgbPatch.value = { 'color-rgb': { r, g, b } };
        patches = [rgbPatch];
        if (colorMode) {
          patches.push(this.buildLightPatch(FC.COLOR_MODE, 'color', instance));
        }
      }
      this.setDeviceValues(patches);
      this.pendingHue.delete(instance);
      this.pendingSat.delete(instance);
      this.flushColorTimers.delete(instance);
    }, 150));
  }

  // ── Push ──────────────────────────────────────────────────────────────────────

  protected pushCharacteristics(): void {
    if (this.platform.exposeStatusFault) {
      for (const [, svc] of this.svcs) {
        svc.updateCharacteristic(
          this.platform.Characteristic.StatusFault, this.getStatusFault());
      }
    }
    if (this.offline) {
      for (const [, svc] of this.svcs) {
        svc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      }
      this.pushEffectCharacteristics();
      return;
    }
    for (const [instance, svc] of this.svcs) {
      svc.updateCharacteristic(this.platform.Characteristic.On, this.getPower(instance));

      if (this.findLightValue(FC.BRIGHTNESS, instance) ||
          this.findLightValue(FC.BRIGHTNESS_PRESETS, instance)) {
        svc.updateCharacteristic(
          this.platform.Characteristic.Brightness, this.getBrightness(instance));
      }
      if (this.findLightValue(FC.COLOR_TEMP, instance)) {
        svc.updateCharacteristic(
          this.platform.Characteristic.ColorTemperature, this.getColorTemp(instance));
      }
      if (this.findLightValue(FC.COLOR_RGB, instance)) {
        svc.updateCharacteristic(this.platform.Characteristic.Hue, this.getHue(instance));
        svc.updateCharacteristic(
          this.platform.Characteristic.Saturation, this.getSaturation(instance));
      }
    }
    this.pushEffectCharacteristics();
  }
}

// ─── Fan accessory (fan + optional light kit) ─────────────────────────────────

export class FanAccessory extends BaseHubspaceAccessory {
  declare private fanSvc: Service;
  declare private lightSvc: Service | null;
  private cbAcc: PlatformAccessory | null = null;
  private mpAcc: PlatformAccessory | null = null;
  declare private rememberedFanSpeedValue: DeviceStateValue['value'] | null;
  declare private restoreFanSpeedValue: DeviceStateValue['value'] | null;
  declare private restoreFanSpeedTimer: ReturnType<typeof setTimeout> | null;
  declare private suppressTurnOnSpeedPercent: number | null;
  declare private suppressTurnOnSpeedTimer: ReturnType<typeof setTimeout> | null;

  protected setupServices(): void {
    this.lightSvc = null;
    this.rememberedFanSpeedValue = null;
    this.restoreFanSpeedValue = null;
    this.restoreFanSpeedTimer = null;
    this.suppressTurnOnSpeedPercent = null;
    this.suppressTurnOnSpeedTimer = null;

    // ── Fan service ───────────────────────────────────────────────────────────
    this.fanSvc =
      this.accessory.getService(this.platform.Service.Fanv2) ??
      this.accessory.addService(this.platform.Service.Fanv2, this.device.friendlyName);

    // Active (fan power — use functionInstance that is NOT "light-power").
    const fanPower = this.findFanPowerValue();
    this.fanSvc.getCharacteristic(this.platform.Characteristic.Active)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getFanActive();
      })
      .onSet((v) => { void this.setFanActive(v as number, fanPower?.functionInstance); });

    // Rotation speed — use the device's advertised steps when available.
    if (this.findValue(FC.FAN_SPEED)) {
      const context = this.accessory.context as HubspaceAccessoryContext;
      const persistedSpeed = context.rememberedFanSpeed;
      if (
        (typeof persistedSpeed === 'string' || typeof persistedSpeed === 'number')
        && hubspeedToPercent(String(persistedSpeed)) > 0
      ) {
        this.rememberedFanSpeedValue = persistedSpeed;
      }
      this.rememberCurrentFanSpeed();
      const speedStep = this.getFanSpeedStep();
      this.fanSvc.getCharacteristic(this.platform.Characteristic.RotationSpeed)
        .updateValue(this.getFanSpeed())
        .setProps({ minValue: 0, maxValue: 100, minStep: speedStep })
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getFanSpeed();
        })
        .onSet((v) => { void this.setFanSpeed(v as number); });
    }

    // Rotation direction — auto-exposed when device reports fan-reverse.
    if (this.findValue(FC.FAN_REVERSE)) {
      this.fanSvc.getCharacteristic(this.platform.Characteristic.RotationDirection)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getFanDirection();
        })
        .onSet((v) => { void this.setFanDirection(v as number); });
    }

    // Non-standard: StatusFault for offline detection (opt-in; may not render in AppleHome).
    if (this.platform.exposeStatusFault) {
      this.fanSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
      this.fanSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
        .onGet(() => this.getStatusFault());
    }

    // ── Optional light kit service ────────────────────────────────────────────
    const lightPower = this.findValue(FC.POWER, 'light-power');
    const hasBrightness = this.findValue(FC.BRIGHTNESS) !== undefined;
    const hasColorTemp = this.findValue(FC.COLOR_TEMP) !== undefined;
    if (lightPower) {
      this.lightSvc =
        this.accessory.getService(this.platform.Service.Lightbulb) ??
        this.accessory.addService(
          this.platform.Service.Lightbulb,
          `${this.device.friendlyName} Light`,
        );

      this.lightSvc.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getLightPower();
        })
        .onSet((v) => { void this.setLightPower(v as boolean); });

      if (hasBrightness) {
        this.lightSvc.getCharacteristic(this.platform.Characteristic.Brightness)
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getLightBrightness();
          })
          .onSet((v) => { void this.setLightBrightness(v as number); });
      }

      if (hasColorTemp) {
        const minK = 2700, maxK = 6500;
        this.lightSvc.getCharacteristic(this.platform.Characteristic.ColorTemperature)
          .setProps({ minValue: kelvinToMired(maxK), maxValue: kelvinToMired(minK) })
          .onGet(() => {
            if (this.offline) throw this.noResponse;
            return this.getLightColorTemp();
          })
          .onSet((v) => { void this.setLightColorTemp(v as number); });
      }
    }

  }

  // ── Fan getters / setters ─────────────────────────────────────────────────────

  override updateState(values: DeviceStateValue[]): void {
    const incomingPower = this.findFanPowerValueIn(values);
    const incomingActive = incomingPower?.value === 'on'
      || incomingPower?.value === 'true'
      || incomingPower?.value === true
      || incomingPower?.value === 1;
    const incomingSpeed = values.find(v => v.functionClass === FC.FAN_SPEED);
    if (incomingSpeed && incomingActive && !this.isRestoringDifferentFanSpeed(incomingSpeed.value)) {
      this.rememberFanSpeed(incomingSpeed.value);
    }
    super.updateState(values);
  }

  private findFanPowerValue(): DeviceStateValue | undefined {
    // Prefer explicit fan-power instance; fall back to any power value.
    return (
      this.findValue(FC.POWER, 'fan-power') ??
      this.findValue(FC.POWER, 'primary') ??
      this.findValue(FC.POWER)
    );
  }

  private findFanPowerValueIn(values: DeviceStateValue[]): DeviceStateValue | undefined {
    return (
      values.find(v => v.functionClass === FC.POWER && v.functionInstance === 'fan-power') ??
      values.find(v => v.functionClass === FC.POWER && v.functionInstance === 'primary') ??
      values.find(v => v.functionClass === FC.POWER)
    );
  }

  private getFanActive(): CharacteristicValue {
    const v = this.findFanPowerValue();
    const on = v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    return on
      ? this.platform.Characteristic.Active.ACTIVE
      : this.platform.Characteristic.Active.INACTIVE;
  }

  private async setFanActive(
    hkActive: number,
    instance: string | undefined,
  ): Promise<void> {
    const on = hkActive === this.platform.Characteristic.Active.ACTIVE;
    const wasInactive = this.getFanActive() === this.platform.Characteristic.Active.INACTIVE;
    const patches: Partial<DeviceStateValue>[] = [
      this.buildPatch(FC.POWER, on ? 'on' : 'off', instance),
    ];
    if (on && wasInactive) {
      const storedSpeedPatch = this.buildRememberedFanSpeedPatch();
      const storedSpeed = storedSpeedPatch
        ? hubspeedToPercent(String(storedSpeedPatch.value))
        : 0;
      if (storedSpeedPatch) {
        patches.push(storedSpeedPatch);
        this.scheduleFanSpeedRestore(storedSpeedPatch.value as DeviceStateValue['value']);
      }
      if (storedSpeed > 0 && storedSpeed < 100) {
        this.suppressTurnOnSpeedPercent = 100;
        if (this.suppressTurnOnSpeedTimer) clearTimeout(this.suppressTurnOnSpeedTimer);
        this.suppressTurnOnSpeedTimer = setTimeout(() => {
          this.suppressTurnOnSpeedPercent = null;
          this.suppressTurnOnSpeedTimer = null;
        }, 1000);
      }
    } else {
      this.clearSuppressedTurnOnSpeed();
      this.clearFanSpeedRestore();
    }
    this.setDeviceValues(patches);
  }

  private getStoredFanSpeed(): number {
    if (this.restoreFanSpeedValue !== null) {
      return hubspeedToPercent(String(this.restoreFanSpeedValue));
    }
    const v = this.findValue(FC.FAN_SPEED);
    return v ? hubspeedToPercent(String(v.value)) : 50;
  }

  private getFanSpeed(): CharacteristicValue {
    if (this.getFanActive() === this.platform.Characteristic.Active.INACTIVE) {
      // Report stored speed even when off so HomeKit slider stays at the last speed.
      // This prevents the Home app from sending a synthetic RotationSpeed=100 on power-on,
      // which would cause the tile to flash 100% before settling on the correct speed.
      return this.rememberedFanSpeedValue !== null
        ? hubspeedToPercent(String(this.rememberedFanSpeedValue))
        : 0;
    }
    return this.getStoredFanSpeed();
  }

  private async setFanSpeed(percent: number): Promise<void> {
    if (percent === 0) {
      this.clearSuppressedTurnOnSpeed();
      const fanPower = this.findFanPowerValue();
      this.setDeviceValues([this.buildPatch(FC.POWER, 'off', fanPower?.functionInstance)]);
      return;
    }
    const rememberedSpeed = this.rememberedFanSpeedValue === null
      ? 0
      : hubspeedToPercent(String(this.rememberedFanSpeedValue));
    if (
      this.getFanActive() === this.platform.Characteristic.Active.INACTIVE
      && percent === 100
      && rememberedSpeed > 0
      && rememberedSpeed < 100
    ) {
      this.fanSvc.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed,
        rememberedSpeed,
      );
      return;
    }
    if (this.suppressTurnOnSpeedPercent === percent) {
      this.clearSuppressedTurnOnSpeed();
      this.fanSvc.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed,
        this.getStoredFanSpeed(),
      );
      return;
    }
    this.clearSuppressedTurnOnSpeed();
    const current = this.findValue(FC.FAN_SPEED);
    const raw = percentToHubspeed(
      percent,
      String(current?.value ?? 'low'),
      this.getAllowedFanSpeeds(current?.functionInstance),
    );
    if (
      this.restoreFanSpeedValue !== null
      && hubspeedToPercent(String(raw)) === hubspeedToPercent(String(this.restoreFanSpeedValue))
    ) {
      // HomeKit echoing back the speed we're already restoring — don't cancel the restore timer.
      this.rememberFanSpeed(raw);
      return;
    }
    this.clearFanSpeedRestore();
    this.rememberFanSpeed(raw);
    this.setDeviceValues([this.buildPatch(FC.FAN_SPEED, raw)]);
  }

  private getAllowedFanSpeeds(instance: string | undefined): string[] | undefined {
    return this.device.fanSpeedCategories?.[instance ?? 'undefined'];
  }

  private getFanSpeedStep(): number {
    const current = this.findValue(FC.FAN_SPEED);
    const percentages = [...new Set(
      (this.getAllowedFanSpeeds(current?.functionInstance) ?? [])
        .map(hubspeedToPercent)
        .filter(percent => percent > 0 && percent <= 100),
    )].sort((a, b) => a - b);
    if (percentages.length < 2) return 25;

    let smallestStep = 100;
    for (let i = 1; i < percentages.length; i++) {
      smallestStep = Math.min(smallestStep, percentages[i] - percentages[i - 1]);
    }
    return Math.max(1, smallestStep);
  }

  private rememberCurrentFanSpeed(): void {
    const current = this.findValue(FC.FAN_SPEED);
    if (
      current
      && (
        this.getFanActive() === this.platform.Characteristic.Active.ACTIVE
        || this.rememberedFanSpeedValue === null
      )
    ) {
      this.rememberFanSpeed(current.value, false);
    }
  }

  private rememberFanSpeed(value: DeviceStateValue['value'], persist = true): void {
    if (hubspeedToPercent(String(value)) > 0) {
      const changed = String(this.rememberedFanSpeedValue) !== String(value);
      this.rememberedFanSpeedValue = value;
      const context = this.accessory.context as HubspaceAccessoryContext;
      context.rememberedFanSpeed = value as string | number;
      if (persist && changed) {
        this.platform.api.updatePlatformAccessories([this.accessory]);
      }
    }
  }

  private buildRememberedFanSpeedPatch(): Partial<DeviceStateValue> | null {
    const current = this.findValue(FC.FAN_SPEED);
    const value = this.rememberedFanSpeedValue ?? current?.value;
    if (value === undefined || value === null || hubspeedToPercent(String(value)) <= 0) {
      return null;
    }
    return this.buildPatch(FC.FAN_SPEED, value, current?.functionInstance);
  }

  private scheduleFanSpeedRestore(value: DeviceStateValue['value']): void {
    this.restoreFanSpeedValue = value;
    if (this.restoreFanSpeedTimer) clearTimeout(this.restoreFanSpeedTimer);
    this.restoreFanSpeedTimer = setTimeout(() => {
      const patch = this.buildRememberedFanSpeedPatch();
      if (patch) {
        this.setDeviceValues([patch]);
      }
      this.clearFanSpeedRestore();
    }, 1200);
  }

  private clearFanSpeedRestore(): void {
    this.restoreFanSpeedValue = null;
    if (this.restoreFanSpeedTimer) {
      clearTimeout(this.restoreFanSpeedTimer);
      this.restoreFanSpeedTimer = null;
    }
  }

  private isRestoringDifferentFanSpeed(value: DeviceStateValue['value']): boolean {
    return this.restoreFanSpeedValue !== null
      && hubspeedToPercent(String(value)) !== hubspeedToPercent(String(this.restoreFanSpeedValue));
  }

  private clearSuppressedTurnOnSpeed(): void {
    this.suppressTurnOnSpeedPercent = null;
    if (this.suppressTurnOnSpeedTimer) {
      clearTimeout(this.suppressTurnOnSpeedTimer);
      this.suppressTurnOnSpeedTimer = null;
    }
  }

  private getFanDirection(): CharacteristicValue {
    const v = this.findValue(FC.FAN_REVERSE);
    return v?.value === 'reverse'
      ? this.platform.Characteristic.RotationDirection.COUNTER_CLOCKWISE
      : this.platform.Characteristic.RotationDirection.CLOCKWISE;
  }

  private async setFanDirection(hkDirection: number): Promise<void> {
    const reverse = hkDirection === this.platform.Characteristic.RotationDirection.COUNTER_CLOCKWISE;
    this.setDeviceValues([
      this.buildPatch(FC.FAN_REVERSE, reverse ? 'reverse' : 'forward', 'fan-reverse'),
    ]);
  }

  // ── Master power companion accessory ─────────────────────────────────────────

  /** True only when a separate fan-power instance exists, making power[primary] genuinely unused master power. */
  public hasMasterPower(): boolean {
    return (
      this.findValue(FC.POWER, 'primary') !== undefined &&
      this.findValue(FC.POWER, 'fan-power') !== undefined
    );
  }

  public setupMasterPowerCompanion(pAcc: PlatformAccessory): void {
    this.mpAcc = pAcc;
    const svc =
      pAcc.getService(this.platform.Service.Switch) ??
      pAcc.addService(this.platform.Service.Switch, 'Master Power');
    svc.getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.getMasterPower())
      .onSet((v) => { void this.setMasterPower(v as boolean); });
  }

  private getMasterPower(): CharacteristicValue {
    const v = this.findValue(FC.POWER, 'primary');
    return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
  }

  private async setMasterPower(on: boolean): Promise<void> {
    this.setDeviceValues([this.buildPatch(FC.POWER, on ? 'on' : 'off', 'primary')]);
  }

  // ── Comfort Breeze companion accessory ───────────────────────────────────────

  public hasComfortBreeze(): boolean {
    return this.findValue(FC.TOGGLE, 'comfort-breeze') !== undefined;
  }

  public setupComfortBreezeCompanion(pAcc: PlatformAccessory): void {
    this.cbAcc = pAcc;
    const svc =
      pAcc.getService(this.platform.Service.Switch) ??
      pAcc.addService(this.platform.Service.Switch, 'Comfort Breeze');
    svc.getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.getComfortBreeze())
      .onSet((v) => { void this.setComfortBreeze(v as boolean); });
  }

  // ── Comfort Breeze getters / setters ─────────────────────────────────────────

  private getComfortBreeze(): CharacteristicValue {
    const v = this.findValue(FC.TOGGLE, 'comfort-breeze');
    return v?.value === 'enabled' || v?.value === true || v?.value === 1;
  }

  private async setComfortBreeze(on: boolean): Promise<void> {
    this.setDeviceValues([
      this.buildPatch(FC.TOGGLE, on ? 'enabled' : 'disabled', 'comfort-breeze'),
    ]);
  }

  // ── Light-kit getters / setters ───────────────────────────────────────────────

  private getLightPower(): CharacteristicValue {
    const v = this.findValue(FC.POWER, 'light-power');
    return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
  }

  private async setLightPower(on: boolean): Promise<void> {
    this.setDeviceValues([
      this.buildPatch(FC.POWER, on ? 'on' : 'off', 'light-power'),
    ]);
  }

  private getLightBrightness(): CharacteristicValue {
    const v = this.findValue(FC.BRIGHTNESS, 'light-brightness') ?? this.findValue(FC.BRIGHTNESS);
    return v ? Math.round(Number(v.value)) : 100;
  }

  private lightBrightnessTimer: ReturnType<typeof setTimeout> | null = null;

  private async setLightBrightness(value: number): Promise<void> {
    if (this.lightBrightnessTimer) clearTimeout(this.lightBrightnessTimer);
    this.lightBrightnessTimer = setTimeout(async () => {
      const rounded = Math.round(value);
      const current = this.findValue(FC.BRIGHTNESS, 'light-brightness') ?? this.findValue(FC.BRIGHTNESS);
      const patches: Partial<DeviceStateValue>[] = [
        this.buildPatch(FC.BRIGHTNESS, rounded, current?.functionInstance),
      ];
      if (rounded > 0 && !this.getLightPower()) {
        patches.push(this.buildPatch(FC.POWER, 'on', 'light-power'));
      }
      this.setDeviceValues(patches);
    }, 300);
  }

  private getLightColorTemp(): CharacteristicValue {
    const v = this.findValue(FC.COLOR_TEMP);
    if (!v) return 370;
    const kelvin = parseKelvin(v.value);
    if (kelvin === null) return 370;
    const minMired = kelvinToMired(6500);
    const maxMired = kelvinToMired(2700);
    return Math.min(maxMired, Math.max(minMired, kelvinToMired(kelvin)));
  }

  private lightColorTempTimer: ReturnType<typeof setTimeout> | null = null;

  private async setLightColorTemp(mireds: number): Promise<void> {
    if (this.lightColorTempTimer) clearTimeout(this.lightColorTempTimer);
    this.lightColorTempTimer = setTimeout(async () => {
      const k = miredToKelvin(mireds);
      const current = this.findValue(FC.COLOR_TEMP);
      const patches: Partial<DeviceStateValue>[] = [
        this.buildPatch(FC.COLOR_TEMP, this.colorTempPatchValue(k, current), current?.functionInstance),
      ];
      if (!this.getLightPower()) {
        patches.push(this.buildPatch(FC.POWER, 'on', 'light-power'));
      }
      this.setDeviceValues(patches);
    }, 300);
  }

  // ── Push ──────────────────────────────────────────────────────────────────────

  protected pushCharacteristics(): void {
    if (this.platform.exposeStatusFault) {
      this.fanSvc.updateCharacteristic(
        this.platform.Characteristic.StatusFault, this.getStatusFault());
    }
    if (this.offline) {
      this.fanSvc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
      this.lightSvc?.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      return;
    }
    this.fanSvc.updateCharacteristic(
      this.platform.Characteristic.Active, this.getFanActive());

    if (this.findValue(FC.FAN_SPEED)) {
      this.fanSvc.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed, this.getFanSpeed());
    }

    if (this.findValue(FC.FAN_REVERSE)) {
      this.fanSvc.updateCharacteristic(
        this.platform.Characteristic.RotationDirection, this.getFanDirection());
    }

    if (this.lightSvc) {
      this.lightSvc.updateCharacteristic(
        this.platform.Characteristic.On, this.getLightPower());
      if (this.findValue(FC.BRIGHTNESS)) {
        this.lightSvc.updateCharacteristic(
          this.platform.Characteristic.Brightness, this.getLightBrightness());
      }
      if (this.findValue(FC.COLOR_TEMP)) {
        this.lightSvc.updateCharacteristic(
          this.platform.Characteristic.ColorTemperature, this.getLightColorTemp());
      }
    }

    if (this.cbAcc) {
      this.cbAcc.getService(this.platform.Service.Switch)
        ?.updateCharacteristic(this.platform.Characteristic.On, this.getComfortBreeze());
    }

    if (this.mpAcc) {
      this.mpAcc.getService(this.platform.Service.Switch)
        ?.updateCharacteristic(this.platform.Characteristic.On, this.getMasterPower());
    }

  }
}

// ─── Outlet / switch / plug accessory ────────────────────────────────────────

export class OutletAccessory extends BaseHubspaceAccessory {
  declare private svc: Service;

  protected setupServices(): void {
    const useOutletService = ['outlet', 'plug', 'power-outlet'].includes(
      this.device.deviceClass.toLowerCase(),
    );

    const ServiceType = useOutletService
      ? this.platform.Service.Outlet
      : this.platform.Service.Switch;

    this.svc =
      this.accessory.getService(ServiceType) ??
      this.accessory.addService(ServiceType, this.device.friendlyName);

    this.svc.getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getPower();
      })
      .onSet((v) => { void this.setPower(v as boolean); });

    // OutletInUse is optional on the Outlet service (not Switch).
    if (useOutletService) {
      this.svc.getCharacteristic(this.platform.Characteristic.OutletInUse)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getPower();
        });
    }

    // StatusFault for offline detection (always present on outlets).
    this.svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
    this.svc.getCharacteristic(this.platform.Characteristic.StatusFault)
      .onGet(() => this.getStatusFault());
  }

  private getPower(): CharacteristicValue {
    const v = this.findValue(FC.POWER) ?? this.findValue(FC.TOGGLE);
    const raw = v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    return this.platform.invertOutletStatus ? !raw : raw;
  }

  private async setPower(on: boolean): Promise<void> {
    const fc = this.findValue(FC.POWER) ? FC.POWER : FC.TOGGLE;
    const send = this.platform.invertOutletStatus ? !on : on;
    this.setDeviceValues([this.buildPatch(fc, send ? 'on' : 'off')]);
  }

  protected pushCharacteristics(): void {
    this.svc.updateCharacteristic(
      this.platform.Characteristic.StatusFault, this.getStatusFault());
    if (this.offline) {
      this.svc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      return;
    }
    this.svc.updateCharacteristic(this.platform.Characteristic.On, this.getPower());
    if (this.svc.getCharacteristic(this.platform.Characteristic.OutletInUse)) {
      this.svc.updateCharacteristic(this.platform.Characteristic.OutletInUse, this.getPower());
    }
  }
}

// ─── Multi-outlet accessory (e.g. surge wall tap, power strip) ────────────────

export class MultiOutletAccessory extends BaseHubspaceAccessory {
  declare private outletServices: Map<string, Service>;

  private get outletInstances(): string[] {
    const instances: string[] = [];
    for (const [, v] of this.stateMap) {
      if (v.functionClass === FC.TOGGLE && /^outlet-\d+$/.test(v.functionInstance ?? '')) {
        instances.push(v.functionInstance!);
      }
    }
    return instances.sort();
  }

  protected setupServices(): void {
    this.outletServices = new Map();
    this.removeStaleDefaultServices();

    for (const instance of this.outletInstances) {
      const label = instance.replace(/^outlet-(\d+)$/, 'Outlet $1');
      const svc =
        this.accessory.services.find(s => s.subtype === instance) ??
        this.accessory.addService(this.platform.Service.Outlet, label, instance);

      svc.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getPowerForOutlet(instance);
        })
        .onSet((v) => { void this.setPowerForOutlet(instance, v as boolean); });

      svc.getCharacteristic(this.platform.Characteristic.OutletInUse)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getPowerForOutlet(instance);
        });

      svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
      svc.getCharacteristic(this.platform.Characteristic.StatusFault)
        .onGet(() => this.getStatusFault());

      this.outletServices.set(instance, svc);
    }
  }

  private removeStaleDefaultServices(): void {
    const staleServices = this.accessory.services.filter(service =>
      service.subtype === undefined &&
      (service.UUID === this.platform.Service.Outlet.UUID ||
        service.UUID === this.platform.Service.Switch.UUID),
    );

    for (const service of staleServices) {
      this.accessory.removeService(service);
    }
  }

  private getPowerForOutlet(instance: string): CharacteristicValue {
    const v = this.findValue(FC.TOGGLE, instance);
    return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
  }

  private async setPowerForOutlet(instance: string, on: boolean): Promise<void> {
    this.setDeviceValues([this.buildPatch(FC.TOGGLE, on ? 'on' : 'off', instance)]);
  }

  protected pushCharacteristics(): void {
    for (const [, svc] of this.outletServices) {
      svc.updateCharacteristic(
        this.platform.Characteristic.StatusFault, this.getStatusFault());
    }
    if (this.offline) {
      for (const [, svc] of this.outletServices) {
        svc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      }
      return;
    }
    for (const [instance, svc] of this.outletServices) {
      svc.updateCharacteristic(this.platform.Characteristic.On, this.getPowerForOutlet(instance));
      svc.updateCharacteristic(this.platform.Characteristic.OutletInUse, this.getPowerForOutlet(instance));
    }
  }
}

// ─── Portable AC accessory ────────────────────────────────────────────────────

export class PortableAcAccessory extends BaseHubspaceAccessory {
  declare private svc: Service;
  private suppressTurnOnSpeedPercent: number | null = null;
  private suppressTurnOnSpeedTimer: ReturnType<typeof setTimeout> | null = null;

  protected setupServices(): void {
    this.svc =
      this.accessory.getService(this.platform.Service.HeaterCooler) ??
      this.accessory.addService(this.platform.Service.HeaterCooler, this.device.friendlyName);

    this.svc.getCharacteristic(this.platform.Characteristic.Active)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getActive();
      })
      .onSet((v) => { void this.setActive(v as number); });

    this.svc.getCharacteristic(this.platform.Characteristic.CurrentHeaterCoolerState)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getCurrentHeaterCoolerState();
      });

    this.svc.getCharacteristic(this.platform.Characteristic.TargetHeaterCoolerState)
      .setProps({ validValues: [
        this.platform.Characteristic.TargetHeaterCoolerState.COOL,
      ] })
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getTargetHeaterCoolerState();
      })
      .onSet((v) => { void this.setTargetHeaterCoolerState(v as number); });

    this.svc.getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getCurrentTemperature();
      });

    if (this.findValue(FC.TEMPERATURE, 'cooling-target')) {
      this.svc.getCharacteristic(this.platform.Characteristic.CoolingThresholdTemperature)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getCoolingTarget();
        })
        .onSet((v) => { void this.setCoolingTarget(v as number); });
    }

    if (this.findValue(FC.FAN_SPEED)) {
      this.svc.getCharacteristic(this.platform.Characteristic.RotationSpeed)
        .setProps({ minValue: 33, maxValue: 100, minStep: 33 })
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getAcFanSpeed();
        })
        .onSet((v) => { void this.setAcFanSpeed(v as number); });
    }

    this.svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
    this.svc.getCharacteristic(this.platform.Characteristic.StatusFault)
      .onGet(() => this.getStatusFault());
  }

  // ── Getters ───────────────────────────────────────────────────────────────────

  private getActive(): CharacteristicValue {
    const v = this.findValue(FC.POWER);
    const on = v?.value === 'on' || v?.value === true || v?.value === 1;
    return on
      ? this.platform.Characteristic.Active.ACTIVE
      : this.platform.Characteristic.Active.INACTIVE;
  }

  private getCurrentHeaterCoolerState(): CharacteristicValue {
    const { CurrentHeaterCoolerState } = this.platform.Characteristic;
    if (this.getActive() === this.platform.Characteristic.Active.INACTIVE) {
      return CurrentHeaterCoolerState.INACTIVE;
    }
    return CurrentHeaterCoolerState.COOLING;
  }

  private getTargetHeaterCoolerState(): CharacteristicValue {
    return this.platform.Characteristic.TargetHeaterCoolerState.COOL;
  }

  private getCurrentTemperature(): CharacteristicValue {
    const v = this.findValue(FC.TEMPERATURE, 'current-temp');
    return v !== undefined ? Number(v.value) : 20;
  }

  private getCoolingTarget(): CharacteristicValue {
    const v = this.findValue(FC.TEMPERATURE, 'cooling-target');
    return v !== undefined ? Number(v.value) : 24;
  }

  private getAcFanSpeed(): CharacteristicValue {
    // Report stored speed even when off so HomeKit slider stays at last-used speed.
    // Prevents the Home app from sending a synthetic high-speed on power-on.
    return this.getStoredAcFanSpeed();
  }

  private getStoredAcFanSpeed(): number {
    const v = this.findValue(FC.FAN_SPEED);
    return v ? hubspeedToPercent(String(v.value)) : 33;
  }

  // ── Setters ───────────────────────────────────────────────────────────────────

  private async setActive(hkActive: number): Promise<void> {
    const on = hkActive === this.platform.Characteristic.Active.ACTIVE;
    const currentlyActive = this.getActive() === this.platform.Characteristic.Active.ACTIVE;
    const wasInactive = !currentlyActive;
    if (on === currentlyActive) {
      this.clearSuppressedTurnOnSpeed();
      return;
    }
    if (on && wasInactive) {
      const storedSpeed = this.getStoredAcFanSpeed();
      if (storedSpeed > 0 && storedSpeed < 99) {
        this.suppressTurnOnSpeedPercent = 99;
        if (this.suppressTurnOnSpeedTimer) clearTimeout(this.suppressTurnOnSpeedTimer);
        this.suppressTurnOnSpeedTimer = setTimeout(() => {
          this.suppressTurnOnSpeedPercent = null;
          this.suppressTurnOnSpeedTimer = null;
        }, 1000);
      }
    } else {
      this.clearSuppressedTurnOnSpeed();
    }
    this.setDeviceValues([this.buildPatch(FC.POWER, on ? 'on' : 'off')]);
  }

  private async setTargetHeaterCoolerState(_hkState: number): Promise<void> {
    this.setDeviceValues([this.buildPatch(FC.MODE, 'cool')]);
  }

  private coolingTargetTimer: ReturnType<typeof setTimeout> | null = null;

  private async setCoolingTarget(celsius: number): Promise<void> {
    if (this.coolingTargetTimer) clearTimeout(this.coolingTargetTimer);
    this.coolingTargetTimer = setTimeout(() => {
      this.setDeviceValues([
        this.buildPatch(FC.TEMPERATURE, Math.round(celsius), 'cooling-target'),
      ]);
    }, 300);
  }

  private async setAcFanSpeed(percent: number): Promise<void> {
    const requestedPercent = percent <= 0 ? 33 : percent;
    if (this.suppressTurnOnSpeedPercent === percent) {
      this.clearSuppressedTurnOnSpeed();
      this.svc.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed,
        this.getAcFanSpeed(),
      );
      return;
    }
    this.clearSuppressedTurnOnSpeed();
    const current = this.findValue(FC.FAN_SPEED);
    const speed = percentToHubspeed(requestedPercent, String(current?.value ?? 'fan-speed-auto'));
    if (current?.value === speed) {
      this.svc.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed,
        this.getAcFanSpeed(),
      );
      return;
    }
    this.setDeviceValues([this.buildPatch(FC.FAN_SPEED, speed)]);
  }

  private clearSuppressedTurnOnSpeed(): void {
    this.suppressTurnOnSpeedPercent = null;
    if (this.suppressTurnOnSpeedTimer) {
      clearTimeout(this.suppressTurnOnSpeedTimer);
      this.suppressTurnOnSpeedTimer = null;
    }
  }

  // ── Push ──────────────────────────────────────────────────────────────────────

  protected pushCharacteristics(): void {
    this.svc.updateCharacteristic(
      this.platform.Characteristic.StatusFault, this.getStatusFault());
    if (this.offline) {
      this.svc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
      return;
    }
    this.svc.updateCharacteristic(this.platform.Characteristic.Active, this.getActive());
    this.svc.updateCharacteristic(
      this.platform.Characteristic.CurrentHeaterCoolerState, this.getCurrentHeaterCoolerState());
    this.svc.updateCharacteristic(
      this.platform.Characteristic.TargetHeaterCoolerState, this.getTargetHeaterCoolerState());
    this.svc.updateCharacteristic(
      this.platform.Characteristic.CurrentTemperature, this.getCurrentTemperature());
    if (this.findValue(FC.TEMPERATURE, 'cooling-target')) {
      this.svc.updateCharacteristic(
        this.platform.Characteristic.CoolingThresholdTemperature, this.getCoolingTarget());
    }
    if (this.findValue(FC.FAN_SPEED)) {
      this.svc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getAcFanSpeed());
    }
  }
}

// ─── Landscape transformer accessory ─────────────────────────────────────────

export class LandscapeTransformerAccessory extends BaseHubspaceAccessory {
  declare private masterSvc: Service;
  declare private zoneSvcs: Map<string, Service>;

  private get zoneInstances(): string[] {
    const instances: string[] = [];
    for (const [, v] of this.stateMap) {
      if (v.functionClass === FC.TOGGLE && /^zone-\d+$/.test(v.functionInstance ?? '')) {
        instances.push(v.functionInstance!);
      }
    }
    return instances.sort();
  }

  protected setupServices(): void {
    this.masterSvc =
      this.accessory.getService(this.platform.Service.Switch) ??
      this.accessory.addService(this.platform.Service.Switch, this.device.friendlyName);

    this.masterSvc.getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getMasterPower();
      })
      .onSet((v) => { void this.setMasterPower(v as boolean); });

    this.masterSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
    this.masterSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
      .onGet(() => this.getStatusFault());

    this.zoneSvcs = new Map();
    for (const instance of this.zoneInstances) {
      const label = instance.replace(/^zone-(\d+)$/, 'Zone $1');
      const svc =
        this.accessory.services.find((s: { subtype?: string }) => s.subtype === instance) ??
        this.accessory.addService(this.platform.Service.Switch, label, instance);

      svc.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getZonePower(instance);
        })
        .onSet((v) => { void this.setZonePower(instance, v as boolean); });

      this.zoneSvcs.set(instance, svc);
    }
  }

  protected override getStatusFault(): CharacteristicValue {
    const base = super.getStatusFault();
    if (base !== this.platform.Characteristic.StatusFault.NO_FAULT) return base;
    const overload = this.findValue(FC.OVERLOAD_STATE);
    if (overload !== undefined && overload.value !== 'normal') {
      return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
    }
    return this.platform.Characteristic.StatusFault.NO_FAULT;
  }

  private getMasterPower(): CharacteristicValue {
    const v = this.findValue(FC.POWER);
    return v?.value === 'on' || v?.value === true || v?.value === 1;
  }

  private async setMasterPower(on: boolean): Promise<void> {
    this.setDeviceValues([this.buildPatch(FC.POWER, on ? 'on' : 'off')]);
  }

  private getZonePower(instance: string): CharacteristicValue {
    const v = this.findValue(FC.TOGGLE, instance);
    return v?.value === 'on' || v?.value === true || v?.value === 1;
  }

  private async setZonePower(instance: string, on: boolean): Promise<void> {
    this.setDeviceValues([this.buildPatch(FC.TOGGLE, on ? 'on' : 'off', instance)]);
  }

  protected pushCharacteristics(): void {
    this.masterSvc.updateCharacteristic(
      this.platform.Characteristic.StatusFault, this.getStatusFault());
    if (this.offline) {
      this.masterSvc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      for (const [, svc] of this.zoneSvcs) {
        svc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      }
      return;
    }
    this.masterSvc.updateCharacteristic(this.platform.Characteristic.On, this.getMasterPower());
    for (const [instance, svc] of this.zoneSvcs) {
      svc.updateCharacteristic(this.platform.Characteristic.On, this.getZonePower(instance));
    }
  }
}

// ─── Door lock accessory ─────────────────────────────────────────────────────

// Water timer accessory.
export class WaterTimerAccessory extends BaseHubspaceAccessory {
  declare private valveSvcs: Map<string, Service>;
  declare private batterySvc: Service | null;
  declare private rainDelaySvc: Service | null;
  declare private selectedDurations: Map<string, number>;
  declare private activeStartedAt: Map<string, number>;
  declare private activeDurations: Map<string, number>;
  declare private rainDelayTarget: boolean | null;
  declare private rainDelayConfirmAfter: number;
  declare private rainDelayTargetExpires: number;
  declare private rainDelayDurationSeconds: number;

  private get spigotInstances(): string[] {
    const instances: string[] = [];
    for (const [, v] of this.stateMap) {
      if (v.functionClass === FC.TOGGLE && /^spigot-\d+$/.test(v.functionInstance ?? '')) {
        instances.push(v.functionInstance!);
      }
    }
    return instances.sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]));
  }

  protected setupServices(): void {
    this.valveSvcs = new Map();
    this.selectedDurations = new Map();
    this.activeStartedAt = new Map();
    this.activeDurations = new Map();
    this.rainDelayTarget = null;
    this.rainDelayConfirmAfter = 0;
    this.rainDelayTargetExpires = 0;
    this.rainDelayDurationSeconds = this.platform.rainDelayDays !== undefined
      ? this.platform.rainDelayDays * 24 * 60 * 60
      : this.getReportedRainDelayDurationSeconds() ?? (48 * 60 * 60);
    for (const instance of this.spigotInstances) {
      const label = instance.replace(/^spigot-(\d+)$/, `${this.device.friendlyName} Spigot $1`);
      const existingSvc = this.accessory.services.find(
        (s: { subtype?: string }) => s.subtype === instance,
      );
      const svc = existingSvc ?? this.accessory.addService(this.platform.Service.Valve, label, instance);

      if (!existingSvc) {
        svc.setCharacteristic(this.platform.Characteristic.Name, label);
        svc.setCharacteristic(this.platform.Characteristic.ConfiguredName, label);
      }

      svc.getCharacteristic(this.platform.Characteristic.Active)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getSpigotActive(instance);
        })
        .onSet((v) => { void this.setSpigotActive(instance, v as number); });

      svc.getCharacteristic(this.platform.Characteristic.InUse)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getSpigotInUse(instance);
        });

      const maxDuration = this.getMaxDurationSeconds(instance);
      this.selectedDurations.set(instance, this.getInitialDurationSeconds(instance));
      svc.addOptionalCharacteristic(this.platform.Characteristic.SetDuration);
      svc.getCharacteristic(this.platform.Characteristic.SetDuration)
        .setProps({ minValue: 60, maxValue: maxDuration, minStep: 60 })
        .onGet(() => this.getSelectedDuration(instance))
        .onSet((v) => this.setSelectedDuration(instance, Number(v)));

      svc.addOptionalCharacteristic(this.platform.Characteristic.RemainingDuration);
      svc.getCharacteristic(this.platform.Characteristic.RemainingDuration)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getRemainingDuration(instance);
        });

      svc.setCharacteristic(
        this.platform.Characteristic.ValveType,
        this.platform.Characteristic.ValveType.IRRIGATION,
      );

      svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
      svc.getCharacteristic(this.platform.Characteristic.StatusFault)
        .onGet(() => this.getStatusFault());

      this.valveSvcs.set(instance, svc);
    }

    this.rainDelaySvc = null;
    if (this.findValue(FC.SCHEDULE_PAUSE, 'active')) {
      const subtype = 'rain-delay';
      const label = `${this.device.friendlyName} Rain Delay`;
      const existingSvc = this.accessory.services.find(
        (s: { subtype?: string }) => s.subtype === subtype,
      );
      this.rainDelaySvc = existingSvc ??
        this.accessory.addService(this.platform.Service.Switch, label, subtype);

      if (!existingSvc) {
        this.rainDelaySvc.setCharacteristic(this.platform.Characteristic.Name, label);
        this.rainDelaySvc.setCharacteristic(this.platform.Characteristic.ConfiguredName, label);
      }

      this.rainDelaySvc.getCharacteristic(this.platform.Characteristic.On)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getRainDelayActive();
        })
        .onSet((v) => { void this.setRainDelayActive(v as boolean); });
    }

    this.batterySvc = null;
    if (this.findValue(FC.BATTERY_LEVEL)) {
      this.batterySvc =
        this.accessory.getService(this.platform.Service.Battery) ??
        this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);

      this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getBatteryLevel();
        });

      this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getStatusLowBattery();
        });
    }
  }

  private isSpigotOn(instance: string): boolean {
    const value = this.findValue(FC.TOGGLE, instance)?.value;
    return value === 'on' || value === true || value === 1;
  }

  private getSpigotActive(instance: string): CharacteristicValue {
    return this.isSpigotOn(instance)
      ? this.platform.Characteristic.Active.ACTIVE
      : this.platform.Characteristic.Active.INACTIVE;
  }

  private getSpigotInUse(instance: string): CharacteristicValue {
    return this.isSpigotOn(instance)
      ? this.platform.Characteristic.InUse.IN_USE
      : this.platform.Characteristic.InUse.NOT_IN_USE;
  }

  private async setSpigotActive(instance: string, hkActive: number): Promise<void> {
    const on = hkActive === this.platform.Characteristic.Active.ACTIVE;
    const patches: Partial<DeviceStateValue>[] = [];
    if (on) {
      patches.push(this.buildPatch(FC.TIMER, this.getSelectedDuration(instance) / 60, instance));
    }
    patches.push(this.buildPatch(FC.TOGGLE, on ? 'on' : 'off', instance));
    this.setDeviceValues(patches);
  }

  private getMaxDurationSeconds(instance: string): number {
    const minutes = Number(this.findValue(FC.MAX_ON_TIME, instance)?.value);
    return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : 7200;
  }

  private getInitialDurationSeconds(instance: string): number {
    const context = this.accessory.context as HubspaceAccessoryContext;
    const persisted = Number(context.waterTimerDurations?.[instance]);
    const minutes = Number(this.findValue(FC.TIMER, instance)?.value);
    const reported = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : null;
    const seconds = Number.isFinite(persisted) && persisted > 0 ? persisted : reported ?? 60;
    return Math.min(this.getMaxDurationSeconds(instance), Math.max(60, seconds));
  }

  private getSelectedDuration(instance: string): number {
    return this.selectedDurations.get(instance) ?? this.getInitialDurationSeconds(instance);
  }

  private setSelectedDuration(instance: string, seconds: number): void {
    const rounded = Math.round(seconds / 60) * 60;
    const selected = Math.min(this.getMaxDurationSeconds(instance), Math.max(60, rounded));
    this.selectedDurations.set(instance, selected);
    const context = this.accessory.context as HubspaceAccessoryContext;
    context.waterTimerDurations = { ...context.waterTimerDurations, [instance]: selected };
    this.platform.api.updatePlatformAccessories([this.accessory]);
  }

  private syncActiveTiming(instance: string): void {
    if (!this.isSpigotOn(instance)) {
      this.activeStartedAt.delete(instance);
      this.activeDurations.delete(instance);
      return;
    }

    const timerMinutes = Number(this.findValue(FC.TIMER, instance)?.value);
    const reportedSeconds = Number.isFinite(timerMinutes) && timerMinutes > 0
      ? Math.round(timerMinutes * 60)
      : 0;
    const currentDuration = this.activeDurations.get(instance) ?? 0;

    if (!this.activeStartedAt.has(instance) || reportedSeconds > currentDuration) {
      const duration = reportedSeconds || this.getSelectedDuration(instance);
      this.activeStartedAt.set(instance, Date.now());
      this.activeDurations.set(instance, duration);
      if (reportedSeconds > 0) {
        this.setSelectedDuration(instance, reportedSeconds);
      }
    }
  }

  private getRemainingDuration(instance: string): number {
    this.syncActiveTiming(instance);
    if (!this.isSpigotOn(instance)) return 0;
    const startedAt = this.activeStartedAt.get(instance) ?? Date.now();
    const duration = this.activeDurations.get(instance) ?? this.getSelectedDuration(instance);
    return Math.max(0, duration - Math.floor((Date.now() - startedAt) / 1000));
  }

  private getRainDelayActive(): boolean {
    const reportedDuration = this.getReportedRainDelayDurationSeconds();
    if (this.platform.rainDelayDays === undefined && reportedDuration !== null) {
      this.rainDelayDurationSeconds = reportedDuration;
    }
    const value = this.findValue(FC.SCHEDULE_PAUSE, 'active')?.value;
    const reported = value === 'on' || value === true || value === 1;
    if (this.rainDelayTarget === null) return reported;

    const now = Date.now();
    if (now >= this.rainDelayConfirmAfter && reported === this.rainDelayTarget) {
      this.rainDelayTarget = null;
      return reported;
    }
    if (now < this.rainDelayTargetExpires) return this.rainDelayTarget;

    this.rainDelayTarget = null;
    return reported;
  }

  private getReportedRainDelayDurationSeconds(): number | null {
    const value = this.findValue(FC.SCHEDULE_PAUSE, 'rain-delay')?.value;
    if (typeof value !== 'object' || value === null) return null;
    const wrapper = value['schedule-pause-time-array'];
    if (typeof wrapper !== 'object' || wrapper === null) return null;
    const entries = (wrapper as Record<string, unknown>)['schedulePauseTimeArray'];
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const entry = entries[0];
    if (typeof entry !== 'object' || entry === null) return null;
    const rainDelay = entry as Record<string, unknown>;
    const startTime = Number(rainDelay['startTime']);
    const endTime = Number(rainDelay['endTime']);
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) return null;
    return endTime - startTime;
  }

  private async setRainDelayActive(on: boolean): Promise<void> {
    const nowMs = Date.now();
    this.rainDelayTarget = on;
    this.rainDelayConfirmAfter = nowMs + 2000;
    this.rainDelayTargetExpires = nowMs + 90000;
    const nowSeconds = Math.floor(nowMs / 1000);
    const schedulePauseTimeArray = on
      ? [{
        flags: 0,
        startTime: nowSeconds,
        endTime: nowSeconds + this.rainDelayDurationSeconds,
        version: 0,
      }]
      : [];
    this.setDeviceValues([
      this.buildPatch(FC.SCHEDULE_PAUSE, {
        'schedule-pause-time-array': { schedulePauseTimeArray },
      }, 'rain-delay'),
      this.buildPatch(FC.SCHEDULE_PAUSE, on ? 'on' : 'off', 'active'),
    ]);
  }

  private getBatteryLevel(): CharacteristicValue {
    const level = Math.round(Number(this.findValue(FC.BATTERY_LEVEL)?.value));
    return Number.isFinite(level) ? Math.min(100, Math.max(0, level)) : 100;
  }

  private getStatusLowBattery(): CharacteristicValue {
    return (this.getBatteryLevel() as number) <= 20
      ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
      : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }

  protected pushCharacteristics(): void {
    for (const [instance, svc] of this.valveSvcs) {
      this.syncActiveTiming(instance);
      svc.updateCharacteristic(
        this.platform.Characteristic.StatusFault, this.getStatusFault());
      if (this.offline) {
        svc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
        svc.updateCharacteristic(this.platform.Characteristic.InUse, this.noResponse);
        svc.updateCharacteristic(this.platform.Characteristic.RemainingDuration, this.noResponse);
        continue;
      }
      svc.updateCharacteristic(
        this.platform.Characteristic.Active, this.getSpigotActive(instance));
      svc.updateCharacteristic(
        this.platform.Characteristic.InUse, this.getSpigotInUse(instance));
      svc.updateCharacteristic(
        this.platform.Characteristic.SetDuration, this.getSelectedDuration(instance));
      svc.updateCharacteristic(
        this.platform.Characteristic.RemainingDuration, this.getRemainingDuration(instance));
    }

    if (this.rainDelaySvc) {
      if (this.offline) {
        this.rainDelaySvc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
      } else {
        this.rainDelaySvc.updateCharacteristic(
          this.platform.Characteristic.On, this.getRainDelayActive());
      }
    }

    if (this.batterySvc) {
      if (this.offline) {
        this.batterySvc.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
        return;
      }
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
    }
  }
}

// Door lock accessory.
export class DoorLockAccessory extends BaseHubspaceAccessory {
  declare private lockSvc: Service;
  declare private batterySvc: Service | null;

  protected setupServices(): void {
    this.lockSvc =
      this.accessory.getService(this.platform.Service.LockMechanism) ??
      this.accessory.addService(this.platform.Service.LockMechanism, this.device.friendlyName);

    this.lockSvc.getCharacteristic(this.platform.Characteristic.LockCurrentState)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getLockCurrentState();
      });

    this.lockSvc.getCharacteristic(this.platform.Characteristic.LockTargetState)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getLockTargetState();
      })
      .onSet((v) => { void this.setLockTargetState(v as number); });

    this.lockSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
    this.lockSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
      .onGet(() => this.getStatusFault());

    this.batterySvc = null;
    if (this.findValue(FC.BATTERY_LEVEL)) {
      this.batterySvc =
        this.accessory.getService(this.platform.Service.Battery) ??
        this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);

      this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getBatteryLevel();
        });

      this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getStatusLowBattery();
        });
    }
  }

  private getLockCurrentState(): CharacteristicValue {
    const { LockCurrentState } = this.platform.Characteristic;
    const v = this.findValue(FC.LOCK_CONTROL);
    if (this.isLockedValue(v?.value)) return LockCurrentState.SECURED;
    if (this.isUnlockedValue(v?.value)) return LockCurrentState.UNSECURED;
    return LockCurrentState.UNKNOWN;
  }

  private getLockTargetState(): CharacteristicValue {
    return this.getLockCurrentState() === this.platform.Characteristic.LockCurrentState.SECURED
      ? this.platform.Characteristic.LockTargetState.SECURED
      : this.platform.Characteristic.LockTargetState.UNSECURED;
  }

  private async setLockTargetState(hkState: number): Promise<void> {
    const locked = hkState === this.platform.Characteristic.LockTargetState.SECURED;
    const command = locked ? 'locking' : 'unlocking';
    if (this.platform.debug) {
      this.log.info(`Lock target for "${this.device.friendlyName}": lock-control=${command}`);
    }
    this.setDeviceValues([this.buildPatch(FC.LOCK_CONTROL, command)]);
  }

  private isLockedValue(value: DeviceStateValue['value'] | undefined): boolean {
    return value === 'locked' || value === 'lock' || value === 'secured' || value === true || value === 1;
  }

  private isUnlockedValue(value: DeviceStateValue['value'] | undefined): boolean {
    return value === 'unlocked' || value === 'unlock' || value === 'unsecured' || value === false || value === 0;
  }

  private getBatteryLevel(): CharacteristicValue {
    const v = this.findValue(FC.BATTERY_LEVEL);
    if (v === undefined) return 100;
    const level = Math.round(Number(v.value));
    if (!Number.isFinite(level)) return 100;
    return Math.min(100, Math.max(0, level));
  }

  private getStatusLowBattery(): CharacteristicValue {
    return (this.getBatteryLevel() as number) <= 20
      ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
      : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }

  protected pushCharacteristics(): void {
    this.lockSvc.updateCharacteristic(
      this.platform.Characteristic.StatusFault, this.getStatusFault());
    if (this.offline) {
      this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockCurrentState, this.noResponse);
      this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockTargetState, this.noResponse);
      this.batterySvc?.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
      return;
    }

    this.lockSvc.updateCharacteristic(
      this.platform.Characteristic.LockCurrentState, this.getLockCurrentState());
    this.lockSvc.updateCharacteristic(
      this.platform.Characteristic.LockTargetState, this.getLockTargetState());

    if (this.batterySvc) {
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
    }
  }
}

// ─── Water leak sensor accessory ─────────────────────────────────────────────

export class WaterLeakSensorAccessory extends BaseHubspaceAccessory {
  declare private leakSvc: Service;
  declare private batterySvc: Service | null;

  // Battery sensors sleep between reports and normally advertise available=false.
  protected override readonly availableOffline = false;

  protected setupServices(): void {
    this.leakSvc =
      this.accessory.getService(this.platform.Service.LeakSensor) ??
      this.accessory.addService(this.platform.Service.LeakSensor, this.device.friendlyName);

    this.leakSvc.getCharacteristic(this.platform.Characteristic.LeakDetected)
      .onGet(() => {
        if (this.offline) throw this.noResponse;
        return this.getLeakDetected();
      });

    this.leakSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
    this.leakSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
      .onGet(() => this.getStatusFault());

    this.batterySvc = null;
    if (this.findValue(FC.BATTERY_LEVEL)) {
      this.batterySvc =
        this.accessory.getService(this.platform.Service.Battery) ??
        this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);

      this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getBatteryLevel();
        });

      this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
        .onGet(() => {
          if (this.offline) throw this.noResponse;
          return this.getStatusLowBattery();
        });
    }
  }

  private getLeakDetected(): CharacteristicValue {
    const value = this.findValue(FC.WATER_DETECTED)?.value;
    const detected = value === true
      || value === 1
      || ['water-detected', 'detected', 'wet', 'leak', 'alarm', 'active', 'on']
        .includes(String(value ?? '').toLowerCase());
    return detected
      ? this.platform.Characteristic.LeakDetected.LEAK_DETECTED
      : this.platform.Characteristic.LeakDetected.LEAK_NOT_DETECTED;
  }

  private getBatteryLevel(): CharacteristicValue {
    const value = this.findValue(FC.BATTERY_LEVEL)?.value;
    const level = Math.round(Number(value));
    if (!Number.isFinite(level)) return 100;
    return Math.min(100, Math.max(0, level));
  }

  private getStatusLowBattery(): CharacteristicValue {
    return (this.getBatteryLevel() as number) <= 20
      ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
      : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }

  protected pushCharacteristics(): void {
    this.leakSvc.updateCharacteristic(
      this.platform.Characteristic.StatusFault, this.getStatusFault());
    if (this.offline) {
      this.leakSvc.updateCharacteristic(this.platform.Characteristic.LeakDetected, this.noResponse);
      this.batterySvc?.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
      return;
    }

    this.leakSvc.updateCharacteristic(
      this.platform.Characteristic.LeakDetected, this.getLeakDetected());
    if (this.batterySvc) {
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
      this.batterySvc.updateCharacteristic(
        this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
    }
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * Returns the correct accessory class for a given Hubspace device, or null if
 * the device is not yet supported.
 */
export function createAccessory(
  platform: HubspacePlatform,
  pAccessory: PlatformAccessory,
  device: HubspaceDevice,
): BaseHubspaceAccessory | null {
  const cls = device.deviceClass.toLowerCase();

  if (cls === 'light') {
    return new LightAccessory(platform, pAccessory, device);
  }

  if (cls === 'fan' || cls === 'ceiling-fan') {
    return new FanAccessory(platform, pAccessory, device);
  }

  if (cls === 'outlet' || cls === 'switch' || cls === 'plug' || cls === 'power-outlet') {
    const multiOutlets = device.values.filter(
      v => v.functionClass === FC.TOGGLE && /^outlet-\d+$/.test(v.functionInstance ?? ''),
    );
    if (multiOutlets.length > 1) {
      return new MultiOutletAccessory(platform, pAccessory, device);
    }
    return new OutletAccessory(platform, pAccessory, device);
  }

  if (cls === 'portable-air-conditioner') {
    return new PortableAcAccessory(platform, pAccessory, device);
  }

  if (cls === 'landscape-transformer') {
    return new LandscapeTransformerAccessory(platform, pAccessory, device);
  }

  if (cls === 'door-lock') {
    return new DoorLockAccessory(platform, pAccessory, device);
  }

  if (cls === 'water-leak-sensor') {
    return new WaterLeakSensorAccessory(platform, pAccessory, device);
  }

  if (cls === 'water-timer') {
    return new WaterTimerAccessory(platform, pAccessory, device);
  }

  platform.log.warn(
    `Unsupported deviceClass "${device.deviceClass}" for "${device.friendlyName}" — skipping.`,
  );
  return null;
}

// Re-export context type for platform use.
export type { HubspaceAccessoryContext };
