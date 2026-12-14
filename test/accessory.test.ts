import {
  DoorLockAccessory,
  LightAccessory,
  FanAccessory,
  MultiOutletAccessory,
  OutletAccessory,
  PortableAcAccessory,
  LandscapeTransformerAccessory,
  WaterLeakSensorAccessory,
  WaterTimerAccessory,
} from '../src/accessory';
import { DeviceStateValue, FC } from '../src/types';

// ── Mock helpers ──────────────────────────────────────────────────────────────

function makeCharMock() {
  const c: Record<string, jest.Mock> = {};
  c['onGet'] = jest.fn(() => c);
  c['onSet'] = jest.fn(() => c);
  c['setProps'] = jest.fn(() => c);
  c['updateValue'] = jest.fn(() => c);
  return c;
}

function makeSvcMock() {
  const char = makeCharMock();
  return {
    getCharacteristic: jest.fn(() => char),
    addOptionalCharacteristic: jest.fn(),
    setCharacteristic: jest.fn().mockReturnThis(),
    updateCharacteristic: jest.fn(),
    setPrimaryService: jest.fn(),
    _char: char,
  };
}

// These objects are the same references stored in platform.Characteristic —
// use them in assertions so they match what the code passes to updateCharacteristic.
const Active = { ACTIVE: 1, INACTIVE: 0 };
const StatusFault = { NO_FAULT: 0, GENERAL_FAULT: 1 };
const CurrentHeaterCoolerState = { INACTIVE: 0, IDLE: 1, HEATING: 2, COOLING: 3 };
const TargetHeaterCoolerState = { AUTO: 0, HEAT: 1, COOL: 2 };
const LockCurrentState = { UNSECURED: 0, SECURED: 1, JAMMED: 2, UNKNOWN: 3 };
const LockTargetState = { UNSECURED: 0, SECURED: 1 };
const StatusLowBattery = { BATTERY_LEVEL_NORMAL: 0, BATTERY_LEVEL_LOW: 1 };
const LeakDetected = { LEAK_NOT_DETECTED: 0, LEAK_DETECTED: 1 };
const InUse = { NOT_IN_USE: 0, IN_USE: 1 };
const ValveType = { GENERIC_VALVE: 0, IRRIGATION: 1, SHOWER_HEAD: 2, WATER_FAUCET: 3 };

function makePlatform(opts: {
  exposeStatusFault?: boolean;
  exposeEffectSwitches?: boolean;
  verbose?: boolean;
  rainDelayDays?: number;
} = {}) {
  const svc = makeSvcMock();
  return {
    log: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
    debug: false,
    verbose: opts.verbose ?? false,
    exposeStatusFault: opts.exposeStatusFault ?? false,
    exposeEffectSwitches: opts.exposeEffectSwitches ?? false,
    invertOutletStatus: false,
    rainDelayDays: opts.rainDelayDays,
    api: {
      updatePlatformAccessories: jest.fn(),
      hap: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        HapStatusError: class HapStatusError extends Error { constructor(public hapStatus: number) { super(); } },
        HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
      },
    },
    client: { setDeviceState: jest.fn().mockResolvedValue(undefined) },
    scheduleQuickPoll: jest.fn(),
    Service: {
      Fanv2: 'Fanv2',
      Lightbulb: 'Lightbulb',
      Outlet: 'Outlet',
      Switch: 'Switch',
      HeaterCooler: 'HeaterCooler',
      LockMechanism: 'LockMechanism',
      Battery: 'Battery',
      LeakSensor: 'LeakSensor',
      Valve: 'Valve',
      AccessoryInformation: 'AccessoryInformation',
    },
    Characteristic: {
      Active,
      On: 'On',
      RotationSpeed: 'RotationSpeed',
      Brightness: 'Brightness',
      ColorTemperature: 'ColorTemperature',
      Hue: 'Hue',
      Saturation: 'Saturation',
      StatusFault,
      OutletInUse: 'OutletInUse',
      CurrentHeaterCoolerState,
      TargetHeaterCoolerState,
      LockCurrentState,
      LockTargetState,
      BatteryLevel: 'BatteryLevel',
      StatusLowBattery,
      LeakDetected,
      InUse,
      ValveType,
      SetDuration: 'SetDuration',
      RemainingDuration: 'RemainingDuration',
      ConfiguredName: 'ConfiguredName',
      CurrentTemperature: 'CurrentTemperature',
      CoolingThresholdTemperature: 'CoolingThresholdTemperature',
      Manufacturer: 'Manufacturer',
      Model: 'Model',
      SerialNumber: 'SerialNumber',
      Name: 'Name',
    },
    _svc: svc,
  };
}

function makeAccessoryMock(platform: ReturnType<typeof makePlatform>) {
  return {
    context: {},
    services: [] as { subtype?: string }[],
    getService: jest.fn(() => platform._svc),
    addService: jest.fn(() => platform._svc),
  };
}

function makeMultiServiceAccessoryMock(platform: ReturnType<typeof makePlatform>) {
  const accessory = {
    context: {},
    services: [] as Array<ReturnType<typeof makeSvcMock> & { subtype?: string }>,
    getService: jest.fn((service: string) => service === platform.Service.AccessoryInformation ? makeSvcMock() : undefined),
    addService: jest.fn((service: string, _name?: string, subtype?: string) => {
      const svc = Object.assign(makeSvcMock(), { subtype });
      if (service !== platform.Service.AccessoryInformation) {
        accessory.services.push(svc);
      }
      return svc;
    }),
    removeService: jest.fn((svc: ReturnType<typeof makeSvcMock> & { subtype?: string }) => {
      const index = accessory.services.indexOf(svc);
      if (index >= 0) accessory.services.splice(index, 1);
    }),
  };
  return accessory;
}

function sv(
  functionClass: string,
  value: DeviceStateValue['value'],
  functionInstance?: string,
): DeviceStateValue {
  return { functionClass, functionInstance, value } as DeviceStateValue;
}

function makeFanDevice(
  values: DeviceStateValue[],
  colorTempCategories?: Record<string, Array<string | number>>,
  fanSpeedCategories?: Record<string, string[]>,
) {
  return {
    id: 'fan-1', allIds: ['fan-1'], typeId: 'metadevice.device',
    friendlyName: 'Ceiling Fan', deviceClass: 'ceiling-fan',
    manufacturerName: 'Hampton Bay', model: 'test-model', values, colorTempCategories, fanSpeedCategories,
  };
}

function makeLightDevice(
  values: DeviceStateValue[],
  colorTempCategories?: Record<string, Array<string | number>>,
  semanticFunctions?: Array<Record<string, unknown>>,
) {
  return {
    id: 'light-1', allIds: ['light-1'], typeId: 'metadevice.device',
    friendlyName: 'Ceiling Light', deviceClass: 'light',
    manufacturerName: 'Hubspace', model: 'test-model', values, colorTempCategories, semanticFunctions,
  };
}

function treeValues(overrides: { power?: string; brightness?: string; effect?: string } = {}): DeviceStateValue[] {
  return [
    sv(FC.POWER, overrides.power ?? 'on'),
    sv(FC.BRIGHTNESS_PRESETS, overrides.brightness ?? 'high'),
    sv(FC.COLOR_MODE, 'sequence'),
    sv(FC.COLOR_SEQUENCE, overrides.effect ?? 'steady-warm-white-mcu', 'preset'),
  ];
}

function treeEffectDefinition(names: string[]) {
  return [{
    functionClass: FC.COLOR_SEQUENCE,
    functionInstance: 'preset',
    type: 'category',
    values: names.map(name => ({ name })),
  }];
}

function makeOutletDevice(values: DeviceStateValue[]) {
  return {
    id: 'outlet-1', allIds: ['outlet-1'], typeId: 'metadevice.device',
    friendlyName: 'Smart Outlet', deviceClass: 'outlet',
    manufacturerName: 'Defiant', model: 'test-model', values,
  };
}

function makePowerOutletDevice(values: DeviceStateValue[]) {
  return {
    id: 'power-outlet-1', allIds: ['power-outlet-1'], typeId: 'metadevice.device',
    friendlyName: 'Surge wall tap', deviceClass: 'power-outlet',
    manufacturerName: 'Commercial Electric', model: 'LA-12A-C', values,
  };
}

// ── FanAccessory ──────────────────────────────────────────────────────────────

