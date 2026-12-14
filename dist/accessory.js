"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WaterLeakSensorAccessory = exports.DoorLockAccessory = exports.WaterTimerAccessory = exports.LandscapeTransformerAccessory = exports.PortableAcAccessory = exports.MultiOutletAccessory = exports.OutletAccessory = exports.FanAccessory = exports.LightAccessory = exports.BaseHubspaceAccessory = void 0;
exports.createAccessory = createAccessory;
const axios_1 = require("axios");
const types_1 = require("./types");
const utils_1 = require("./utils");
const BRIGHTNESS_PRESET_LEVELS = {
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
const KNOWN_EFFECTS = [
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
function effectLabel(value) {
    const known = KNOWN_EFFECTS.find(effect => effect.value === value);
    if (known)
        return known.label;
    return value
        .replace(/-mcu$/, '')
        .split(/[-_ ]+/)
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}
class BaseHubspaceAccessory {
    platform;
    accessory;
    device;
    log;
    stateMap = new Map();
    colorTempCategories = new Map();
    offline = false;
    pollFails = 0;
    static OFFLINE_THRESHOLD = 3;
    availableOffline = true;
    constructor(platform, accessory, device) {
        this.platform = platform;
        this.accessory = accessory;
        this.device = device;
        this.log = (0, utils_1.createLogger)(platform.log, 'Device');
        this.rebuildStateMap(device.values);
        this.loadColorTempCategories(device.colorTempCategories);
        this.setupAccessoryInfo();
        this.setupServices();
    }
    setupAccessoryInfo() {
        const info = this.accessory.getService(this.platform.Service.AccessoryInformation)
            ?? this.accessory.addService(this.platform.Service.AccessoryInformation);
        const maxInfoLength = 64;
        const safeName = (s, fallback) => ((s?.trim().length ?? 0) > 1 ? s.trim() : fallback).slice(0, maxInfoLength);
        const reportedModel = this.device.model?.trim();
        const model = reportedModel && reportedModel.length > maxInfoLength && reportedModel.includes(',')
            ? reportedModel.split(',')[0]
            : reportedModel;
        info
            .setCharacteristic(this.platform.Characteristic.Manufacturer, safeName(this.device.manufacturerName, 'Hubspace'))
            .setCharacteristic(this.platform.Characteristic.Model, safeName(model, this.device.typeId))
            .setCharacteristic(this.platform.Characteristic.SerialNumber, safeName(this.device.id, this.device.id))
            .setCharacteristic(this.platform.Characteristic.Name, safeName(this.device.friendlyName, this.device.friendlyName));
    }
    rebuildStateMap(values) {
        this.stateMap.clear();
        for (const v of values) {
            this.stateMap.set(`${v.functionClass}:${v.functionInstance}`, v);
        }
    }
    findValue(functionClass, functionInstance) {
        for (const [, v] of this.stateMap) {
            if (v.functionClass !== functionClass)
                continue;
            if (functionInstance !== undefined && v.functionInstance !== functionInstance)
                continue;
            return v;
        }
        return undefined;
    }
    updateState(values) {
        const wasOffline = this.offline;
        this.pollFails = 0;
        this.rebuildStateMap(values);
        if (this.availableOffline) {
            const avail = this.findValue(types_1.FC.AVAILABLE);
            const isAvailable = avail === undefined
                || avail.value === true
                || avail.value === 'true'
                || avail.value === 1;
            this.offline = !isAvailable;
        }
        else {
            this.offline = false;
        }
        if (this.platform.verbose) {
            this.log.info(`State for "${this.device.friendlyName}": ` +
                values.map(utils_1.formatStateValueForLog).join(', '));
        }
        if (wasOffline && !this.offline) {
            this.log.info(`"${this.device.friendlyName}" is back online — clearing No Response.`);
        }
        else if (!wasOffline && this.offline) {
            this.log.warn(`"${this.device.friendlyName}" is offline (not available) — setting No Response.`);
        }
        this.pushCharacteristics();
    }
    markPollFailed() {
        this.pollFails++;
        if (this.pollFails >= BaseHubspaceAccessory.OFFLINE_THRESHOLD && !this.offline) {
            this.offline = true;
            this.log.warn(`"${this.device.friendlyName}" unreachable after ${this.pollFails} failed polls — setting No Response.`);
            this.pushCharacteristics();
        }
    }
    get noResponse() {
        return new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    getStatusFault() {
        if (this.offline)
            return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
        for (const [key, v] of this.stateMap) {
            if (key.startsWith('error-flag:') && v.value === true) {
                return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
            }
            if (key.startsWith('error:') && v.value !== 'normal') {
                return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
            }
        }
        return this.platform.Characteristic.StatusFault.NO_FAULT;
    }
    pendingWrites = new Map();
    writeFlushTimer = null;
    writeInFlight = false;
    setDeviceValues(values) {
        this.applyOptimisticUpdate(values);
        for (const patch of values) {
            const key = `${patch.functionClass}:${patch.functionInstance ?? ''}`;
            this.pendingWrites.set(key, patch);
        }
        this.scheduleWriteFlush();
    }
    scheduleWriteFlush() {
        if (!this.writeFlushTimer) {
            this.writeFlushTimer = setTimeout(() => void this.flushWrites(), 0);
        }
    }
    async flushWrites() {
        this.writeFlushTimer = null;
        if (this.writeInFlight)
            return;
        if (this.pendingWrites.size === 0)
            return;
        const patches = [...this.pendingWrites.values()];
        this.pendingWrites.clear();
        this.writeInFlight = true;
        try {
            await this.platform.client.setDeviceState(this.device.id, patches);
            this.platform.scheduleQuickPoll(this.device.id, 3000);
        }
        catch (err) {
            if (await this.retryWithAllowedColorTemperature(err, patches)) {
                this.platform.scheduleQuickPoll(this.device.id, 3000);
                return;
            }
            const detail = (0, axios_1.isAxiosError)(err)
                ? `HTTP ${err.response?.status} — ${err.response?.data?.error ?? JSON.stringify(err.response?.data) ?? err.message}` +
                    (err.response?.data?.requestId ? ` (requestId: ${err.response.data.requestId})` : '')
                : String(err);
            const patchSummary = patches.map(p => `${p.functionClass}[${p.functionInstance}]=${JSON.stringify(p.value)}`).join(', ');
            this.log.error(`Failed to set state for "${this.device.friendlyName}": ${detail} | sent: ${patchSummary}`);
            this.platform.scheduleQuickPoll(this.device.id, 0);
        }
        finally {
            this.writeInFlight = false;
            if (this.pendingWrites.size > 0) {
                this.scheduleWriteFlush();
            }
        }
    }
    applyOptimisticUpdate(patches) {
        for (const patch of patches) {
            if (!patch.functionClass)
                continue;
            const key = `${patch.functionClass}:${patch.functionInstance}`;
            const existing = this.stateMap.get(key);
            if (existing) {
                this.stateMap.set(key, { ...existing, value: patch.value });
            }
            else {
                this.stateMap.set(key, patch);
            }
        }
        this.pushCharacteristics();
    }
    buildPatch(functionClass, value, functionInstance) {
        const existing = this.findValue(functionClass, functionInstance);
        return {
            functionClass,
            functionInstance: existing !== undefined ? existing.functionInstance : (functionInstance ?? 'primary'),
            value,
        };
    }
    colorTempPatchValue(kelvin, current) {
        const allowed = this.colorTempCategories.get(this.stateKey(types_1.FC.COLOR_TEMP, current?.functionInstance));
        if (allowed) {
            return this.nearestColorTempCategory(kelvin, allowed).value;
        }
        return (0, utils_1.formatKelvinForHubspace)(kelvin, current?.value);
    }
    async retryWithAllowedColorTemperature(err, patches) {
        if (!(0, axios_1.isAxiosError)(err) || err.response?.status !== 400)
            return false;
        const allowed = this.parseAllowedKelvinValues(err.response?.data?.error);
        if (allowed.length === 0)
            return false;
        let changed = false;
        const retryPatches = patches.map((patch) => {
            if (patch.functionClass !== types_1.FC.COLOR_TEMP)
                return patch;
            const requestedKelvin = (0, utils_1.parseKelvin)(patch.value);
            if (requestedKelvin === null)
                return patch;
            const snapped = this.nearestColorTempCategory(requestedKelvin, allowed);
            const retryPatch = {
                ...patch,
                value: snapped.value,
            };
            this.colorTempCategories.set(this.stateKey(types_1.FC.COLOR_TEMP, patch.functionInstance), allowed);
            changed = changed || retryPatch.value !== patch.value;
            return retryPatch;
        });
        if (!changed)
            return false;
        await this.platform.client.setDeviceState(this.device.id, retryPatches);
        this.applyOptimisticUpdate(retryPatches);
        if (this.platform.debug) {
            this.log.info(`Retried color-temperature for "${this.device.friendlyName}" with nearest supported value: ` +
                retryPatches
                    .filter(p => p.functionClass === types_1.FC.COLOR_TEMP)
                    .map(p => `${p.functionClass}[${p.functionInstance}]=${JSON.stringify(p.value)}`)
                    .join(', '));
        }
        return true;
    }
    parseAllowedKelvinValues(error) {
        if (typeof error !== 'string' || !error.includes('color-temperature'))
            return [];
        const values = new Map();
        const re = /\bname=([0-9]+(?:\.[0-9]+)?)\s*K\b/gi;
        let match;
        while ((match = re.exec(error)) !== null) {
            const kelvin = Number(match[1]);
            if (Number.isFinite(kelvin))
                values.set(kelvin, `${match[1]}K`);
        }
        return [...values.entries()]
            .map(([kelvin, value]) => ({ kelvin, value }))
            .sort((a, b) => a.kelvin - b.kelvin);
    }
    nearestColorTempCategory(kelvin, allowed) {
        return allowed.reduce((nearest, candidate) => Math.abs(candidate.kelvin - kelvin) < Math.abs(nearest.kelvin - kelvin) ? candidate : nearest, allowed[0]);
    }
    loadColorTempCategories(categories) {
        for (const [instance, values] of Object.entries(categories ?? {})) {
            const parsed = values
                .map(value => ({ kelvin: (0, utils_1.parseKelvin)(value), value }))
                .filter((item) => item.kelvin !== null);
            if (parsed.length > 0) {
                this.colorTempCategories.set(this.stateKey(types_1.FC.COLOR_TEMP, instance === 'undefined' ? undefined : instance), parsed);
            }
        }
    }
    stateKey(functionClass, functionInstance) {
        return `${functionClass}:${functionInstance}`;
    }
}
exports.BaseHubspaceAccessory = BaseHubspaceAccessory;
class LightAccessory extends BaseHubspaceAccessory {
    pendingHue = new Map();
    pendingSat = new Map();
    get lightInstances() {
        const instances = new Set();
        const endpointClasses = [
            types_1.FC.POWER,
            types_1.FC.BRIGHTNESS,
            types_1.FC.BRIGHTNESS_PRESETS,
            types_1.FC.COLOR_TEMP,
            types_1.FC.COLOR_RGB,
            types_1.FC.COLOR_MODE,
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
    setupServices() {
        const instances = this.lightInstances;
        this.svcs = new Map();
        if (instances.length > 1 && this.platform.debug) {
            this.log.info(`Registered split light "${this.device.friendlyName}" with endpoints: ${instances.join(', ')}`);
        }
        for (const instance of instances) {
            const svc = this.getLightService(instance, instances.length > 1);
            this.svcs.set(instance, svc);
            svc.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getPower(instance);
            })
                .onSet((v) => { void this.setPower(instance, v); });
            if (this.findLightValue(types_1.FC.BRIGHTNESS, instance) ||
                this.findLightValue(types_1.FC.BRIGHTNESS_PRESETS, instance)) {
                svc.getCharacteristic(this.platform.Characteristic.Brightness)
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getBrightness(instance);
                })
                    .onSet((v) => { void this.setBrightness(instance, v); });
            }
            if (this.findLightValue(types_1.FC.COLOR_TEMP, instance)) {
                const minK = 2700, maxK = 6500;
                svc.getCharacteristic(this.platform.Characteristic.ColorTemperature)
                    .setProps({ minValue: (0, utils_1.kelvinToMired)(maxK), maxValue: (0, utils_1.kelvinToMired)(minK) })
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getColorTemp(instance);
                })
                    .onSet((v) => { void this.setColorTemp(instance, v); });
            }
            if (this.findLightValue(types_1.FC.COLOR_RGB, instance)) {
                svc.getCharacteristic(this.platform.Characteristic.Hue)
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getHue(instance);
                })
                    .onSet((v) => { void this.setPendingHue(instance, v); });
                svc.getCharacteristic(this.platform.Characteristic.Saturation)
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getSaturation(instance);
                })
                    .onSet((v) => { void this.setPendingSat(instance, v); });
            }
            if (this.platform.exposeStatusFault) {
                svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
                svc.getCharacteristic(this.platform.Characteristic.StatusFault)
                    .onGet(() => this.getStatusFault());
            }
        }
        this.setupEffectSwitches(instances.length === 1 ? this.svcs.get(instances[0]) : undefined);
    }
    advertisedEffects() {
        const definition = this.device.semanticFunctions?.find(fn => fn.functionClass === types_1.FC.COLOR_SEQUENCE && fn.functionInstance === EFFECT_INSTANCE && fn.type === 'category');
        return (definition?.values ?? [])
            .map(value => value.name)
            .filter((value) => typeof value === 'string' && value.length > 0);
    }
    availableEffects() {
        if (!this.findValue(types_1.FC.COLOR_SEQUENCE, EFFECT_INSTANCE) || !this.findValue(types_1.FC.BRIGHTNESS_PRESETS)) {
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
    setupEffectSwitches(lightSvc) {
        this.effectSvcs = new Map();
        this.effects = this.platform.exposeEffectSwitches ? this.availableEffects() : [];
        if (!this.platform.exposeEffectSwitches || this.stateMap.size > 0) {
            this.removeStaleEffectSwitches();
        }
        if (this.effects.length === 0)
            return;
        lightSvc?.setPrimaryService(true);
        for (const effect of this.effects) {
            const subtype = `${EFFECT_SUBTYPE_PREFIX}${effect.value}`;
            const name = `${this.device.friendlyName} ${effect.label}`;
            let service = this.accessory.services.find((candidate) => candidate.subtype === subtype);
            if (!service) {
                service = this.accessory.addService(this.platform.Service.Switch, name, subtype);
                service.addOptionalCharacteristic(this.platform.Characteristic.ConfiguredName);
                service.setCharacteristic(this.platform.Characteristic.ConfiguredName, name);
            }
            service.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getSelectedEffect() === effect.value;
            })
                .onSet(value => {
                if (value === true) {
                    this.setEffect(effect.value);
                }
                else {
                    setTimeout(() => this.pushEffectCharacteristics(), 0);
                }
            });
            this.effectSvcs.set(effect.value, service);
        }
    }
    removeStaleEffectSwitches() {
        const keep = new Set(this.effects.map(effect => `${EFFECT_SUBTYPE_PREFIX}${effect.value}`));
        const stale = this.accessory.services.filter((service) => service.subtype?.startsWith(EFFECT_SUBTYPE_PREFIX) && !keep.has(service.subtype));
        for (const service of stale) {
            this.accessory.removeService(service);
        }
    }
    getLightService(instance, multiEndpoint) {
        if (!multiEndpoint) {
            return this.accessory.getService(this.platform.Service.Lightbulb) ??
                this.accessory.addService(this.platform.Service.Lightbulb, this.device.friendlyName);
        }
        const existing = this.accessory.services.find((s) => s.subtype === instance);
        if (existing)
            return existing;
        const label = this.lightInstanceLabel(instance);
        return this.accessory.addService(this.platform.Service.Lightbulb, `${this.device.friendlyName} ${label}`, instance);
    }
    lightInstanceLabel(instance) {
        if (!instance)
            return this.device.friendlyName;
        return instance
            .split(/[-_ ]+/)
            .filter(Boolean)
            .map(part => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ');
    }
    findLightValue(functionClass, instance) {
        return instance === undefined ? this.findValue(functionClass) : this.findValue(functionClass, instance);
    }
    buildLightPatch(functionClass, value, instance) {
        return this.buildPatch(functionClass, value, instance);
    }
    getPower(instance) {
        const v = this.findLightValue(types_1.FC.POWER, instance);
        return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    }
    getBrightness(instance) {
        const v = this.findLightValue(types_1.FC.BRIGHTNESS, instance);
        if (v)
            return Math.round(Number(v.value));
        const preset = this.findLightValue(types_1.FC.BRIGHTNESS_PRESETS, instance)?.value;
        return BRIGHTNESS_PRESET_LEVELS[String(preset).toLowerCase()] ?? 100;
    }
    getSelectedEffect() {
        const value = this.findValue(types_1.FC.COLOR_SEQUENCE, EFFECT_INSTANCE)?.value;
        return typeof value === 'string' ? value : undefined;
    }
    getColorTemp(instance) {
        const v = this.findLightValue(types_1.FC.COLOR_TEMP, instance);
        if (!v)
            return 370;
        const kelvin = (0, utils_1.parseKelvin)(v.value);
        if (kelvin === null)
            return 370;
        const minMired = (0, utils_1.kelvinToMired)(6500);
        const maxMired = (0, utils_1.kelvinToMired)(2700);
        return Math.min(maxMired, Math.max(minMired, (0, utils_1.kelvinToMired)(kelvin)));
    }
    getHue(instance) {
        const v = this.findLightValue(types_1.FC.COLOR_RGB, instance);
        if (!v)
            return 0;
        return (0, utils_1.rgbToHsv)(...(0, utils_1.parseColorRgb)(v.value))[0];
    }
    getSaturation(instance) {
        const v = this.findLightValue(types_1.FC.COLOR_RGB, instance);
        if (!v)
            return 0;
        return (0, utils_1.rgbToHsv)(...(0, utils_1.parseColorRgb)(v.value))[1];
    }
    async setPower(instance, on) {
        this.setDeviceValues([this.buildLightPatch(types_1.FC.POWER, on ? 'on' : 'off', instance)]);
    }
    brightnessTimers = new Map();
    async setBrightness(instance, value) {
        const existingTimer = this.brightnessTimers.get(instance);
        if (existingTimer)
            clearTimeout(existingTimer);
        this.brightnessTimers.set(instance, setTimeout(async () => {
            this.brightnessTimers.delete(instance);
            const rounded = Math.round(value);
            const usesPresets = !this.findLightValue(types_1.FC.BRIGHTNESS, instance)
                && this.findLightValue(types_1.FC.BRIGHTNESS_PRESETS, instance) !== undefined;
            if (usesPresets && rounded <= 0) {
                this.setDeviceValues([this.buildLightPatch(types_1.FC.POWER, 'off', instance)]);
                return;
            }
            const patches = [
                usesPresets
                    ? this.buildLightPatch(types_1.FC.BRIGHTNESS_PRESETS, this.brightnessToPreset(rounded), instance)
                    : this.buildLightPatch(types_1.FC.BRIGHTNESS, rounded, instance),
            ];
            if (rounded > 0 && !this.getPower(instance)) {
                patches.push(this.buildLightPatch(types_1.FC.POWER, 'on', instance));
            }
            this.setDeviceValues(patches);
        }, 300));
    }
    brightnessToPreset(value) {
        if (value <= 33)
            return 'low';
        if (value <= 66)
            return 'medium';
        return 'high';
    }
    setEffect(effect) {
        const patches = [
            this.buildPatch(types_1.FC.COLOR_SEQUENCE, effect, EFFECT_INSTANCE),
        ];
        if (this.findValue(types_1.FC.COLOR_MODE)) {
            patches.push(this.buildPatch(types_1.FC.COLOR_MODE, 'sequence'));
        }
        if (!this.getPower(undefined)) {
            patches.push(this.buildPatch(types_1.FC.POWER, 'on'));
        }
        this.setDeviceValues(patches);
    }
    pushEffectCharacteristics() {
        for (const [value, service] of this.effectSvcs) {
            if (this.offline) {
                service.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
            }
            else {
                service.updateCharacteristic(this.platform.Characteristic.On, this.getSelectedEffect() === value);
            }
        }
    }
    colorTempTimers = new Map();
    async setColorTemp(instance, mireds) {
        const existingTimer = this.colorTempTimers.get(instance);
        if (existingTimer)
            clearTimeout(existingTimer);
        this.colorTempTimers.set(instance, setTimeout(async () => {
            const k = (0, utils_1.miredToKelvin)(mireds);
            const current = this.findLightValue(types_1.FC.COLOR_TEMP, instance);
            const patches = [
                this.buildLightPatch(types_1.FC.COLOR_TEMP, this.colorTempPatchValue(k, current), instance),
            ];
            if (this.findLightValue(types_1.FC.COLOR_MODE, instance)) {
                patches.push(this.buildLightPatch(types_1.FC.COLOR_MODE, 'white', instance));
            }
            this.setDeviceValues(patches);
            this.colorTempTimers.delete(instance);
        }, 300));
    }
    async setPendingHue(instance, h) {
        this.pendingHue.set(instance, h);
        await this.flushColor(instance);
    }
    async setPendingSat(instance, s) {
        this.pendingSat.set(instance, s);
        await this.flushColor(instance);
    }
    flushColorTimers = new Map();
    async flushColor(instance) {
        const existingTimer = this.flushColorTimers.get(instance);
        if (existingTimer)
            clearTimeout(existingTimer);
        this.flushColorTimers.set(instance, setTimeout(async () => {
            const h = this.pendingHue.get(instance) ?? this.getHue(instance);
            const s = this.pendingSat.get(instance) ?? this.getSaturation(instance);
            const colorMode = this.findLightValue(types_1.FC.COLOR_MODE, instance);
            const colorTemp = this.findLightValue(types_1.FC.COLOR_TEMP, instance);
            const supportsDedicatedWhite = colorMode !== undefined && colorTemp !== undefined;
            const brightness = this.getBrightness(instance);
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
                this.log.info(`HomeKit color selection for "${this.device.friendlyName}" ` +
                    `[${instance ?? 'default'}]: hue=${h}, saturation=${s}, brightness=${brightness}, route=${route}`);
            }
            let patches;
            if (route === 'warm-white' || route === 'cool-white') {
                const kelvin = route === 'warm-white' ? SIRI_WARM_WHITE_KELVIN : SIRI_COOL_WHITE_KELVIN;
                patches = [
                    this.buildLightPatch(types_1.FC.COLOR_TEMP, this.colorTempPatchValue(kelvin, colorTemp), instance),
                    this.buildLightPatch(types_1.FC.COLOR_MODE, 'white', instance),
                ];
            }
            else if (route === 'white') {
                patches = [this.buildLightPatch(types_1.FC.COLOR_MODE, 'white', instance)];
            }
            else {
                const [r, g, b] = (0, utils_1.hsvToRgb)(h, s, brightness);
                const rgbPatch = this.buildLightPatch(types_1.FC.COLOR_RGB, '', instance);
                rgbPatch.value = { 'color-rgb': { r, g, b } };
                patches = [rgbPatch];
                if (colorMode) {
                    patches.push(this.buildLightPatch(types_1.FC.COLOR_MODE, 'color', instance));
                }
            }
            this.setDeviceValues(patches);
            this.pendingHue.delete(instance);
            this.pendingSat.delete(instance);
            this.flushColorTimers.delete(instance);
        }, 150));
    }
    pushCharacteristics() {
        if (this.platform.exposeStatusFault) {
            for (const [, svc] of this.svcs) {
                svc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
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
            if (this.findLightValue(types_1.FC.BRIGHTNESS, instance) ||
                this.findLightValue(types_1.FC.BRIGHTNESS_PRESETS, instance)) {
                svc.updateCharacteristic(this.platform.Characteristic.Brightness, this.getBrightness(instance));
            }
            if (this.findLightValue(types_1.FC.COLOR_TEMP, instance)) {
                svc.updateCharacteristic(this.platform.Characteristic.ColorTemperature, this.getColorTemp(instance));
            }
            if (this.findLightValue(types_1.FC.COLOR_RGB, instance)) {
                svc.updateCharacteristic(this.platform.Characteristic.Hue, this.getHue(instance));
                svc.updateCharacteristic(this.platform.Characteristic.Saturation, this.getSaturation(instance));
            }
        }
        this.pushEffectCharacteristics();
    }
}
exports.LightAccessory = LightAccessory;
class FanAccessory extends BaseHubspaceAccessory {
    cbAcc = null;
    mpAcc = null;
    setupServices() {
        this.lightSvc = null;
        this.rememberedFanSpeedValue = null;
        this.restoreFanSpeedValue = null;
        this.restoreFanSpeedTimer = null;
        this.suppressTurnOnSpeedPercent = null;
        this.suppressTurnOnSpeedTimer = null;
        this.fanSvc =
            this.accessory.getService(this.platform.Service.Fanv2) ??
                this.accessory.addService(this.platform.Service.Fanv2, this.device.friendlyName);
        const fanPower = this.findFanPowerValue();
        this.fanSvc.getCharacteristic(this.platform.Characteristic.Active)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getFanActive();
        })
            .onSet((v) => { void this.setFanActive(v, fanPower?.functionInstance); });
        if (this.findValue(types_1.FC.FAN_SPEED)) {
            const context = this.accessory.context;
            const persistedSpeed = context.rememberedFanSpeed;
            if ((typeof persistedSpeed === 'string' || typeof persistedSpeed === 'number')
                && (0, utils_1.hubspeedToPercent)(String(persistedSpeed)) > 0) {
                this.rememberedFanSpeedValue = persistedSpeed;
            }
            this.rememberCurrentFanSpeed();
            const speedStep = this.getFanSpeedStep();
            this.fanSvc.getCharacteristic(this.platform.Characteristic.RotationSpeed)
                .updateValue(this.getFanSpeed())
                .setProps({ minValue: 0, maxValue: 100, minStep: speedStep })
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getFanSpeed();
            })
                .onSet((v) => { void this.setFanSpeed(v); });
        }
        if (this.findValue(types_1.FC.FAN_REVERSE)) {
            this.fanSvc.getCharacteristic(this.platform.Characteristic.RotationDirection)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getFanDirection();
            })
                .onSet((v) => { void this.setFanDirection(v); });
        }
        if (this.platform.exposeStatusFault) {
            this.fanSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
            this.fanSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
                .onGet(() => this.getStatusFault());
        }
        const lightPower = this.findValue(types_1.FC.POWER, 'light-power');
        const hasBrightness = this.findValue(types_1.FC.BRIGHTNESS) !== undefined;
        const hasColorTemp = this.findValue(types_1.FC.COLOR_TEMP) !== undefined;
        if (lightPower) {
            this.lightSvc =
                this.accessory.getService(this.platform.Service.Lightbulb) ??
                    this.accessory.addService(this.platform.Service.Lightbulb, `${this.device.friendlyName} Light`);
            this.lightSvc.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getLightPower();
            })
                .onSet((v) => { void this.setLightPower(v); });
            if (hasBrightness) {
                this.lightSvc.getCharacteristic(this.platform.Characteristic.Brightness)
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getLightBrightness();
                })
                    .onSet((v) => { void this.setLightBrightness(v); });
            }
            if (hasColorTemp) {
                const minK = 2700, maxK = 6500;
                this.lightSvc.getCharacteristic(this.platform.Characteristic.ColorTemperature)
                    .setProps({ minValue: (0, utils_1.kelvinToMired)(maxK), maxValue: (0, utils_1.kelvinToMired)(minK) })
                    .onGet(() => {
                    if (this.offline)
                        throw this.noResponse;
                    return this.getLightColorTemp();
                })
                    .onSet((v) => { void this.setLightColorTemp(v); });
            }
        }
    }
    updateState(values) {
        const incomingPower = this.findFanPowerValueIn(values);
        const incomingActive = incomingPower?.value === 'on'
            || incomingPower?.value === 'true'
            || incomingPower?.value === true
            || incomingPower?.value === 1;
        const incomingSpeed = values.find(v => v.functionClass === types_1.FC.FAN_SPEED);
        if (incomingSpeed && incomingActive && !this.isRestoringDifferentFanSpeed(incomingSpeed.value)) {
            this.rememberFanSpeed(incomingSpeed.value);
        }
        super.updateState(values);
    }
    findFanPowerValue() {
        return (this.findValue(types_1.FC.POWER, 'fan-power') ??
            this.findValue(types_1.FC.POWER, 'primary') ??
            this.findValue(types_1.FC.POWER));
    }
    findFanPowerValueIn(values) {
        return (values.find(v => v.functionClass === types_1.FC.POWER && v.functionInstance === 'fan-power') ??
            values.find(v => v.functionClass === types_1.FC.POWER && v.functionInstance === 'primary') ??
            values.find(v => v.functionClass === types_1.FC.POWER));
    }
    getFanActive() {
        const v = this.findFanPowerValue();
        const on = v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
        return on
            ? this.platform.Characteristic.Active.ACTIVE
            : this.platform.Characteristic.Active.INACTIVE;
    }
    async setFanActive(hkActive, instance) {
        const on = hkActive === this.platform.Characteristic.Active.ACTIVE;
        const wasInactive = this.getFanActive() === this.platform.Characteristic.Active.INACTIVE;
        const patches = [
            this.buildPatch(types_1.FC.POWER, on ? 'on' : 'off', instance),
        ];
        if (on && wasInactive) {
            const storedSpeedPatch = this.buildRememberedFanSpeedPatch();
            const storedSpeed = storedSpeedPatch
                ? (0, utils_1.hubspeedToPercent)(String(storedSpeedPatch.value))
                : 0;
            if (storedSpeedPatch) {
                patches.push(storedSpeedPatch);
                this.scheduleFanSpeedRestore(storedSpeedPatch.value);
            }
            if (storedSpeed > 0 && storedSpeed < 100) {
                this.suppressTurnOnSpeedPercent = 100;
                if (this.suppressTurnOnSpeedTimer)
                    clearTimeout(this.suppressTurnOnSpeedTimer);
                this.suppressTurnOnSpeedTimer = setTimeout(() => {
                    this.suppressTurnOnSpeedPercent = null;
                    this.suppressTurnOnSpeedTimer = null;
                }, 1000);
            }
        }
        else {
            this.clearSuppressedTurnOnSpeed();
            this.clearFanSpeedRestore();
        }
        this.setDeviceValues(patches);
    }
    getStoredFanSpeed() {
        if (this.restoreFanSpeedValue !== null) {
            return (0, utils_1.hubspeedToPercent)(String(this.restoreFanSpeedValue));
        }
        const v = this.findValue(types_1.FC.FAN_SPEED);
        return v ? (0, utils_1.hubspeedToPercent)(String(v.value)) : 50;
    }
    getFanSpeed() {
        if (this.getFanActive() === this.platform.Characteristic.Active.INACTIVE) {
            return this.rememberedFanSpeedValue !== null
                ? (0, utils_1.hubspeedToPercent)(String(this.rememberedFanSpeedValue))
                : 0;
        }
        return this.getStoredFanSpeed();
    }
    async setFanSpeed(percent) {
        if (percent === 0) {
            this.clearSuppressedTurnOnSpeed();
            const fanPower = this.findFanPowerValue();
            this.setDeviceValues([this.buildPatch(types_1.FC.POWER, 'off', fanPower?.functionInstance)]);
            return;
        }
        const rememberedSpeed = this.rememberedFanSpeedValue === null
            ? 0
            : (0, utils_1.hubspeedToPercent)(String(this.rememberedFanSpeedValue));
        if (this.getFanActive() === this.platform.Characteristic.Active.INACTIVE
            && percent === 100
            && rememberedSpeed > 0
            && rememberedSpeed < 100) {
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, rememberedSpeed);
            return;
        }
        if (this.suppressTurnOnSpeedPercent === percent) {
            this.clearSuppressedTurnOnSpeed();
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getStoredFanSpeed());
            return;
        }
        this.clearSuppressedTurnOnSpeed();
        const current = this.findValue(types_1.FC.FAN_SPEED);
        const raw = (0, utils_1.percentToHubspeed)(percent, String(current?.value ?? 'low'), this.getAllowedFanSpeeds(current?.functionInstance));
        if (this.restoreFanSpeedValue !== null
            && (0, utils_1.hubspeedToPercent)(String(raw)) === (0, utils_1.hubspeedToPercent)(String(this.restoreFanSpeedValue))) {
            this.rememberFanSpeed(raw);
            return;
        }
        this.clearFanSpeedRestore();
        this.rememberFanSpeed(raw);
        this.setDeviceValues([this.buildPatch(types_1.FC.FAN_SPEED, raw)]);
    }
    getAllowedFanSpeeds(instance) {
        return this.device.fanSpeedCategories?.[instance ?? 'undefined'];
    }
    getFanSpeedStep() {
        const current = this.findValue(types_1.FC.FAN_SPEED);
        const percentages = [...new Set((this.getAllowedFanSpeeds(current?.functionInstance) ?? [])
                .map(utils_1.hubspeedToPercent)
                .filter(percent => percent > 0 && percent <= 100))].sort((a, b) => a - b);
        if (percentages.length < 2)
            return 25;
        let smallestStep = 100;
        for (let i = 1; i < percentages.length; i++) {
            smallestStep = Math.min(smallestStep, percentages[i] - percentages[i - 1]);
        }
        return Math.max(1, smallestStep);
    }
    rememberCurrentFanSpeed() {
        const current = this.findValue(types_1.FC.FAN_SPEED);
        if (current
            && (this.getFanActive() === this.platform.Characteristic.Active.ACTIVE
                || this.rememberedFanSpeedValue === null)) {
            this.rememberFanSpeed(current.value, false);
        }
    }
    rememberFanSpeed(value, persist = true) {
        if ((0, utils_1.hubspeedToPercent)(String(value)) > 0) {
            const changed = String(this.rememberedFanSpeedValue) !== String(value);
            this.rememberedFanSpeedValue = value;
            const context = this.accessory.context;
            context.rememberedFanSpeed = value;
            if (persist && changed) {
                this.platform.api.updatePlatformAccessories([this.accessory]);
            }
        }
    }
    buildRememberedFanSpeedPatch() {
        const current = this.findValue(types_1.FC.FAN_SPEED);
        const value = this.rememberedFanSpeedValue ?? current?.value;
        if (value === undefined || value === null || (0, utils_1.hubspeedToPercent)(String(value)) <= 0) {
            return null;
        }
        return this.buildPatch(types_1.FC.FAN_SPEED, value, current?.functionInstance);
    }
    scheduleFanSpeedRestore(value) {
        this.restoreFanSpeedValue = value;
        if (this.restoreFanSpeedTimer)
            clearTimeout(this.restoreFanSpeedTimer);
        this.restoreFanSpeedTimer = setTimeout(() => {
            const patch = this.buildRememberedFanSpeedPatch();
            if (patch) {
                this.setDeviceValues([patch]);
            }
            this.clearFanSpeedRestore();
        }, 1200);
    }
    clearFanSpeedRestore() {
        this.restoreFanSpeedValue = null;
        if (this.restoreFanSpeedTimer) {
            clearTimeout(this.restoreFanSpeedTimer);
            this.restoreFanSpeedTimer = null;
        }
    }
    isRestoringDifferentFanSpeed(value) {
        return this.restoreFanSpeedValue !== null
            && (0, utils_1.hubspeedToPercent)(String(value)) !== (0, utils_1.hubspeedToPercent)(String(this.restoreFanSpeedValue));
    }
    clearSuppressedTurnOnSpeed() {
        this.suppressTurnOnSpeedPercent = null;
        if (this.suppressTurnOnSpeedTimer) {
            clearTimeout(this.suppressTurnOnSpeedTimer);
            this.suppressTurnOnSpeedTimer = null;
        }
    }
    getFanDirection() {
        const v = this.findValue(types_1.FC.FAN_REVERSE);
        return v?.value === 'reverse'
            ? this.platform.Characteristic.RotationDirection.COUNTER_CLOCKWISE
            : this.platform.Characteristic.RotationDirection.CLOCKWISE;
    }
    async setFanDirection(hkDirection) {
        const reverse = hkDirection === this.platform.Characteristic.RotationDirection.COUNTER_CLOCKWISE;
        this.setDeviceValues([
            this.buildPatch(types_1.FC.FAN_REVERSE, reverse ? 'reverse' : 'forward', 'fan-reverse'),
        ]);
    }
    hasMasterPower() {
        return (this.findValue(types_1.FC.POWER, 'primary') !== undefined &&
            this.findValue(types_1.FC.POWER, 'fan-power') !== undefined);
    }
    setupMasterPowerCompanion(pAcc) {
        this.mpAcc = pAcc;
        const svc = pAcc.getService(this.platform.Service.Switch) ??
            pAcc.addService(this.platform.Service.Switch, 'Master Power');
        svc.getCharacteristic(this.platform.Characteristic.On)
            .onGet(() => this.getMasterPower())
            .onSet((v) => { void this.setMasterPower(v); });
    }
    getMasterPower() {
        const v = this.findValue(types_1.FC.POWER, 'primary');
        return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    }
    async setMasterPower(on) {
        this.setDeviceValues([this.buildPatch(types_1.FC.POWER, on ? 'on' : 'off', 'primary')]);
    }
    hasComfortBreeze() {
        return this.findValue(types_1.FC.TOGGLE, 'comfort-breeze') !== undefined;
    }
    setupComfortBreezeCompanion(pAcc) {
        this.cbAcc = pAcc;
        const svc = pAcc.getService(this.platform.Service.Switch) ??
            pAcc.addService(this.platform.Service.Switch, 'Comfort Breeze');
        svc.getCharacteristic(this.platform.Characteristic.On)
            .onGet(() => this.getComfortBreeze())
            .onSet((v) => { void this.setComfortBreeze(v); });
    }
    getComfortBreeze() {
        const v = this.findValue(types_1.FC.TOGGLE, 'comfort-breeze');
        return v?.value === 'enabled' || v?.value === true || v?.value === 1;
    }
    async setComfortBreeze(on) {
        this.setDeviceValues([
            this.buildPatch(types_1.FC.TOGGLE, on ? 'enabled' : 'disabled', 'comfort-breeze'),
        ]);
    }
    getLightPower() {
        const v = this.findValue(types_1.FC.POWER, 'light-power');
        return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    }
    async setLightPower(on) {
        this.setDeviceValues([
            this.buildPatch(types_1.FC.POWER, on ? 'on' : 'off', 'light-power'),
        ]);
    }
    getLightBrightness() {
        const v = this.findValue(types_1.FC.BRIGHTNESS, 'light-brightness') ?? this.findValue(types_1.FC.BRIGHTNESS);
        return v ? Math.round(Number(v.value)) : 100;
    }
    lightBrightnessTimer = null;
    async setLightBrightness(value) {
        if (this.lightBrightnessTimer)
            clearTimeout(this.lightBrightnessTimer);
        this.lightBrightnessTimer = setTimeout(async () => {
            const rounded = Math.round(value);
            const current = this.findValue(types_1.FC.BRIGHTNESS, 'light-brightness') ?? this.findValue(types_1.FC.BRIGHTNESS);
            const patches = [
                this.buildPatch(types_1.FC.BRIGHTNESS, rounded, current?.functionInstance),
            ];
            if (rounded > 0 && !this.getLightPower()) {
                patches.push(this.buildPatch(types_1.FC.POWER, 'on', 'light-power'));
            }
            this.setDeviceValues(patches);
        }, 300);
    }
    getLightColorTemp() {
        const v = this.findValue(types_1.FC.COLOR_TEMP);
        if (!v)
            return 370;
        const kelvin = (0, utils_1.parseKelvin)(v.value);
        if (kelvin === null)
            return 370;
        const minMired = (0, utils_1.kelvinToMired)(6500);
        const maxMired = (0, utils_1.kelvinToMired)(2700);
        return Math.min(maxMired, Math.max(minMired, (0, utils_1.kelvinToMired)(kelvin)));
    }
    lightColorTempTimer = null;
    async setLightColorTemp(mireds) {
        if (this.lightColorTempTimer)
            clearTimeout(this.lightColorTempTimer);
        this.lightColorTempTimer = setTimeout(async () => {
            const k = (0, utils_1.miredToKelvin)(mireds);
            const current = this.findValue(types_1.FC.COLOR_TEMP);
            const patches = [
                this.buildPatch(types_1.FC.COLOR_TEMP, this.colorTempPatchValue(k, current), current?.functionInstance),
            ];
            if (!this.getLightPower()) {
                patches.push(this.buildPatch(types_1.FC.POWER, 'on', 'light-power'));
            }
            this.setDeviceValues(patches);
        }, 300);
    }
    pushCharacteristics() {
        if (this.platform.exposeStatusFault) {
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
        }
        if (this.offline) {
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
            this.lightSvc?.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
            return;
        }
        this.fanSvc.updateCharacteristic(this.platform.Characteristic.Active, this.getFanActive());
        if (this.findValue(types_1.FC.FAN_SPEED)) {
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getFanSpeed());
        }
        if (this.findValue(types_1.FC.FAN_REVERSE)) {
            this.fanSvc.updateCharacteristic(this.platform.Characteristic.RotationDirection, this.getFanDirection());
        }
        if (this.lightSvc) {
            this.lightSvc.updateCharacteristic(this.platform.Characteristic.On, this.getLightPower());
            if (this.findValue(types_1.FC.BRIGHTNESS)) {
                this.lightSvc.updateCharacteristic(this.platform.Characteristic.Brightness, this.getLightBrightness());
            }
            if (this.findValue(types_1.FC.COLOR_TEMP)) {
                this.lightSvc.updateCharacteristic(this.platform.Characteristic.ColorTemperature, this.getLightColorTemp());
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
exports.FanAccessory = FanAccessory;
class OutletAccessory extends BaseHubspaceAccessory {
    setupServices() {
        const useOutletService = ['outlet', 'plug', 'power-outlet'].includes(this.device.deviceClass.toLowerCase());
        const ServiceType = useOutletService
            ? this.platform.Service.Outlet
            : this.platform.Service.Switch;
        this.svc =
            this.accessory.getService(ServiceType) ??
                this.accessory.addService(ServiceType, this.device.friendlyName);
        this.svc.getCharacteristic(this.platform.Characteristic.On)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getPower();
        })
            .onSet((v) => { void this.setPower(v); });
        if (useOutletService) {
            this.svc.getCharacteristic(this.platform.Characteristic.OutletInUse)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getPower();
            });
        }
        this.svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        this.svc.getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(() => this.getStatusFault());
    }
    getPower() {
        const v = this.findValue(types_1.FC.POWER) ?? this.findValue(types_1.FC.TOGGLE);
        const raw = v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
        return this.platform.invertOutletStatus ? !raw : raw;
    }
    async setPower(on) {
        const fc = this.findValue(types_1.FC.POWER) ? types_1.FC.POWER : types_1.FC.TOGGLE;
        const send = this.platform.invertOutletStatus ? !on : on;
        this.setDeviceValues([this.buildPatch(fc, send ? 'on' : 'off')]);
    }
    pushCharacteristics() {
        this.svc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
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
exports.OutletAccessory = OutletAccessory;
class MultiOutletAccessory extends BaseHubspaceAccessory {
    get outletInstances() {
        const instances = [];
        for (const [, v] of this.stateMap) {
            if (v.functionClass === types_1.FC.TOGGLE && /^outlet-\d+$/.test(v.functionInstance ?? '')) {
                instances.push(v.functionInstance);
            }
        }
        return instances.sort();
    }
    setupServices() {
        this.outletServices = new Map();
        this.removeStaleDefaultServices();
        for (const instance of this.outletInstances) {
            const label = instance.replace(/^outlet-(\d+)$/, 'Outlet $1');
            const svc = this.accessory.services.find(s => s.subtype === instance) ??
                this.accessory.addService(this.platform.Service.Outlet, label, instance);
            svc.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getPowerForOutlet(instance);
            })
                .onSet((v) => { void this.setPowerForOutlet(instance, v); });
            svc.getCharacteristic(this.platform.Characteristic.OutletInUse)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getPowerForOutlet(instance);
            });
            svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
            svc.getCharacteristic(this.platform.Characteristic.StatusFault)
                .onGet(() => this.getStatusFault());
            this.outletServices.set(instance, svc);
        }
    }
    removeStaleDefaultServices() {
        const staleServices = this.accessory.services.filter(service => service.subtype === undefined &&
            (service.UUID === this.platform.Service.Outlet.UUID ||
                service.UUID === this.platform.Service.Switch.UUID));
        for (const service of staleServices) {
            this.accessory.removeService(service);
        }
    }
    getPowerForOutlet(instance) {
        const v = this.findValue(types_1.FC.TOGGLE, instance);
        return v?.value === 'on' || v?.value === 'true' || v?.value === true || v?.value === 1;
    }
    async setPowerForOutlet(instance, on) {
        this.setDeviceValues([this.buildPatch(types_1.FC.TOGGLE, on ? 'on' : 'off', instance)]);
    }
    pushCharacteristics() {
        for (const [, svc] of this.outletServices) {
            svc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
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
exports.MultiOutletAccessory = MultiOutletAccessory;
class PortableAcAccessory extends BaseHubspaceAccessory {
    suppressTurnOnSpeedPercent = null;
    suppressTurnOnSpeedTimer = null;
    setupServices() {
        this.svc =
            this.accessory.getService(this.platform.Service.HeaterCooler) ??
                this.accessory.addService(this.platform.Service.HeaterCooler, this.device.friendlyName);
        this.svc.getCharacteristic(this.platform.Characteristic.Active)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getActive();
        })
            .onSet((v) => { void this.setActive(v); });
        this.svc.getCharacteristic(this.platform.Characteristic.CurrentHeaterCoolerState)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getCurrentHeaterCoolerState();
        });
        this.svc.getCharacteristic(this.platform.Characteristic.TargetHeaterCoolerState)
            .setProps({ validValues: [
                this.platform.Characteristic.TargetHeaterCoolerState.COOL,
            ] })
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getTargetHeaterCoolerState();
        })
            .onSet((v) => { void this.setTargetHeaterCoolerState(v); });
        this.svc.getCharacteristic(this.platform.Characteristic.CurrentTemperature)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getCurrentTemperature();
        });
        if (this.findValue(types_1.FC.TEMPERATURE, 'cooling-target')) {
            this.svc.getCharacteristic(this.platform.Characteristic.CoolingThresholdTemperature)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getCoolingTarget();
            })
                .onSet((v) => { void this.setCoolingTarget(v); });
        }
        if (this.findValue(types_1.FC.FAN_SPEED)) {
            this.svc.getCharacteristic(this.platform.Characteristic.RotationSpeed)
                .setProps({ minValue: 33, maxValue: 100, minStep: 33 })
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getAcFanSpeed();
            })
                .onSet((v) => { void this.setAcFanSpeed(v); });
        }
        this.svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        this.svc.getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(() => this.getStatusFault());
    }
    getActive() {
        const v = this.findValue(types_1.FC.POWER);
        const on = v?.value === 'on' || v?.value === true || v?.value === 1;
        return on
            ? this.platform.Characteristic.Active.ACTIVE
            : this.platform.Characteristic.Active.INACTIVE;
    }
    getCurrentHeaterCoolerState() {
        const { CurrentHeaterCoolerState } = this.platform.Characteristic;
        if (this.getActive() === this.platform.Characteristic.Active.INACTIVE) {
            return CurrentHeaterCoolerState.INACTIVE;
        }
        return CurrentHeaterCoolerState.COOLING;
    }
    getTargetHeaterCoolerState() {
        return this.platform.Characteristic.TargetHeaterCoolerState.COOL;
    }
    getCurrentTemperature() {
        const v = this.findValue(types_1.FC.TEMPERATURE, 'current-temp');
        return v !== undefined ? Number(v.value) : 20;
    }
    getCoolingTarget() {
        const v = this.findValue(types_1.FC.TEMPERATURE, 'cooling-target');
        return v !== undefined ? Number(v.value) : 24;
    }
    getAcFanSpeed() {
        return this.getStoredAcFanSpeed();
    }
    getStoredAcFanSpeed() {
        const v = this.findValue(types_1.FC.FAN_SPEED);
        return v ? (0, utils_1.hubspeedToPercent)(String(v.value)) : 33;
    }
    async setActive(hkActive) {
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
                if (this.suppressTurnOnSpeedTimer)
                    clearTimeout(this.suppressTurnOnSpeedTimer);
                this.suppressTurnOnSpeedTimer = setTimeout(() => {
                    this.suppressTurnOnSpeedPercent = null;
                    this.suppressTurnOnSpeedTimer = null;
                }, 1000);
            }
        }
        else {
            this.clearSuppressedTurnOnSpeed();
        }
        this.setDeviceValues([this.buildPatch(types_1.FC.POWER, on ? 'on' : 'off')]);
    }
    async setTargetHeaterCoolerState(_hkState) {
        this.setDeviceValues([this.buildPatch(types_1.FC.MODE, 'cool')]);
    }
    coolingTargetTimer = null;
    async setCoolingTarget(celsius) {
        if (this.coolingTargetTimer)
            clearTimeout(this.coolingTargetTimer);
        this.coolingTargetTimer = setTimeout(() => {
            this.setDeviceValues([
                this.buildPatch(types_1.FC.TEMPERATURE, Math.round(celsius), 'cooling-target'),
            ]);
        }, 300);
    }
    async setAcFanSpeed(percent) {
        const requestedPercent = percent <= 0 ? 33 : percent;
        if (this.suppressTurnOnSpeedPercent === percent) {
            this.clearSuppressedTurnOnSpeed();
            this.svc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getAcFanSpeed());
            return;
        }
        this.clearSuppressedTurnOnSpeed();
        const current = this.findValue(types_1.FC.FAN_SPEED);
        const speed = (0, utils_1.percentToHubspeed)(requestedPercent, String(current?.value ?? 'fan-speed-auto'));
        if (current?.value === speed) {
            this.svc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getAcFanSpeed());
            return;
        }
        this.setDeviceValues([this.buildPatch(types_1.FC.FAN_SPEED, speed)]);
    }
    clearSuppressedTurnOnSpeed() {
        this.suppressTurnOnSpeedPercent = null;
        if (this.suppressTurnOnSpeedTimer) {
            clearTimeout(this.suppressTurnOnSpeedTimer);
            this.suppressTurnOnSpeedTimer = null;
        }
    }
    pushCharacteristics() {
        this.svc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
        if (this.offline) {
            this.svc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
            return;
        }
        this.svc.updateCharacteristic(this.platform.Characteristic.Active, this.getActive());
        this.svc.updateCharacteristic(this.platform.Characteristic.CurrentHeaterCoolerState, this.getCurrentHeaterCoolerState());
        this.svc.updateCharacteristic(this.platform.Characteristic.TargetHeaterCoolerState, this.getTargetHeaterCoolerState());
        this.svc.updateCharacteristic(this.platform.Characteristic.CurrentTemperature, this.getCurrentTemperature());
        if (this.findValue(types_1.FC.TEMPERATURE, 'cooling-target')) {
            this.svc.updateCharacteristic(this.platform.Characteristic.CoolingThresholdTemperature, this.getCoolingTarget());
        }
        if (this.findValue(types_1.FC.FAN_SPEED)) {
            this.svc.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getAcFanSpeed());
        }
    }
}
exports.PortableAcAccessory = PortableAcAccessory;
class LandscapeTransformerAccessory extends BaseHubspaceAccessory {
    get zoneInstances() {
        const instances = [];
        for (const [, v] of this.stateMap) {
            if (v.functionClass === types_1.FC.TOGGLE && /^zone-\d+$/.test(v.functionInstance ?? '')) {
                instances.push(v.functionInstance);
            }
        }
        return instances.sort();
    }
    setupServices() {
        this.masterSvc =
            this.accessory.getService(this.platform.Service.Switch) ??
                this.accessory.addService(this.platform.Service.Switch, this.device.friendlyName);
        this.masterSvc.getCharacteristic(this.platform.Characteristic.On)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getMasterPower();
        })
            .onSet((v) => { void this.setMasterPower(v); });
        this.masterSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        this.masterSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(() => this.getStatusFault());
        this.zoneSvcs = new Map();
        for (const instance of this.zoneInstances) {
            const label = instance.replace(/^zone-(\d+)$/, 'Zone $1');
            const svc = this.accessory.services.find((s) => s.subtype === instance) ??
                this.accessory.addService(this.platform.Service.Switch, label, instance);
            svc.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getZonePower(instance);
            })
                .onSet((v) => { void this.setZonePower(instance, v); });
            this.zoneSvcs.set(instance, svc);
        }
    }
    getStatusFault() {
        const base = super.getStatusFault();
        if (base !== this.platform.Characteristic.StatusFault.NO_FAULT)
            return base;
        const overload = this.findValue(types_1.FC.OVERLOAD_STATE);
        if (overload !== undefined && overload.value !== 'normal') {
            return this.platform.Characteristic.StatusFault.GENERAL_FAULT;
        }
        return this.platform.Characteristic.StatusFault.NO_FAULT;
    }
    getMasterPower() {
        const v = this.findValue(types_1.FC.POWER);
        return v?.value === 'on' || v?.value === true || v?.value === 1;
    }
    async setMasterPower(on) {
        this.setDeviceValues([this.buildPatch(types_1.FC.POWER, on ? 'on' : 'off')]);
    }
    getZonePower(instance) {
        const v = this.findValue(types_1.FC.TOGGLE, instance);
        return v?.value === 'on' || v?.value === true || v?.value === 1;
    }
    async setZonePower(instance, on) {
        this.setDeviceValues([this.buildPatch(types_1.FC.TOGGLE, on ? 'on' : 'off', instance)]);
    }
    pushCharacteristics() {
        this.masterSvc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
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
exports.LandscapeTransformerAccessory = LandscapeTransformerAccessory;
class WaterTimerAccessory extends BaseHubspaceAccessory {
    get spigotInstances() {
        const instances = [];
        for (const [, v] of this.stateMap) {
            if (v.functionClass === types_1.FC.TOGGLE && /^spigot-\d+$/.test(v.functionInstance ?? '')) {
                instances.push(v.functionInstance);
            }
        }
        return instances.sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]));
    }
    setupServices() {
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
            const existingSvc = this.accessory.services.find((s) => s.subtype === instance);
            const svc = existingSvc ?? this.accessory.addService(this.platform.Service.Valve, label, instance);
            if (!existingSvc) {
                svc.setCharacteristic(this.platform.Characteristic.Name, label);
                svc.setCharacteristic(this.platform.Characteristic.ConfiguredName, label);
            }
            svc.getCharacteristic(this.platform.Characteristic.Active)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getSpigotActive(instance);
            })
                .onSet((v) => { void this.setSpigotActive(instance, v); });
            svc.getCharacteristic(this.platform.Characteristic.InUse)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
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
                if (this.offline)
                    throw this.noResponse;
                return this.getRemainingDuration(instance);
            });
            svc.setCharacteristic(this.platform.Characteristic.ValveType, this.platform.Characteristic.ValveType.IRRIGATION);
            svc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
            svc.getCharacteristic(this.platform.Characteristic.StatusFault)
                .onGet(() => this.getStatusFault());
            this.valveSvcs.set(instance, svc);
        }
        this.rainDelaySvc = null;
        if (this.findValue(types_1.FC.SCHEDULE_PAUSE, 'active')) {
            const subtype = 'rain-delay';
            const label = `${this.device.friendlyName} Rain Delay`;
            const existingSvc = this.accessory.services.find((s) => s.subtype === subtype);
            this.rainDelaySvc = existingSvc ??
                this.accessory.addService(this.platform.Service.Switch, label, subtype);
            if (!existingSvc) {
                this.rainDelaySvc.setCharacteristic(this.platform.Characteristic.Name, label);
                this.rainDelaySvc.setCharacteristic(this.platform.Characteristic.ConfiguredName, label);
            }
            this.rainDelaySvc.getCharacteristic(this.platform.Characteristic.On)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getRainDelayActive();
            })
                .onSet((v) => { void this.setRainDelayActive(v); });
        }
        this.batterySvc = null;
        if (this.findValue(types_1.FC.BATTERY_LEVEL)) {
            this.batterySvc =
                this.accessory.getService(this.platform.Service.Battery) ??
                    this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);
            this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getBatteryLevel();
            });
            this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getStatusLowBattery();
            });
        }
    }
    isSpigotOn(instance) {
        const value = this.findValue(types_1.FC.TOGGLE, instance)?.value;
        return value === 'on' || value === true || value === 1;
    }
    getSpigotActive(instance) {
        return this.isSpigotOn(instance)
            ? this.platform.Characteristic.Active.ACTIVE
            : this.platform.Characteristic.Active.INACTIVE;
    }
    getSpigotInUse(instance) {
        return this.isSpigotOn(instance)
            ? this.platform.Characteristic.InUse.IN_USE
            : this.platform.Characteristic.InUse.NOT_IN_USE;
    }
    async setSpigotActive(instance, hkActive) {
        const on = hkActive === this.platform.Characteristic.Active.ACTIVE;
        const patches = [];
        if (on) {
            patches.push(this.buildPatch(types_1.FC.TIMER, this.getSelectedDuration(instance) / 60, instance));
        }
        patches.push(this.buildPatch(types_1.FC.TOGGLE, on ? 'on' : 'off', instance));
        this.setDeviceValues(patches);
    }
    getMaxDurationSeconds(instance) {
        const minutes = Number(this.findValue(types_1.FC.MAX_ON_TIME, instance)?.value);
        return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : 7200;
    }
    getInitialDurationSeconds(instance) {
        const context = this.accessory.context;
        const persisted = Number(context.waterTimerDurations?.[instance]);
        const minutes = Number(this.findValue(types_1.FC.TIMER, instance)?.value);
        const reported = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : null;
        const seconds = Number.isFinite(persisted) && persisted > 0 ? persisted : reported ?? 60;
        return Math.min(this.getMaxDurationSeconds(instance), Math.max(60, seconds));
    }
    getSelectedDuration(instance) {
        return this.selectedDurations.get(instance) ?? this.getInitialDurationSeconds(instance);
    }
    setSelectedDuration(instance, seconds) {
        const rounded = Math.round(seconds / 60) * 60;
        const selected = Math.min(this.getMaxDurationSeconds(instance), Math.max(60, rounded));
        this.selectedDurations.set(instance, selected);
        const context = this.accessory.context;
        context.waterTimerDurations = { ...context.waterTimerDurations, [instance]: selected };
        this.platform.api.updatePlatformAccessories([this.accessory]);
    }
    syncActiveTiming(instance) {
        if (!this.isSpigotOn(instance)) {
            this.activeStartedAt.delete(instance);
            this.activeDurations.delete(instance);
            return;
        }
        const timerMinutes = Number(this.findValue(types_1.FC.TIMER, instance)?.value);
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
    getRemainingDuration(instance) {
        this.syncActiveTiming(instance);
        if (!this.isSpigotOn(instance))
            return 0;
        const startedAt = this.activeStartedAt.get(instance) ?? Date.now();
        const duration = this.activeDurations.get(instance) ?? this.getSelectedDuration(instance);
        return Math.max(0, duration - Math.floor((Date.now() - startedAt) / 1000));
    }
    getRainDelayActive() {
        const reportedDuration = this.getReportedRainDelayDurationSeconds();
        if (this.platform.rainDelayDays === undefined && reportedDuration !== null) {
            this.rainDelayDurationSeconds = reportedDuration;
        }
        const value = this.findValue(types_1.FC.SCHEDULE_PAUSE, 'active')?.value;
        const reported = value === 'on' || value === true || value === 1;
        if (this.rainDelayTarget === null)
            return reported;
        const now = Date.now();
        if (now >= this.rainDelayConfirmAfter && reported === this.rainDelayTarget) {
            this.rainDelayTarget = null;
            return reported;
        }
        if (now < this.rainDelayTargetExpires)
            return this.rainDelayTarget;
        this.rainDelayTarget = null;
        return reported;
    }
    getReportedRainDelayDurationSeconds() {
        const value = this.findValue(types_1.FC.SCHEDULE_PAUSE, 'rain-delay')?.value;
        if (typeof value !== 'object' || value === null)
            return null;
        const wrapper = value['schedule-pause-time-array'];
        if (typeof wrapper !== 'object' || wrapper === null)
            return null;
        const entries = wrapper['schedulePauseTimeArray'];
        if (!Array.isArray(entries) || entries.length === 0)
            return null;
        const entry = entries[0];
        if (typeof entry !== 'object' || entry === null)
            return null;
        const rainDelay = entry;
        const startTime = Number(rainDelay['startTime']);
        const endTime = Number(rainDelay['endTime']);
        if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime)
            return null;
        return endTime - startTime;
    }
    async setRainDelayActive(on) {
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
            this.buildPatch(types_1.FC.SCHEDULE_PAUSE, {
                'schedule-pause-time-array': { schedulePauseTimeArray },
            }, 'rain-delay'),
            this.buildPatch(types_1.FC.SCHEDULE_PAUSE, on ? 'on' : 'off', 'active'),
        ]);
    }
    getBatteryLevel() {
        const level = Math.round(Number(this.findValue(types_1.FC.BATTERY_LEVEL)?.value));
        return Number.isFinite(level) ? Math.min(100, Math.max(0, level)) : 100;
    }
    getStatusLowBattery() {
        return this.getBatteryLevel() <= 20
            ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
            : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
    }
    pushCharacteristics() {
        for (const [instance, svc] of this.valveSvcs) {
            this.syncActiveTiming(instance);
            svc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
            if (this.offline) {
                svc.updateCharacteristic(this.platform.Characteristic.Active, this.noResponse);
                svc.updateCharacteristic(this.platform.Characteristic.InUse, this.noResponse);
                svc.updateCharacteristic(this.platform.Characteristic.RemainingDuration, this.noResponse);
                continue;
            }
            svc.updateCharacteristic(this.platform.Characteristic.Active, this.getSpigotActive(instance));
            svc.updateCharacteristic(this.platform.Characteristic.InUse, this.getSpigotInUse(instance));
            svc.updateCharacteristic(this.platform.Characteristic.SetDuration, this.getSelectedDuration(instance));
            svc.updateCharacteristic(this.platform.Characteristic.RemainingDuration, this.getRemainingDuration(instance));
        }
        if (this.rainDelaySvc) {
            if (this.offline) {
                this.rainDelaySvc.updateCharacteristic(this.platform.Characteristic.On, this.noResponse);
            }
            else {
                this.rainDelaySvc.updateCharacteristic(this.platform.Characteristic.On, this.getRainDelayActive());
            }
        }
        if (this.batterySvc) {
            if (this.offline) {
                this.batterySvc.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
                return;
            }
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
        }
    }
}
exports.WaterTimerAccessory = WaterTimerAccessory;
class DoorLockAccessory extends BaseHubspaceAccessory {
    setupServices() {
        this.lockSvc =
            this.accessory.getService(this.platform.Service.LockMechanism) ??
                this.accessory.addService(this.platform.Service.LockMechanism, this.device.friendlyName);
        this.lockSvc.getCharacteristic(this.platform.Characteristic.LockCurrentState)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getLockCurrentState();
        });
        this.lockSvc.getCharacteristic(this.platform.Characteristic.LockTargetState)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getLockTargetState();
        })
            .onSet((v) => { void this.setLockTargetState(v); });
        this.lockSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        this.lockSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(() => this.getStatusFault());
        this.batterySvc = null;
        if (this.findValue(types_1.FC.BATTERY_LEVEL)) {
            this.batterySvc =
                this.accessory.getService(this.platform.Service.Battery) ??
                    this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);
            this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getBatteryLevel();
            });
            this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getStatusLowBattery();
            });
        }
    }
    getLockCurrentState() {
        const { LockCurrentState } = this.platform.Characteristic;
        const v = this.findValue(types_1.FC.LOCK_CONTROL);
        if (this.isLockedValue(v?.value))
            return LockCurrentState.SECURED;
        if (this.isUnlockedValue(v?.value))
            return LockCurrentState.UNSECURED;
        return LockCurrentState.UNKNOWN;
    }
    getLockTargetState() {
        return this.getLockCurrentState() === this.platform.Characteristic.LockCurrentState.SECURED
            ? this.platform.Characteristic.LockTargetState.SECURED
            : this.platform.Characteristic.LockTargetState.UNSECURED;
    }
    async setLockTargetState(hkState) {
        const locked = hkState === this.platform.Characteristic.LockTargetState.SECURED;
        const command = locked ? 'locking' : 'unlocking';
        if (this.platform.debug) {
            this.log.info(`Lock target for "${this.device.friendlyName}": lock-control=${command}`);
        }
        this.setDeviceValues([this.buildPatch(types_1.FC.LOCK_CONTROL, command)]);
    }
    isLockedValue(value) {
        return value === 'locked' || value === 'lock' || value === 'secured' || value === true || value === 1;
    }
    isUnlockedValue(value) {
        return value === 'unlocked' || value === 'unlock' || value === 'unsecured' || value === false || value === 0;
    }
    getBatteryLevel() {
        const v = this.findValue(types_1.FC.BATTERY_LEVEL);
        if (v === undefined)
            return 100;
        const level = Math.round(Number(v.value));
        if (!Number.isFinite(level))
            return 100;
        return Math.min(100, Math.max(0, level));
    }
    getStatusLowBattery() {
        return this.getBatteryLevel() <= 20
            ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
            : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
    }
    pushCharacteristics() {
        this.lockSvc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
        if (this.offline) {
            this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockCurrentState, this.noResponse);
            this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockTargetState, this.noResponse);
            this.batterySvc?.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
            return;
        }
        this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockCurrentState, this.getLockCurrentState());
        this.lockSvc.updateCharacteristic(this.platform.Characteristic.LockTargetState, this.getLockTargetState());
        if (this.batterySvc) {
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
        }
    }
}
exports.DoorLockAccessory = DoorLockAccessory;
class WaterLeakSensorAccessory extends BaseHubspaceAccessory {
    availableOffline = false;
    setupServices() {
        this.leakSvc =
            this.accessory.getService(this.platform.Service.LeakSensor) ??
                this.accessory.addService(this.platform.Service.LeakSensor, this.device.friendlyName);
        this.leakSvc.getCharacteristic(this.platform.Characteristic.LeakDetected)
            .onGet(() => {
            if (this.offline)
                throw this.noResponse;
            return this.getLeakDetected();
        });
        this.leakSvc.addOptionalCharacteristic(this.platform.Characteristic.StatusFault);
        this.leakSvc.getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(() => this.getStatusFault());
        this.batterySvc = null;
        if (this.findValue(types_1.FC.BATTERY_LEVEL)) {
            this.batterySvc =
                this.accessory.getService(this.platform.Service.Battery) ??
                    this.accessory.addService(this.platform.Service.Battery, `${this.device.friendlyName} Battery`);
            this.batterySvc.getCharacteristic(this.platform.Characteristic.BatteryLevel)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getBatteryLevel();
            });
            this.batterySvc.getCharacteristic(this.platform.Characteristic.StatusLowBattery)
                .onGet(() => {
                if (this.offline)
                    throw this.noResponse;
                return this.getStatusLowBattery();
            });
        }
    }
    getLeakDetected() {
        const value = this.findValue(types_1.FC.WATER_DETECTED)?.value;
        const detected = value === true
            || value === 1
            || ['water-detected', 'detected', 'wet', 'leak', 'alarm', 'active', 'on']
                .includes(String(value ?? '').toLowerCase());
        return detected
            ? this.platform.Characteristic.LeakDetected.LEAK_DETECTED
            : this.platform.Characteristic.LeakDetected.LEAK_NOT_DETECTED;
    }
    getBatteryLevel() {
        const value = this.findValue(types_1.FC.BATTERY_LEVEL)?.value;
        const level = Math.round(Number(value));
        if (!Number.isFinite(level))
            return 100;
        return Math.min(100, Math.max(0, level));
    }
    getStatusLowBattery() {
        return this.getBatteryLevel() <= 20
            ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
            : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
    }
    pushCharacteristics() {
        this.leakSvc.updateCharacteristic(this.platform.Characteristic.StatusFault, this.getStatusFault());
        if (this.offline) {
            this.leakSvc.updateCharacteristic(this.platform.Characteristic.LeakDetected, this.noResponse);
            this.batterySvc?.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.noResponse);
            return;
        }
        this.leakSvc.updateCharacteristic(this.platform.Characteristic.LeakDetected, this.getLeakDetected());
        if (this.batterySvc) {
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.BatteryLevel, this.getBatteryLevel());
            this.batterySvc.updateCharacteristic(this.platform.Characteristic.StatusLowBattery, this.getStatusLowBattery());
        }
    }
}
exports.WaterLeakSensorAccessory = WaterLeakSensorAccessory;
function createAccessory(platform, pAccessory, device) {
    const cls = device.deviceClass.toLowerCase();
    if (cls === 'light') {
        return new LightAccessory(platform, pAccessory, device);
    }
    if (cls === 'fan' || cls === 'ceiling-fan') {
        return new FanAccessory(platform, pAccessory, device);
    }
    if (cls === 'outlet' || cls === 'switch' || cls === 'plug' || cls === 'power-outlet') {
        const multiOutlets = device.values.filter(v => v.functionClass === types_1.FC.TOGGLE && /^outlet-\d+$/.test(v.functionInstance ?? ''));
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
    platform.log.warn(`Unsupported deviceClass "${device.deviceClass}" for "${device.friendlyName}" — skipping.`);
    return null;
}
//# sourceMappingURL=accessory.js.map