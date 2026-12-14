"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FC = exports.SUPPORTED_DEVICE_CLASSES = exports.PLATFORM_NAME = exports.PLUGIN_NAME = void 0;
exports.PLUGIN_NAME = 'homebridge-hubspace-platform';
exports.PLATFORM_NAME = 'HubspacePlatform';
exports.SUPPORTED_DEVICE_CLASSES = new Set([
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
exports.FC = {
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
};
//# sourceMappingURL=types.js.map