describe('FanAccessory', () => {
  describe('fan power (Active)', () => {
    it.each([
      ['on', Active.ACTIVE],
      ['off', Active.INACTIVE],
    ])('power "%s" → Active %i', (value, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, value, 'fan-power')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(Active, expected);
    });

    it('treats boolean true as ACTIVE', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, true, 'fan-power')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(Active, Active.ACTIVE);
    });

    it('treats numeric 1 as ACTIVE', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 1, 'fan-power')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(Active, Active.ACTIVE);
    });
  });

  describe('fan speed (RotationSpeed)', () => {
    it.each([
      ['fan-speed-025', 25],
      ['fan-speed-050', 50],
      ['fan-speed-075', 75],
      ['fan-speed-100', 100],
    ])('%s → %i%%', (raw, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power'), sv(FC.FAN_SPEED, raw, 'fan-speed')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', expected);
    });

    it('keeps the remembered speed visible when the fan is inactive', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'off', 'fan-power'), sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', 50);
    });

    it('updates correctly when state changes', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power'), sv(FC.FAN_SPEED, 'fan-speed-025', 'fan-speed')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState([sv(FC.POWER, 'on', 'fan-power'), sv(FC.FAN_SPEED, 'fan-speed-100', 'fan-speed')]);

      expect(platform._svc.updateCharacteristic).toHaveBeenLastCalledWith('RotationSpeed', 100);
    });

    it('uses advertised semantic values for a 9-speed fan', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const allowed = [
        'fan-speed-9-100', 'fan-speed-9-090', 'fan-speed-9-080',
        'fan-speed-9-070', 'fan-speed-9-060', 'fan-speed-9-050',
        'fan-speed-9-040', 'fan-speed-9-030', 'fan-speed-9-020',
        'fan-speed-000',
      ];
      const device = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-9-050', 'fan-speed'),
      ], undefined, { 'fan-speed': allowed });
      new FanAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      expect(platform._svc._char.setProps).toHaveBeenCalledWith({
        minValue: 0,
        maxValue: 100,
        minStep: 10,
      });

      onSetFanSpeed(55);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith(
        'fan-1',
        [expect.objectContaining({
          functionClass: FC.FAN_SPEED,
          functionInstance: 'fan-speed',
          value: 'fan-speed-9-050',
        })],
      );
    });

  });

  describe('light kit color temperature', () => {
    it('pushes K-suffixed color temperature values to the fan light service', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.POWER, 'on', 'light-power'),
        sv(FC.COLOR_TEMP, '4000K'),
      ]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('ColorTemperature', 250);
    });

    it('writes color temperature changes for fan light kits', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.POWER, 'on', 'light-power'),
        sv(FC.COLOR_TEMP, '4000K'),
      ]);
      new FanAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls.at(-1)[0];

      onSetColorTemperature(222);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '4505K' }),
      ]);
    });

    it('snaps fan light color temperature to the nearest semantic category', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.POWER, 'on', 'light-power'),
        sv(FC.COLOR_TEMP, '3000K'),
      ], {
        undefined: ['6500K', '5000K', '4000K', '3500K', '3000K', '2700K'],
      });
      new FanAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls.at(-1)[0];

      onSetColorTemperature(172);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '6500K' }),
      ]);
    });

    it('turns the light kit on when changing color temperature while off', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.POWER, 'off', 'light-power'),
        sv(FC.COLOR_TEMP, '4000K'),
      ]);
      new FanAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls.at(-1)[0];

      onSetColorTemperature(222);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '4505K' }),
        expect.objectContaining({ functionClass: FC.POWER, functionInstance: 'light-power', value: 'on' }),
      ]);
    });
  });

  describe('write-queue coalescing', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    function setup(values: DeviceStateValue[]) {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice(values);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);
      const onSetActive: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[0][0];
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];
      return { platform, fanAcc, onSetActive, onSetFanSpeed };
    }

    it('turns on without replacing the stored speed with HomeKit synthetic 100%', async () => {
      const { platform, onSetActive, onSetFanSpeed } = setup([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetActive(Active.ACTIVE);
      onSetFanSpeed(100);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-050' }),
      ]);
      // Suppression branch must immediately snap tile to stored speed (not 0 or 100)
      const updateCalls = (platform._svc.updateCharacteristic as jest.Mock).mock.calls;
      const firstSpeedUpdate = updateCalls.find(([c]) => c === 'RotationSpeed');
      expect(firstSpeedUpdate).toEqual(['RotationSpeed', 50]);
    });

    it('restores the stored fan speed when powering back on', async () => {
      const { platform, onSetActive } = setup([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-050' }),
      ]);
    });

    it('uses the remembered user speed when Hubspace reports 100% while off', async () => {
      const { platform, fanAcc, onSetActive, onSetFanSpeed } = setup([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetFanSpeed(50);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      (platform.client.setDeviceState as jest.Mock).mockClear();

      fanAcc.updateState([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-100', 'fan-speed'),
      ]);

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-050' }),
      ]);
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', 50);
    });

    it('restores the remembered fan speed after a Homebridge restart', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const activeDevice = makeFanDevice([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-025', 'fan-speed'),
      ]);
      new FanAccessory(platform as any, acc as any, activeDevice as any);
      expect(acc.context).toEqual({ rememberedFanSpeed: 'fan-speed-025' });

      const restartedPlatform = makePlatform();
      const restartedAcc = makeAccessoryMock(restartedPlatform);
      restartedAcc.context = { ...acc.context };
      const inactiveDevice = makeFanDevice([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-100', 'fan-speed'),
      ]);
      new FanAccessory(restartedPlatform as any, restartedAcc as any, inactiveDevice as any);
      const onSetActive: (v: number) => void =
        (restartedPlatform._svc._char.onSet as jest.Mock).mock.calls[0][0];

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      const [, patches] = (restartedPlatform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-025' }),
      ]);
    });

    it('does not let an inactive synthetic 100% write replace the remembered speed', async () => {
      const { platform, fanAcc, onSetActive, onSetFanSpeed } = setup([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetFanSpeed(50);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      (platform.client.setDeviceState as jest.Mock).mockClear();

      fanAcc.updateState([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetFanSpeed(100);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).not.toHaveBeenCalled();

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-050' }),
      ]);
    });

    it('sends a delayed speed restore after powering on', async () => {
      const { platform, onSetActive } = setup([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);

      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(2);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[1];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-050' }),
      ]);
    });

    it('still allows an explicit speed change to 100% while already on', async () => {
      const { platform, onSetFanSpeed } = setup([
        sv(FC.POWER, 'on', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);

      onSetFanSpeed(100);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-100' }),
      ]);
    });

    it('serializes writes that arrive while a PUT is in flight', async () => {
      const { platform, onSetActive, onSetFanSpeed } = setup([
        sv(FC.POWER, 'off', 'fan-power'),
        sv(FC.FAN_SPEED, 'fan-speed-050', 'fan-speed'),
      ]);
      let resolveFirst: () => void;
      const firstPut = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      (platform.client.setDeviceState as jest.Mock)
        .mockReturnValueOnce(firstPut)
        .mockResolvedValue(undefined);

      onSetActive(Active.ACTIVE);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);

      onSetFanSpeed(75);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);

      resolveFirst!();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(2);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[1];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-075' }),
      ]);
    });
  });

  describe('comfort breeze', () => {
    function makeCompanionMock(platform: ReturnType<typeof makePlatform>) {
      const svc = makeSvcMock();
      return {
        getService: jest.fn(() => svc),
        addService: jest.fn(() => svc),
        _svc: svc,
      };
    }

    it('pushes true to companion when enabled', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const cbAcc = makeCompanionMock(platform);
      const device = makeFanDevice([sv(FC.TOGGLE, 'enabled', 'comfort-breeze')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);
      fanAcc.setupComfortBreezeCompanion(cbAcc as any);

      fanAcc.updateState(device.values);

      expect(cbAcc._svc.updateCharacteristic).toHaveBeenCalledWith('On', true);
    });

    it('pushes false to companion when disabled', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const cbAcc = makeCompanionMock(platform);
      const device = makeFanDevice([sv(FC.TOGGLE, 'disabled', 'comfort-breeze')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);
      fanAcc.setupComfortBreezeCompanion(cbAcc as any);

      fanAcc.updateState(device.values);

      expect(cbAcc._svc.updateCharacteristic).toHaveBeenCalledWith('On', false);
    });

    it('does not add comfort breeze service to main accessory', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.TOGGLE, 'enabled', 'comfort-breeze')]);
      new FanAccessory(platform as any, acc as any, device as any);

      const addedServiceNames = (acc.addService.mock.calls as any[]).map((c) => c[1]);
      expect(addedServiceNames).not.toContain('Comfort Breeze');
    });

    it('hasComfortBreeze returns true when capability present', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.TOGGLE, 'enabled', 'comfort-breeze')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);
      expect(fanAcc.hasComfortBreeze()).toBe(true);
    });

    it('hasComfortBreeze returns false when capability absent', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power')]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);
      expect(fanAcc.hasComfortBreeze()).toBe(false);
    });
  });

  describe('StatusFault (exposeStatusFault)', () => {
    it('pushes NO_FAULT when available is true and exposeStatusFault is enabled', () => {
      const platform = makePlatform({ exposeStatusFault: true });
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power'), sv(FC.AVAILABLE, true)]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.NO_FAULT,
      );
    });

    it('pushes GENERAL_FAULT when available is false and exposeStatusFault is enabled', () => {
      const platform = makePlatform({ exposeStatusFault: true });
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power'), sv(FC.AVAILABLE, false)]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT,
      );
    });

    it('does not push StatusFault when exposeStatusFault is disabled', () => {
      const platform = makePlatform({ exposeStatusFault: false });
      const acc = makeAccessoryMock(platform);
      const device = makeFanDevice([sv(FC.POWER, 'on', 'fan-power'), sv(FC.AVAILABLE, false)]);
      const fanAcc = new FanAccessory(platform as any, acc as any, device as any);

      fanAcc.updateState(device.values);

      const calls = (platform._svc.updateCharacteristic.mock.calls as any[]);
      expect(calls.some(c => c[0] === StatusFault)).toBe(false);
    });
  });
});

// ── LightAccessory ────────────────────────────────────────────────────────────

describe('LightAccessory', () => {
  describe('power', () => {
    it.each([
      ['on', true],
      ['off', false],
      ['true', true],
      [true, true],
      [1, true],
      [false, false],
      [0, false],
    ])('power %j → %s', (value, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, value as any)]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('On', expected);
    });
  });

  describe('brightness', () => {
    it('pushes brightness value', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, 'on'), sv(FC.BRIGHTNESS, 75)]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('Brightness', 75);
    });

    it('rounds fractional brightness', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.BRIGHTNESS, 74.6)]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('Brightness', 75);
    });

    it.each([
      ['low', 33],
      ['medium', 66],
      ['high', 100],
    ])('maps the %s preset to %i percent', (preset, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice(treeValues({ brightness: preset }));
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('Brightness', expected);
    });

    it('writes the matching preset and turns the tree on', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice(treeValues({ power: 'off', brightness: 'low' }));
      new LightAccessory(platform as any, acc as any, device as any);
      const onSetBrightness = (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetBrightness(75);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', [
        expect.objectContaining({ functionClass: FC.BRIGHTNESS_PRESETS, value: 'high' }),
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
      ]);
    });

    it('turns a preset-only light off at zero percent', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(treeValues()) as any);
      const onSetBrightness = (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetBrightness(0);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith(
        'light-1',
        [expect.objectContaining({ functionClass: FC.POWER, value: 'off' })],
      );
    });
  });

  describe('light effects', () => {
    it('keeps effect switches hidden by default', () => {
      const platform = makePlatform();
      const acc = makeMultiServiceAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(treeValues()) as any);

      expect(acc.services.filter(service => service.subtype?.startsWith('effect-'))).toHaveLength(0);
    });

    it('uses the effects advertised by the device when enabled', () => {
      const platform = makePlatform({ exposeEffectSwitches: true });
      const acc = makeMultiServiceAccessoryMock(platform);
      const definitions = treeEffectDefinition([
        'candy-cane-mcu',
        'demo-mcu',
        'twinkle-warm-white-mcu',
      ]);
      new LightAccessory(platform as any, acc as any, makeLightDevice(treeValues(), undefined, definitions) as any);

      expect(acc.services.map(service => service.subtype).filter(Boolean)).toEqual([
        'effect-twinkle-warm-white-mcu',
        'effect-candy-cane-mcu',
      ]);
    });

    it('writes an effect, sequence mode, and power when selected while off', async () => {
      jest.useFakeTimers();
      const platform = makePlatform({ exposeEffectSwitches: true });
      const acc = makeMultiServiceAccessoryMock(platform);
      const definitions = treeEffectDefinition(['twinkle-warm-white-mcu']);
      new LightAccessory(
        platform as any,
        acc as any,
        makeLightDevice(treeValues({ power: 'off' }), undefined, definitions) as any,
      );
      const effect = acc.services.find(service => service.subtype === 'effect-twinkle-warm-white-mcu')!;
      const onSet = (effect._char.onSet as jest.Mock).mock.calls[0][0];

      onSet(true);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.COLOR_SEQUENCE, value: 'twinkle-warm-white-mcu' }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'sequence' }),
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
      ]));
    });
  });

  describe('accessory information', () => {
    it('keeps normal comma-containing models and shortens oversized SKU lists', () => {
      const platform = makePlatform();
      const normalAcc = makeMultiServiceAccessoryMock(platform);
      new LightAccessory(platform as any, normalAcc as any, {
        ...makeLightDevice([sv(FC.POWER, 'on')]),
        model: 'Model A, Revision 2',
      } as any);
      const normalInfo = (normalAcc.getService as jest.Mock).mock.results[0].value;
      expect(normalInfo.setCharacteristic).toHaveBeenCalledWith('Model', 'Model A, Revision 2');

      const longAcc = makeMultiServiceAccessoryMock(platform);
      const skuList = Array.from({ length: 9 }, (_, index) => `26LE310${13 + index}`).join(', ');
      new LightAccessory(platform as any, longAcc as any, {
        ...makeLightDevice([sv(FC.POWER, 'on')]),
        model: skuList,
      } as any);
      const longInfo = (longAcc.getService as jest.Mock).mock.results[0].value;
      expect(longInfo.setCharacteristic).toHaveBeenCalledWith('Model', '26LE31013');
    });

    it('caps HomeKit information fields at 64 characters', () => {
      const platform = makePlatform();
      const acc = makeMultiServiceAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, {
        ...makeLightDevice([sv(FC.POWER, 'on')]),
        manufacturerName: 'H'.repeat(80),
        friendlyName: 'N'.repeat(80),
      } as any);
      const info = (acc.getService as jest.Mock).mock.results[0].value;

      expect(info.setCharacteristic).toHaveBeenCalledWith('Manufacturer', 'H'.repeat(64));
      expect(info.setCharacteristic).toHaveBeenCalledWith('Name', 'N'.repeat(64));
    });
  });

  describe('color temperature', () => {
    it('parses K-suffixed Hubspace color-temperature values', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.COLOR_TEMP, '4000K')]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('ColorTemperature', 250);
    });

    it('preserves K-suffixed color-temperature format when writing', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.COLOR_TEMP, '4000K')]);
      new LightAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetColorTemperature(222);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '4505K' }),
      ]);
    });

    it('snaps color-temperature writes to device semantic category values', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.COLOR_TEMP, '3000K')], {
        undefined: ['6500K', '5000K', '4000K', '3500K', '3000K', '2700K'],
      });
      new LightAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetColorTemperature(172);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '6500K' }),
      ]);
    });

    it('retries rejected K-suffixed color-temperature writes with the nearest semantic category', async () => {
      jest.useFakeTimers();
      const semanticError =
        'Semantic value definitions not found. Function: SemanticFunctionDto(functionClass=color-temperature, ' +
        'values=[SemanticValueDefinitionDto(name=6500K), SemanticValueDefinitionDto(name=5000K), ' +
        'SemanticValueDefinitionDto(name=4000K), SemanticValueDefinitionDto(name=3500K), ' +
        'SemanticValueDefinitionDto(name=3000K), SemanticValueDefinitionDto(name=2700K)]), ' +
        'state value: SemanticValueUpdateDto(functionClass=color-temperature, value=5814K)';
      const platform = makePlatform();
      platform.client.setDeviceState = jest.fn()
        .mockRejectedValueOnce({ isAxiosError: true, response: { status: 400, data: { error: semanticError } } })
        .mockResolvedValueOnce(undefined);
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.COLOR_TEMP, '4000K')]);
      new LightAccessory(platform as any, acc as any, device as any);
      const onSetColorTemperature: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetColorTemperature(172);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(2);
      expect(platform.client.setDeviceState).toHaveBeenNthCalledWith(
        1,
        'light-1',
        [expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '5814K' })],
      );
      expect(platform.client.setDeviceState).toHaveBeenNthCalledWith(
        2,
        'light-1',
        [expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: '6500K' })],
      );
      expect(platform.log.error).not.toHaveBeenCalled();
    });
  });

  describe('RGB and dedicated white modes', () => {
    const colorLightValues = (includeWhite = true): DeviceStateValue[] => [
      sv(FC.POWER, 'on'),
      sv(FC.BRIGHTNESS, 100),
      ...(includeWhite ? [sv(FC.COLOR_TEMP, 4000)] : []),
      sv(FC.COLOR_RGB, { 'color-rgb': { r: 255, g: 0, b: 0 } }),
      sv(FC.COLOR_MODE, 'color'),
    ];

    async function selectColor(
      platform: ReturnType<typeof makePlatform>,
      saturation: number,
      hue = 30,
    ): Promise<void> {
      const hueSet = (platform._svc._char.onSet as jest.Mock).mock.calls
        .find((call, index) => index >= 3 && typeof call[0] === 'function')?.[0];
      const saturationSet = (platform._svc._char.onSet as jest.Mock).mock.calls
        .find((call, index) => index >= 4 && typeof call[0] === 'function')?.[0];
      hueSet(hue);
      saturationSet(saturation);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
    }

    it('uses the dedicated white mode for a neutral HomeKit color', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 0);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', [
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'white' }),
      ]);
      const patches = (platform.client.setDeviceState as jest.Mock).mock.calls[0][1];
      expect(patches.some((patch: DeviceStateValue) => patch.functionClass === FC.COLOR_RGB)).toBe(false);
    });

    it('continues using RGB for colors with saturation', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      platform.debug = true;
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 20);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.COLOR_RGB }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'color' }),
      ]));
      expect(platform.log.info).toHaveBeenCalledWith(
        '[Device] HomeKit color selection for "Ceiling Light" ' +
        '[default]: hue=30, saturation=20, brightness=100, route=rgb',
      );
    });

    it('uses the dedicated white temperature for the Siri warm-white selection', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      platform.debug = true;
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 33, 31);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', [
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: 2825 }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'white' }),
      ]);
      const patches = (platform.client.setDeviceState as jest.Mock).mock.calls[0][1];
      expect(patches.some((patch: DeviceStateValue) => patch.functionClass === FC.COLOR_RGB)).toBe(false);
      expect(platform.log.info).toHaveBeenCalledWith(
        '[Device] HomeKit color selection for "Ceiling Light" ' +
        '[default]: hue=31, saturation=33, brightness=100, route=warm-white',
      );
    });

    it('keeps nearby pastel colors outside the Siri warm-white range on RGB', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 40, 31);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.COLOR_RGB }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'color' }),
      ]));
    });

    it('uses the dedicated white temperature for the Siri cool-white selection', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      platform.debug = true;
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 17, 208);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', [
        expect.objectContaining({ functionClass: FC.COLOR_TEMP, value: 6200 }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'white' }),
      ]);
      const patches = (platform.client.setDeviceState as jest.Mock).mock.calls[0][1];
      expect(patches.some((patch: DeviceStateValue) => patch.functionClass === FC.COLOR_RGB)).toBe(false);
      expect(platform.log.info).toHaveBeenCalledWith(
        '[Device] HomeKit color selection for "Ceiling Light" ' +
        '[default]: hue=208, saturation=17, brightness=100, route=cool-white',
      );
    });

    it('keeps nearby pale blue colors outside the Siri cool-white range on RGB', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues()) as any);

      await selectColor(platform, 25, 208);
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.COLOR_RGB }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'color' }),
      ]));
    });

    it('keeps neutral selections on RGB-only bulbs in RGB mode', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      new LightAccessory(platform as any, acc as any, makeLightDevice(colorLightValues(false)) as any);

      const hueSet = (platform._svc._char.onSet as jest.Mock).mock.calls[2][0];
      const saturationSet = (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];
      hueSet(30);
      saturationSet(0);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith('light-1', expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.COLOR_RGB }),
        expect.objectContaining({ functionClass: FC.COLOR_MODE, value: 'color' }),
      ]));
    });
  });

  describe('state updates', () => {
    it('reflects new power value on updateState', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, 'off')]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState([sv(FC.POWER, 'on')]);

      expect(platform._svc.updateCharacteristic).toHaveBeenLastCalledWith('On', true);
    });

    it('redacts private fields while preserving Wi-Fi health in verbose state logs', () => {
      const platform = makePlatform({ verbose: true });
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, 'off')]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState([
        sv(FC.POWER, 'on', 'light-power'),
        sv('geo-coordinates', { 'geo-coordinates': { latitude: '39.1', longitude: '-77.2' } }, 'system-device-location'),
        sv('wifi-ssid', 'My Network'),
        sv('wifi-mac-address', '112233445566'),
        sv('wifi-rssi', -64),
        sv('wifi-steady-state', 'connected'),
        sv('wifi-setup-state', 'connected'),
        sv('ble-mac-address', 'aabbccddeeff'),
      ]);

      const logLine = (platform.log.info as jest.Mock).mock.calls
        .map(([message]) => String(message))
        .find(message => message.includes('State for "Ceiling Light"'));

      expect(logLine).toContain('geo-coordinates[system-device-location]=<redacted>');
      expect(logLine).toContain('wifi-ssid[undefined]=<redacted>');
      expect(logLine).toContain('wifi-mac-address[undefined]=<redacted>');
      expect(logLine).toContain('wifi-rssi[undefined]=-64');
      expect(logLine).toContain('wifi-steady-state[undefined]=connected');
      expect(logLine).toContain('wifi-setup-state[undefined]=connected');
      expect(logLine).toContain('ble-mac-address[undefined]=<redacted>');
      expect(logLine).toContain('power[light-power]=on');
      expect(logLine).not.toContain('39.1');
      expect(logLine).not.toContain('My Network');
      expect(logLine).not.toContain('112233445566');
      expect(logLine).not.toContain('aabbccddeeff');
    });
  });

  describe('multi-endpoint lights', () => {
    it('creates separate light services for main and trim instances', () => {
      const platform = makePlatform();
      const acc = makeMultiServiceAccessoryMock(platform);
      const device = makeLightDevice([
        sv(FC.POWER, 'off', 'global'),
        sv(FC.BRIGHTNESS, 80, 'global'),
        sv(FC.POWER, 'on', 'main'),
        sv(FC.BRIGHTNESS, 80, 'main'),
        sv(FC.COLOR_TEMP, 3300, 'main'),
        sv(FC.POWER, 'off', 'trim'),
        sv(FC.BRIGHTNESS, 100, 'trim'),
        sv(FC.COLOR_RGB, { 'color-rgb': { r: 204, g: 219, b: 255 } }, 'trim'),
      ]);

      new LightAccessory(platform as any, acc as any, device as any);

      expect(acc.addService).toHaveBeenCalledWith('Lightbulb', 'Ceiling Light Main', 'main');
      expect(acc.addService).toHaveBeenCalledWith('Lightbulb', 'Ceiling Light Trim', 'trim');
      expect(acc.services).toHaveLength(2);
    });

    it('logs detected split-light endpoints when debug is enabled', () => {
      const platform = makePlatform();
      platform.debug = true;
      const acc = makeMultiServiceAccessoryMock(platform);
      const device = makeLightDevice([
        sv(FC.POWER, 'on', 'main'),
        sv(FC.POWER, 'off', 'trim'),
      ]);

      new LightAccessory(platform as any, acc as any, device as any);

      expect(platform.log.info).toHaveBeenCalledWith(
        '[Device] Registered split light "Ceiling Light" with endpoints: main, trim',
      );
    });

    it('writes power changes to the selected light instance', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeMultiServiceAccessoryMock(platform);
      const device = makeLightDevice([
        sv(FC.POWER, 'on', 'main'),
        sv(FC.POWER, 'off', 'trim'),
      ]);
      new LightAccessory(platform as any, acc as any, device as any);
      const trimSvc = acc.services.find(s => s.subtype === 'trim')!;
      const onSetPower: (v: boolean) => void =
        (trimSvc._char.onSet as jest.Mock).mock.calls[0][0];

      onSetPower(true);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith(
        'light-1',
        [expect.objectContaining({ functionClass: FC.POWER, functionInstance: 'trim', value: 'on' })],
      );
    });

    it('writes color temperature and color mode to the main instance', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeMultiServiceAccessoryMock(platform);
      const device = makeLightDevice([
        sv(FC.POWER, 'on', 'main'),
        sv(FC.COLOR_MODE, 'white', 'main'),
        sv(FC.COLOR_TEMP, 3300, 'main'),
        sv(FC.POWER, 'off', 'trim'),
        sv(FC.COLOR_MODE, 'color', 'trim'),
        sv(FC.COLOR_RGB, { 'color-rgb': { r: 204, g: 219, b: 255 } }, 'trim'),
      ]);
      new LightAccessory(platform as any, acc as any, device as any);
      const mainSvc = acc.services.find(s => s.subtype === 'main')!;
      const onSetColorTemperature: (v: number) => void =
        (mainSvc._char.onSet as jest.Mock).mock.calls[1][0];

      onSetColorTemperature(303);
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      jest.useRealTimers();

      expect(platform.client.setDeviceState).toHaveBeenCalledWith(
        'light-1',
        [
          expect.objectContaining({ functionClass: FC.COLOR_TEMP, functionInstance: 'main', value: 3300 }),
          expect.objectContaining({ functionClass: FC.COLOR_MODE, functionInstance: 'main', value: 'white' }),
        ],
      );
    });
  });

  describe('StatusFault (exposeStatusFault)', () => {
    it('pushes GENERAL_FAULT when available is false and exposeStatusFault is enabled', () => {
      const platform = makePlatform({ exposeStatusFault: true });
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, 'on'), sv(FC.AVAILABLE, false)]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT,
      );
    });

    it('does not push StatusFault when exposeStatusFault is disabled', () => {
      const platform = makePlatform({ exposeStatusFault: false });
      const acc = makeAccessoryMock(platform);
      const device = makeLightDevice([sv(FC.POWER, 'on'), sv(FC.AVAILABLE, false)]);
      const lightAcc = new LightAccessory(platform as any, acc as any, device as any);

      lightAcc.updateState(device.values);

      const calls = (platform._svc.updateCharacteristic.mock.calls as any[]);
      expect(calls.some(c => c[0] === StatusFault)).toBe(false);
    });
  });
});

// ── OutletAccessory ───────────────────────────────────────────────────────────

describe('OutletAccessory', () => {
  describe('power', () => {
    it.each([
      ['on', true],
      ['off', false],
      [true, true],
      [1, true],
    ])('power %j → %s', (value, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeOutletDevice([sv(FC.POWER, value as any)]);
      const outletAcc = new OutletAccessory(platform as any, acc as any, device as any);

      outletAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('On', expected);
    });

    it('falls back to toggle function class', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeOutletDevice([sv(FC.TOGGLE, 'on')]);
      const outletAcc = new OutletAccessory(platform as any, acc as any, device as any);

      outletAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('On', true);
    });
  });

  describe('StatusFault (outlet service only)', () => {
    it('pushes NO_FAULT when available is true', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeOutletDevice([sv(FC.POWER, 'on'), sv(FC.AVAILABLE, true)]);
      const outletAcc = new OutletAccessory(platform as any, acc as any, device as any);

      outletAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.NO_FAULT,
      );
    });

    it('pushes GENERAL_FAULT when available is false', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeOutletDevice([sv(FC.POWER, 'on'), sv(FC.AVAILABLE, false)]);
      const outletAcc = new OutletAccessory(platform as any, acc as any, device as any);

      outletAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT,
      );
    });

    it('assumes NO_FAULT when available field is absent', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeOutletDevice([sv(FC.POWER, 'on')]);
      const outletAcc = new OutletAccessory(platform as any, acc as any, device as any);

      outletAcc.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.NO_FAULT,
      );
    });
  });
});

// ── MultiOutletAccessory ─────────────────────────────────────────────────────

describe('MultiOutletAccessory', () => {
  const surgeWallTapValues = [
    sv(FC.TOGGLE, 'on', 'outlet-1'),
    sv(FC.TOGGLE, 'on', 'outlet-2'),
    sv(FC.TOGGLE, 'on', 'outlet-3'),
    sv(FC.TOGGLE, 'on', 'outlet-4'),
    sv(FC.POWER, 'on'),
    sv(FC.AVAILABLE, true),
  ];

  it('creates one Outlet service per controllable outlet instance', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const device = makePowerOutletDevice(surgeWallTapValues);

    new MultiOutletAccessory(platform as any, acc as any, device as any);

    expect(acc.addService).toHaveBeenCalledWith('Outlet', 'Outlet 1', 'outlet-1');
    expect(acc.addService).toHaveBeenCalledWith('Outlet', 'Outlet 2', 'outlet-2');
    expect(acc.addService).toHaveBeenCalledWith('Outlet', 'Outlet 3', 'outlet-3');
    expect(acc.addService).toHaveBeenCalledWith('Outlet', 'Outlet 4', 'outlet-4');
    expect(acc.services.map(s => s.subtype)).toEqual(['outlet-1', 'outlet-2', 'outlet-3', 'outlet-4']);
  });

  it('removes a stale default Outlet service left from a previous cached accessory shape', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const staleSvc = Object.assign(makeSvcMock(), {
      UUID: (platform.Service.Outlet as any).UUID,
      subtype: undefined,
    });
    acc.services.push(staleSvc);
    const device = makePowerOutletDevice(surgeWallTapValues);

    new MultiOutletAccessory(platform as any, acc as any, device as any);

    expect(acc.removeService).toHaveBeenCalledWith(staleSvc);
    expect(acc.services).not.toContain(staleSvc);
    expect(acc.services.map(s => s.subtype)).toEqual(['outlet-1', 'outlet-2', 'outlet-3', 'outlet-4']);
  });

  it('pushes StatusFault to each outlet service when available changes', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const device = makePowerOutletDevice(surgeWallTapValues);
    const outletAcc = new MultiOutletAccessory(platform as any, acc as any, device as any);

    outletAcc.updateState([
      sv(FC.TOGGLE, 'on', 'outlet-1'),
      sv(FC.TOGGLE, 'on', 'outlet-2'),
      sv(FC.TOGGLE, 'on', 'outlet-3'),
      sv(FC.TOGGLE, 'on', 'outlet-4'),
      sv(FC.AVAILABLE, false),
    ]);

    for (const svc of acc.services) {
      expect(svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT,
      );
    }
  });
});

// ── PortableAcAccessory ───────────────────────────────────────────────────────

function makeAcDevice(values: DeviceStateValue[]) {
  return {
    id: 'ac-1', allIds: ['ac-1'], typeId: 'metadevice.device',
    friendlyName: 'Bedroom AC', deviceClass: 'portable-air-conditioner',
    manufacturerName: 'Vissani', model: 'VAP05R1AWT', values,
  };
}

function makeAcValues(overrides: Partial<Record<string, DeviceStateValue['value']>> = {}): DeviceStateValue[] {
  return [
    sv(FC.POWER, overrides['power'] ?? 'on'),
    sv(FC.MODE, overrides['mode'] ?? 'cool'),
    sv(FC.TEMPERATURE, overrides['current-temp'] ?? 22, 'current-temp'),
    sv(FC.TEMPERATURE, overrides['cooling-target'] ?? 22, 'cooling-target'),
    sv(FC.FAN_SPEED, overrides['fan-speed'] ?? 'fan-speed-auto', 'ac-fan-speed'),
  ];
}

describe('PortableAcAccessory', () => {
  describe('Active (power)', () => {
    it.each([
      ['on', Active.ACTIVE],
      ['off', Active.INACTIVE],
    ])('power "%s" → Active %i', (value, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: value }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(Active, expected);
    });
  });

  describe('CurrentHeaterCoolerState', () => {
    it('returns INACTIVE when power is off', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'off' }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        CurrentHeaterCoolerState, CurrentHeaterCoolerState.INACTIVE);
    });

    it('returns COOLING when power is on', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on' }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        CurrentHeaterCoolerState, CurrentHeaterCoolerState.COOLING);
    });
  });

  describe('TargetHeaterCoolerState', () => {
    it('always returns COOL', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues());
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        TargetHeaterCoolerState, TargetHeaterCoolerState.COOL);
    });
  });

  describe('CurrentTemperature', () => {
    it('reads current-temp value', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ 'current-temp': 23 }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        'CurrentTemperature', 23);
    });
  });

  describe('CoolingThresholdTemperature', () => {
    it('reads cooling-target value', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ 'cooling-target': 20 }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        'CoolingThresholdTemperature', 20);
    });
  });

  describe('fan speed (RotationSpeed)', () => {
    it.each([
      ['fan-speed-auto', 33],
      ['fan-speed-low',  66],
      ['fan-speed-high', 99],
    ])('%s → %i%% when on', (raw, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': raw }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        'RotationSpeed', expected);
    });

    it('shows stored speed when AC is off so HomeKit slider stays at last-used speed', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'off', 'fan-speed': 'fan-speed-high' }));
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', 99);
    });
  });

  describe('StatusFault (error states)', () => {
    it('reports NO_FAULT when all errors are normal', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice([
        ...makeAcValues(),
        sv('error', 'normal', 'water-tray-full'),
        sv('error', 'normal', 'indoor-temperature-sensor-failed'),
      ]);
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.NO_FAULT);
    });

    it('reports GENERAL_FAULT when water-tray-full is not normal', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice([
        ...makeAcValues(),
        sv('error', 'water-tray-full', 'water-tray-full'),
      ]);
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT);
    });
  });

  describe('offline', () => {
    it('sets noResponse on Active when offline', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice([
        sv(FC.POWER, 'on'),
        sv(FC.MODE, 'cool'),
        sv(FC.TEMPERATURE, 22, 'current-temp'),
        sv(FC.AVAILABLE, false),
      ]);
      const ac = new PortableAcAccessory(platform as any, acc as any, device as any);

      ac.updateState(device.values);

      const calls = (platform._svc.updateCharacteristic as jest.Mock).mock.calls;
      const activeCall = calls.find((c: unknown[]) => c[0] === Active);
      expect(activeCall?.[1]).toBeInstanceOf(Error);
    });
  });

  // ── Setter behaviour (write-queue coalescing) ─────────────────────────────────
  // With full makeAcValues (cooling-target + fan-speed present), the onSet
  // handlers are registered in this order:
  //   [0] Active (setActive)
  //   [1] TargetHeaterCoolerState
  //   [2] CoolingThresholdTemperature (setCoolingTarget)
  //   [3] RotationSpeed (setAcFanSpeed)
  //
  // setDeviceValues enqueues patches and flushes on the next event-loop tick
  // via setTimeout(0), so tests use fake timers and jest.runAllTimers().

  describe('write-queue coalescing', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    function setup() {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues());
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetActive: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[0][0];
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];
      return { platform, onSetActive, onSetFanSpeed };
    }

    it('coalesces simultaneous power=on and fan-speed into one PUT', async () => {
      const { platform, onSetActive, onSetFanSpeed } = setup();
      onSetActive(Active.ACTIVE);
      onSetFanSpeed(99);
      expect(platform.client.setDeviceState).not.toHaveBeenCalled();
      jest.runAllTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-high' }),
      ]);
    });

    it('does not send a redundant power=on when already active', async () => {
      const { platform, onSetActive } = setup();
      onSetActive(Active.ACTIVE);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).not.toHaveBeenCalled();
    });

    it('last write wins when the same key is enqueued twice', async () => {
      const { platform, onSetFanSpeed } = setup();
      onSetFanSpeed(33);
      onSetFanSpeed(99);
      jest.runAllTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      const fanPatch = patches.find((p: { functionClass: string }) =>
        p.functionClass === FC.FAN_SPEED);
      expect(fanPatch).toEqual(expect.objectContaining({ value: 'fan-speed-high' }));
    });

    it('ignores repeated fan speed writes that match the current device value', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': 'fan-speed-3-066' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];

      onSetFanSpeed(66);
      onSetFanSpeed(66);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).not.toHaveBeenCalled();
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', 66);
    });

    it('still writes fan speed when the requested value differs from current device value', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': 'fan-speed-3-066' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];

      onSetFanSpeed(100);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-3-100' }),
      ]);
    });

    it.each([
      [33, 'fan-speed-auto', 'fan-speed-high'],
      [66, 'fan-speed-low', 'fan-speed-high'],
      [99, 'fan-speed-high', 'fan-speed-auto'],
    ])('fan %i%% → %s in the flushed batch', async (pct, expected, currentSpeed) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': currentSpeed }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];
      onSetFanSpeed(pct);
      jest.runAllTimers();
      await Promise.resolve();
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual(expect.arrayContaining([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: expected }),
      ]));
    });

    it('fan speed 0 snaps to the lowest fan speed instead of powering off', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': 'fan-speed-high' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];
      onSetFanSpeed(0);
      jest.runAllTimers();
      await Promise.resolve();
      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-auto' }),
      ]);
    });

    it('fan speed 0 snaps to fan-speed-3-033 for N-speed ACs', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': 'fan-speed-3-100' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];

      onSetFanSpeed(0);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-3-033' }),
      ]);
    });

    it('turns on without replacing the stored fan mode with HomeKit synthetic high', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'off', 'fan-speed': 'fan-speed-low' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetActive: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[0][0];
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];

      onSetActive(Active.ACTIVE);
      onSetFanSpeed(99);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
      ]);
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('RotationSpeed', 66);
    });

    it('still allows an explicit high fan mode while already on', async () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeAcDevice(makeAcValues({ power: 'on', 'fan-speed': 'fan-speed-low' }));
      new PortableAcAccessory(platform as any, acc as any, device as any);
      const onSetFanSpeed: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[3][0];

      onSetFanSpeed(99);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.FAN_SPEED, value: 'fan-speed-high' }),
      ]);
    });
  });
});

// ── LandscapeTransformerAccessory ─────────────────────────────────────────────

function makeLandscapeDevice(values: DeviceStateValue[]) {
  return {
    id: 'landscape-1', allIds: ['landscape-1'], typeId: 'metadevice.device',
    friendlyName: 'Front Landscape Lights', deviceClass: 'landscape-transformer',
    manufacturerName: 'Hampton Bay', model: 'HB-200-1215WIFI', values,
  };
}

describe('LandscapeTransformerAccessory', () => {
  describe('master power', () => {
    it.each([
      ['on', true],
      ['off', false],
    ])('power[default]=%j → On=%s', (value, expected) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([sv(FC.POWER, value as any)]);
      const xfmr = new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      xfmr.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('On', expected);
    });

    it('sends power patch on setMasterPower', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([sv(FC.POWER, 'off')]);
      new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      const onSet: (v: boolean) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[0][0];
      onSet(true);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.POWER, value: 'on' }),
      ]);
      jest.useRealTimers();
    });
  });

  describe('zones', () => {
    it('updates On for each zone on pushCharacteristics', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([
        sv(FC.POWER, 'on'),
        sv(FC.TOGGLE, 'on', 'zone-1'),
        sv(FC.TOGGLE, 'off', 'zone-2'),
        sv(FC.TOGGLE, 'on', 'zone-3'),
      ]);
      const xfmr = new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      xfmr.updateState(device.values);

      const calls = (platform._svc.updateCharacteristic as jest.Mock).mock.calls
        .filter(([c]) => c === 'On');
      // master + 3 zones = 4 On updates
      expect(calls.length).toBe(4);
    });

    it('sends toggle patch for a zone', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([
        sv(FC.POWER, 'on'),
        sv(FC.TOGGLE, 'off', 'zone-1'),
        sv(FC.TOGGLE, 'off', 'zone-2'),
        sv(FC.TOGGLE, 'off', 'zone-3'),
      ]);
      new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      const onSet: (v: boolean) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[1][0];
      onSet(true);
      jest.runAllTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.TOGGLE, value: 'on' }),
      ]);
      jest.useRealTimers();
    });
  });

  describe('StatusFault', () => {
    it('reports NO_FAULT when overload-state is normal', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([
        sv(FC.POWER, 'on'),
        sv('overload-state', 'normal', 'default'),
      ]);
      const xfmr = new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      xfmr.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.NO_FAULT,
      );
    });

    it('reports GENERAL_FAULT when overload-state is not normal', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([
        sv(FC.POWER, 'on'),
        sv('overload-state', 'overload', 'default'),
      ]);
      const xfmr = new LandscapeTransformerAccessory(platform as any, acc as any, device as any);

      xfmr.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusFault, StatusFault.GENERAL_FAULT,
      );
    });
  });

  describe('offline', () => {
    it('sets No Response for master and zones when offline', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeLandscapeDevice([
        sv(FC.POWER, 'on'),
        sv(FC.TOGGLE, 'on', 'zone-1'),
        sv(FC.TOGGLE, 'on', 'zone-2'),
        sv(FC.AVAILABLE, false),
      ]);
      const xfmr = new LandscapeTransformerAccessory(platform as any, acc as any, device as any);
      (platform._svc.updateCharacteristic as jest.Mock).mockClear();

      xfmr.updateState(device.values);

      const onCalls = (platform._svc.updateCharacteristic as jest.Mock).mock.calls
        .filter(([c]) => c === 'On');
      // master + 2 zones = 3 On updates, all with noResponse (Error)
      expect(onCalls.length).toBe(3);
      onCalls.forEach(([, v]) => expect(v).toBeInstanceOf(Error));
    });
  });
});

// ── DoorLockAccessory ─────────────────────────────────────────────────────────

function makeDoorLockDevice(values: DeviceStateValue[]) {
  return {
    id: 'lock-1', allIds: ['lock-1'], typeId: 'metadevice.device',
    friendlyName: 'Laundry Room Lock', deviceClass: 'door-lock',
    manufacturerName: 'Defiant', model: 'TBD', values,
  };
}

describe('DoorLockAccessory', () => {
  describe('lock state', () => {
    it.each([
      ['locked', LockCurrentState.SECURED, LockTargetState.SECURED],
      ['unlocked', LockCurrentState.UNSECURED, LockTargetState.UNSECURED],
    ])('lock-control=%j maps to HomeKit lock states', (value, expectedCurrent, expectedTarget) => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([
        sv(FC.LOCK_CONTROL, value),
        sv(FC.BATTERY_LEVEL, 85),
      ]);
      const lock = new DoorLockAccessory(platform as any, acc as any, device as any);

      lock.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        LockCurrentState, expectedCurrent,
      );
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        LockTargetState, expectedTarget,
      );
    });

    it('reports unknown current state for unexpected lock-control values', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([sv(FC.LOCK_CONTROL, 'jammed')]);
      const lock = new DoorLockAccessory(platform as any, acc as any, device as any);

      lock.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        LockCurrentState, LockCurrentState.UNKNOWN,
      );
    });

    it('sends locking and unlocking commands when target state changes', async () => {
      jest.useFakeTimers();
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([sv(FC.LOCK_CONTROL, 'locked')]);
      new DoorLockAccessory(platform as any, acc as any, device as any);
      const onSetLockTarget: (v: number) => void =
        (platform._svc._char.onSet as jest.Mock).mock.calls[0][0];

      onSetLockTarget(LockTargetState.UNSECURED);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(1);
      let [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.LOCK_CONTROL, value: 'unlocking' }),
      ]);

      onSetLockTarget(LockTargetState.SECURED);
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      expect(platform.client.setDeviceState).toHaveBeenCalledTimes(2);
      [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[1];
      expect(patches).toEqual([
        expect.objectContaining({ functionClass: FC.LOCK_CONTROL, value: 'locking' }),
      ]);
      jest.useRealTimers();
    });
  });

  describe('battery', () => {
    it('updates battery level and normal low-battery status', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([
        sv(FC.LOCK_CONTROL, 'locked'),
        sv(FC.BATTERY_LEVEL, 85),
      ]);
      const lock = new DoorLockAccessory(platform as any, acc as any, device as any);

      lock.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('BatteryLevel', 85);
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusLowBattery, StatusLowBattery.BATTERY_LEVEL_NORMAL,
      );
    });

    it('reports low battery at 20 percent or below', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([
        sv(FC.LOCK_CONTROL, 'locked'),
        sv(FC.BATTERY_LEVEL, 20),
      ]);
      const lock = new DoorLockAccessory(platform as any, acc as any, device as any);

      lock.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        StatusLowBattery, StatusLowBattery.BATTERY_LEVEL_LOW,
      );
    });
  });

  describe('offline', () => {
    it('sets No Response for lock and battery when offline', () => {
      const platform = makePlatform();
      const acc = makeAccessoryMock(platform);
      const device = makeDoorLockDevice([
        sv(FC.LOCK_CONTROL, 'locked'),
        sv(FC.BATTERY_LEVEL, 85),
        sv(FC.AVAILABLE, false),
      ]);
      const lock = new DoorLockAccessory(platform as any, acc as any, device as any);
      (platform._svc.updateCharacteristic as jest.Mock).mockClear();

      lock.updateState(device.values);

      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        LockCurrentState, expect.any(Error),
      );
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        LockTargetState, expect.any(Error),
      );
      expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
        'BatteryLevel', expect.any(Error),
      );
    });
  });
});

// ── WaterLeakSensorAccessory ─────────────────────────────────────────────────

function makeWaterLeakSensorDevice(values: DeviceStateValue[]) {
  return {
    id: 'leak-1', allIds: ['leak-1'], typeId: 'metadevice.device',
    friendlyName: 'Water Leak Sensor', deviceClass: 'water-leak-sensor',
    manufacturerName: 'Defiant', model: 'SWLZ20BWB', values,
  };
}

describe('WaterLeakSensorAccessory', () => {
  it.each([
    ['normal', LeakDetected.LEAK_NOT_DETECTED],
    ['water-detected', LeakDetected.LEAK_DETECTED],
    ['detected', LeakDetected.LEAK_DETECTED],
    [true, LeakDetected.LEAK_DETECTED],
  ])('maps water-detected=%j to HomeKit state %i', (value, expected) => {
    const platform = makePlatform();
    const acc = makeAccessoryMock(platform);
    const device = makeWaterLeakSensorDevice([
      sv(FC.WATER_DETECTED, value, 'default'),
      sv(FC.BATTERY_LEVEL, 100, 'default'),
    ]);
    const sensor = new WaterLeakSensorAccessory(platform as any, acc as any, device as any);

    sensor.updateState(device.values);

    expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(LeakDetected, expected);
  });

  it('exposes battery level and low-battery status', () => {
    const platform = makePlatform();
    const acc = makeAccessoryMock(platform);
    const device = makeWaterLeakSensorDevice([
      sv(FC.WATER_DETECTED, 'normal', 'default'),
      sv(FC.BATTERY_LEVEL, 20, 'default'),
    ]);
    const sensor = new WaterLeakSensorAccessory(platform as any, acc as any, device as any);

    sensor.updateState(device.values);

    expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith('BatteryLevel', 20);
    expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
      StatusLowBattery, StatusLowBattery.BATTERY_LEVEL_LOW,
    );
  });

  it('does not mark a sleeping battery sensor offline when available is false', () => {
    const platform = makePlatform();
    const acc = makeAccessoryMock(platform);
    const device = makeWaterLeakSensorDevice([
      sv(FC.WATER_DETECTED, 'normal', 'default'),
      sv(FC.BATTERY_LEVEL, 100, 'default'),
      sv(FC.AVAILABLE, false, 'default'),
    ]);
    const sensor = new WaterLeakSensorAccessory(platform as any, acc as any, device as any);
    (platform._svc.updateCharacteristic as jest.Mock).mockClear();

    sensor.updateState(device.values);

    expect(platform._svc.updateCharacteristic).toHaveBeenCalledWith(
      LeakDetected, LeakDetected.LEAK_NOT_DETECTED,
    );
    expect(platform._svc.updateCharacteristic).not.toHaveBeenCalledWith(
      LeakDetected, expect.any(Error),
    );
  });
});

// ── WaterTimerAccessory ────────────────────────────────────────────────────────

function makeWaterTimerDevice(values: DeviceStateValue[]) {
  return {
    id: 'timer-1', allIds: ['timer-1'], typeId: 'metadevice.device',
    friendlyName: 'Water Timer', deviceClass: 'water-timer',
    manufacturerName: 'Hubspace', model: 'test-model', values,
  };
}

describe('WaterTimerAccessory', () => {
  const values = [
    sv(FC.TOGGLE, 'on', 'spigot-1'),
    sv(FC.TOGGLE, 'off', 'spigot-2'),
    sv(FC.BATTERY_LEVEL, 60),
  ];

  it('exposes each spigot as an irrigation valve and reports its state', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const timer = new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(values) as any);

    timer.updateState(values);

    const spigot1 = acc.services.find(s => s.subtype === 'spigot-1')!;
    const spigot2 = acc.services.find(s => s.subtype === 'spigot-2')!;
    expect(spigot1.setCharacteristic).toHaveBeenCalledWith(ValveType, ValveType.IRRIGATION);
    expect(spigot1.setCharacteristic).toHaveBeenCalledWith(
      'ConfiguredName', 'Water Timer Spigot 1',
    );
    expect(spigot2.setCharacteristic).toHaveBeenCalledWith(
      'ConfiguredName', 'Water Timer Spigot 2',
    );
    expect(spigot1.updateCharacteristic).toHaveBeenCalledWith(Active, Active.ACTIVE);
    expect(spigot1.updateCharacteristic).toHaveBeenCalledWith(InUse, InUse.IN_USE);
    expect(spigot2.updateCharacteristic).toHaveBeenCalledWith(Active, Active.INACTIVE);
    expect(spigot2.updateCharacteristic).toHaveBeenCalledWith(InUse, InUse.NOT_IN_USE);
  });

  it('starts each spigot with a safe one-minute default duration', async () => {
    jest.useFakeTimers();
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(values) as any);
    const spigot2 = acc.services.find(s => s.subtype === 'spigot-2')!;
    const onSet: (v: number) => void = (spigot2._char.onSet as jest.Mock).mock.calls[0][0];

    onSet(Active.ACTIVE);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    expect(platform.client.setDeviceState).toHaveBeenCalledWith('timer-1', [
      expect.objectContaining({
        functionClass: FC.TIMER,
        functionInstance: 'spigot-2',
        value: 1,
      }),
      expect.objectContaining({
        functionClass: FC.TOGGLE,
        functionInstance: 'spigot-2',
        value: 'on',
      }),
    ]);
    jest.useRealTimers();
  });

  it('converts a HomeKit duration in seconds to Hubspace minutes', async () => {
    jest.useFakeTimers();
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(values) as any);
    const spigot2 = acc.services.find(s => s.subtype === 'spigot-2')!;
    const setDuration: (v: number) => void = (spigot2._char.onSet as jest.Mock).mock.calls[1][0];
    const setActive: (v: number) => void = (spigot2._char.onSet as jest.Mock).mock.calls[0][0];

    setDuration(300);
    setActive(Active.ACTIVE);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    expect(platform.client.setDeviceState).toHaveBeenCalledWith('timer-1', [
      expect.objectContaining({
        functionClass: FC.TIMER,
        functionInstance: 'spigot-2',
        value: 5,
      }),
      expect.objectContaining({
        functionClass: FC.TOGGLE,
        functionInstance: 'spigot-2',
        value: 'on',
      }),
    ]);
    jest.useRealTimers();
  });

  it('restores each selected watering duration after a restart', async () => {
    jest.useFakeTimers();
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(values) as any);
    const spigot2 = acc.services.find(s => s.subtype === 'spigot-2')!;
    const setDuration: (v: number) => void = (spigot2._char.onSet as jest.Mock).mock.calls[1][0];

    setDuration(300);

    expect(acc.context).toEqual({ waterTimerDurations: { 'spigot-2': 300 } });
    expect(platform.api.updatePlatformAccessories).toHaveBeenCalledWith([acc]);

    const restartedPlatform = makePlatform();
    const restartedAcc = makeMultiServiceAccessoryMock(restartedPlatform);
    restartedAcc.context = { ...acc.context };
    new WaterTimerAccessory(
      restartedPlatform as any,
      restartedAcc as any,
      makeWaterTimerDevice(values) as any,
    );
    const restoredSpigot2 = restartedAcc.services.find(s => s.subtype === 'spigot-2')!;
    const setActive: (v: number) => void =
      (restoredSpigot2._char.onSet as jest.Mock).mock.calls[0][0];

    setActive(Active.ACTIVE);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    expect(restartedPlatform.client.setDeviceState).toHaveBeenCalledWith('timer-1', [
      expect.objectContaining({
        functionClass: FC.TIMER,
        functionInstance: 'spigot-2',
        value: 5,
      }),
      expect.objectContaining({
        functionClass: FC.TOGGLE,
        functionInstance: 'spigot-2',
        value: 'on',
      }),
    ]);
    jest.useRealTimers();
  });

  it('does not overwrite names on restored water-timer services', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const spigot1 = Object.assign(makeSvcMock(), { subtype: 'spigot-1' });
    const spigot2 = Object.assign(makeSvcMock(), { subtype: 'spigot-2' });
    const rainDelay = Object.assign(makeSvcMock(), { subtype: 'rain-delay' });
    acc.services.push(spigot1, spigot2, rainDelay);
    const rainValues = [
      ...values,
      sv(FC.SCHEDULE_PAUSE, 'off', 'active'),
    ];

    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(rainValues) as any);

    for (const service of [spigot1, spigot2, rainDelay]) {
      expect(service.setCharacteristic).not.toHaveBeenCalledWith('Name', expect.anything());
      expect(service.setCharacteristic).not.toHaveBeenCalledWith('ConfiguredName', expect.anything());
    }
  });

  it('sends a 48-hour rain-delay window and active state', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const rainValues = [
      ...values,
      sv(FC.SCHEDULE_PAUSE, 'off', 'active'),
      sv(FC.SCHEDULE_PAUSE, {
        'schedule-pause-time-array': { schedulePauseTimeArray: [] },
      }, 'rain-delay'),
    ];
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(rainValues) as any);
    const rainDelay = acc.services.find(s => s.subtype === 'rain-delay')!;
    const setRainDelay: (v: boolean) => void = (rainDelay._char.onSet as jest.Mock).mock.calls[0][0];

    setRainDelay(true);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    const startTime = Math.floor(Date.now() / 1000);
    expect(platform.client.setDeviceState).toHaveBeenCalledWith('timer-1', [
      expect.objectContaining({
        functionClass: FC.SCHEDULE_PAUSE,
        functionInstance: 'rain-delay',
        value: {
          'schedule-pause-time-array': {
            schedulePauseTimeArray: [{
              flags: 0,
              startTime,
              endTime: startTime + (48 * 60 * 60),
              version: 0,
            }],
          },
        },
      }),
      expect.objectContaining({
        functionClass: FC.SCHEDULE_PAUSE,
        functionInstance: 'active',
        value: 'on',
      }),
    ]);
    jest.useRealTimers();
  });

  it('holds the requested rain-delay state while Hubspace applies it', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const rainValues = [
      ...values,
      sv(FC.SCHEDULE_PAUSE, 'on', 'active'),
      sv(FC.SCHEDULE_PAUSE, {
        'schedule-pause-time-array': { schedulePauseTimeArray: [{}] },
      }, 'rain-delay'),
    ];
    const timer = new WaterTimerAccessory(
      platform as any, acc as any, makeWaterTimerDevice(rainValues) as any,
    );
    const rainDelay = acc.services.find(s => s.subtype === 'rain-delay')!;
    expect(rainDelay.setCharacteristic).toHaveBeenCalledWith(
      'ConfiguredName', 'Water Timer Rain Delay',
    );
    const setRainDelay: (v: boolean) => void = (rainDelay._char.onSet as jest.Mock).mock.calls[0][0];

    setRainDelay(false);
    jest.advanceTimersByTime(10000);
    (rainDelay.updateCharacteristic as jest.Mock).mockClear();
    timer.updateState(rainValues);

    expect(rainDelay.updateCharacteristic).toHaveBeenCalledWith('On', false);
    jest.useRealTimers();
  });

  it('reuses the rain-delay duration previously selected in Hubspace', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const startTime = Math.floor(Date.now() / 1000) - 60;
    const rainValues = [
      ...values,
      sv(FC.SCHEDULE_PAUSE, 'off', 'active'),
      sv(FC.SCHEDULE_PAUSE, {
        'schedule-pause-time-array': {
          schedulePauseTimeArray: [{
            flags: 0,
            startTime,
            endTime: startTime + (3 * 24 * 60 * 60),
            version: 0,
          }],
        },
      }, 'rain-delay'),
    ];
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(rainValues) as any);
    const rainDelay = acc.services.find(s => s.subtype === 'rain-delay')!;
    const setRainDelay: (v: boolean) => void = (rainDelay._char.onSet as jest.Mock).mock.calls[0][0];

    setRainDelay(true);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
    const window = patches[0].value['schedule-pause-time-array'].schedulePauseTimeArray[0];
    expect(window.endTime - window.startTime).toBe(3 * 24 * 60 * 60);
    jest.useRealTimers();
  });

  it('uses the configured rain-delay duration instead of the Hubspace duration', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    const platform = makePlatform({ rainDelayDays: 4 });
    const acc = makeMultiServiceAccessoryMock(platform);
    const startTime = Math.floor(Date.now() / 1000) - 60;
    const rainValues = [
      ...values,
      sv(FC.SCHEDULE_PAUSE, 'off', 'active'),
      sv(FC.SCHEDULE_PAUSE, {
        'schedule-pause-time-array': {
          schedulePauseTimeArray: [{
            flags: 0,
            startTime,
            endTime: startTime + (2 * 24 * 60 * 60),
            version: 0,
          }],
        },
      }, 'rain-delay'),
    ];
    new WaterTimerAccessory(platform as any, acc as any, makeWaterTimerDevice(rainValues) as any);
    const rainDelay = acc.services.find(s => s.subtype === 'rain-delay')!;
    const setRainDelay: (v: boolean) => void = (rainDelay._char.onSet as jest.Mock).mock.calls[0][0];

    setRainDelay(true);
    jest.runOnlyPendingTimers();
    await Promise.resolve();

    const [, patches] = (platform.client.setDeviceState as jest.Mock).mock.calls[0];
    const window = patches[0].value['schedule-pause-time-array'].schedulePauseTimeArray[0];
    expect(window.endTime - window.startTime).toBe(4 * 24 * 60 * 60);
    jest.useRealTimers();
  });

  it('reports battery level and low-battery status', () => {
    const platform = makePlatform();
    const acc = makeMultiServiceAccessoryMock(platform);
    const lowBatteryValues = [sv(FC.TOGGLE, 'off', 'spigot-1'), sv(FC.BATTERY_LEVEL, 20)];
    const timer = new WaterTimerAccessory(
      platform as any, acc as any, makeWaterTimerDevice(lowBatteryValues) as any,
    );

    timer.updateState(lowBatteryValues);

    const battery = acc.services.find(s => s.subtype === undefined)!;
    expect(battery.updateCharacteristic).toHaveBeenCalledWith('BatteryLevel', 20);
    expect(battery.updateCharacteristic).toHaveBeenCalledWith(
      StatusLowBattery, StatusLowBattery.BATTERY_LEVEL_LOW,
    );
  });
});
