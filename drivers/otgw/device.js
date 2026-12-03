/*
Copyright 2023 - 2024, Robin de Gruijter (gruijter@hotmail.com)

This file is part of com.gruijter.otgw.

com.gruijter.otgw is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

com.gruijter.otgw is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with com.gruijter.otgw.  If not, see <http://www.gnu.org/licenses/>.
*/

'use strict';

const { Device } = require('homey');
const MainRoom = require('../../lib/MainRoom');
const ThermostatLink = require('../../lib/ThermostatLink');
const DeviceMigrator = require('../../lib/DeviceMigrator');
const SettingsView = require('../../lib/SettingsView');
const Support = require('../../lib/Support');

const major = (version) => parseInt(version, 10);

// 1.x capability ids, renamed in 2.0.0
const LEGACY_CAPABILITIES = {
  'measure_temperature.room': 'measure_temperature',
  'target_temperature.room': 'target_temperature',
};

const HISTORY_MS = 6 * 60 * 60 * 1000;
const HISTORY_STEP_MS = 2 * 60 * 1000;
const HISTORY_SAVE_EVERY = 5; // readings, so the store is written every 10 minutes
const HOUR_MS = 60 * 60 * 1000;
const COMMAND_DROP_MS = 60 * 1000;
const RETURN_AVG_MS = 24 * HOUR_MS;
const RETURN_STEP_MS = 30 * 1000;
// SAT settings and states the flows check (retained, except ble_temp_valid)
const SAT_ECHOES = ['/sat/thermal_comfort', '/sat/external_temp_enable', '/sat/multi_area_enable', '/sat/ble_temp_valid', '/sat/dhw_enabled'];
const OUTSIDE_VALID_MS = HOUR_MS; // as SAT: an outdoor temp older than 1 h is not used (fw 2.0.0 satResolveOutsideTemp)
const OVERRIDE_CHECK_MS = 5 * 60 * 1000; // as SAT's push_refused test (fw 2.0.0 satPushRefusedDecide)
const LOCATION_FAR_KM = 10;
const FOREIGN_MS = 10 * 60 * 1000; // a zone source writes at least every SAT zone_timeout_s (default 300 s)
const OWN_ECHO_MS = 10 * 1000;
const CLASH_C = 0.25;

// great-circle distance in km
const distanceKm = (lat1, lon1, lat2, lon2) => {
  const rad = (deg) => (deg * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};

// trigger cards of renamed capabilities, kept for existing flows: the card and its token
const LEGACY_TRIGGERS = {
  measure_temperature: ['measure_temperature.room_changed', 'measure_temperature.room'], // 1.x
  target_temperature: ['target_temperature.room_changed', 'target_temperature.room'], // 1.x
  'measure_temperature.boiler_target': ['target_temperature.boiler_changed', 'target_temperature.boiler'], // a sensor, not a dial
};

// SAT problem topics (true / false), each fires the sat_problem trigger; true = it also sets alarm_problem.sat and the warning.
// Diagnostics that do not change SAT's control (fw 2.0.0 satDiagEventsStep, satPushRefusedDecide) only fire the trigger.
const SAT_PROBLEMS = {
  '/sat/safety_tripped': true, // no commands to the boiler for 5 control steps: SAT switched itself off
  '/sat/sh_rejected': false, // boiler refused SAT's max flow setpoint (SH=)
  '/sat/room_temp_lost': true, // SAT heats on its heating curve only (outside temperature), still in control
  '/sat/outside_temp_missing': true, // no outdoor temp for 1 h: thermostat controls
  '/sat/push_refused': false, // the thermostat keeps its own setpoint after SAT's TC=
  '/sat/no_ignition': false, // heat asked for 3 min, no flame
  '/sat/heating_failure': false, // 15 min at maximum, room rose < 0.5 °C
  '/sat/fallback_active': true, // SAT took over after 5 min without MQTT
};

// map a topic and its value to a capability or setting
const map = {
  '/Tboiler': (val) => ['measure_temperature.boiler', Number(val)], // 36.68
  '/TSet': (val) => ['measure_temperature.boiler_target', Number(val)], // 57, what the boiler is asked to heat to
  '/MaxTSet': (val) => ['target_temperature.boiler_max', Number(val)], // 57

  '/Tdhw': (val) => ['measure_temperature.dhw', Number(val)], // 35.31
  '/TdhwSet': (val) => ['target_temperature.dhw', Number(val)], // 57

  '/Tr': (val) => ['measure_temperature', Number(val)], // 19.4
  '/sat/climate_current': (val) => ['measure_temperature', Number(val)], // fw 2.x: SAT's room temp while SAT is on, else Tr
  '/TrSet': (val) => ['target_temperature', Number(val)], // 20

  '/Tret': (val) => ['measure_temperature.return', Number(val)], // 30.41

  '/CHPressure': (val) => ['measure_pressure.ch', Number(val)], // 1.43
  '/DHWFlowRate': (val) => ['measure_water.dhw', Number(val)], // 2.52

  '/RelModLevel': (val) => ['meter_burner_modulation', Number(val)], // 19

  '/centralheating': (val) => ['ch_onoff', val === 'ON'], // OFF
  '/central_heating': (val) => ['ch_onoff', val === 'ON'], // fw 2.x with legacy OT topics off
  '/domestichotwater': (val) => ['dhw_onoff', val === 'ON'], // OFF
  '/hot_water': (val) => ['dhw_onoff', val === 'ON'], // fw 2.x with legacy OT topics off
  '/dhw_blocking': (val) => ['dhw_block_onoff', val !== 'OFF'], // OFF
  '/flame': (val) => ['flame_onoff', val === 'ON'], // OFF

  '/BurnerStarts': (val) => ['meter_burner_starts', Number(val)], // 12567
  '/BurnerOperationHours': (val) => ['meter_burner_hours', Number(val)], // 2822
  '/DHWBurnerOperationHours': (val) => ['meter_burner_dhwhours', Number(val)], // 347

  '/sat/enabled': (val) => ['heating_control', val === 'true' ? 'sat' : 'thermostat'], // true / false
  '/sat/mode': (val) => ['sat_mode', val], // off / continuous / pwm: the burner control SAT actually runs
  '/sat/preset': (val) => ['sat_preset', val], // comfort / eco / away / sleep / activity / home / none
  '/sat/target': (val) => ['target_temperature', Number(val)], // 20.0, only with the sat_control setting
  '/sat/room_temp_source': (val) => ['sat_room_source', val], // thermostat / external / areas / ble / estimate / none / simulation
  '/sat/window_open': (val) => ['alarm_open', val === 'true'], // true while SAT sees a window open (not retained)
  '/': (val) => ['alarm_offline', val !== 'online'], // online / offline

  // device settings
  '/otgw-firmware/version': (val) => ['firmware_otgw', val], // 0.9.5+4eb7d24 (30-05-2022)
  '/otgw-pic/version': (val) => ['firmware_pic', val], // 6.4
};

class MyDevice extends Device {

  async onInit() {
    this.initializing = true;
    this.restartRequested = false;
    let failed = null;
    try {
      this.settings = this.getSettings();
      this.support = new Support(this.getStoreValue('support'));
      this.gwValueTopic = this.settings.topic; // OTGW/value/otgw-A31F222A38AD
      this.gwSetTopic = this.settings.topic.replace(/\/value\/([^/]+)$/, '/set/$1'); // OTGW/set/otgw-A31F222A38AD

      await this.syncSat();
      await this.migrate();
      await SettingsView.update(this).catch((error) => this.error(error));
      await this.connectOTGW();
      if (!this.mainRoom) this.mainRoom = new MainRoom(this);
      this.mainRoom.start();
      if (!this.thermostatLink) this.thermostatLink = new ThermostatLink(this);
      this.thermostatLink.start();
      this.registerListeners();
      this.startHistory();
      await this.markAvailable();
      this.log('OTGW has been initialized');
    } catch (error) {
      this.error(error);
      failed = error;
    }
    this.initializing = false;
    if (this.stopped) return;
    if (this.restartRequested) {
      this.restartDevice(1000).catch(this.error);
      return;
    }
    if (!failed) return;
    await this.setUnavailable(failed.message || this.homey.__('errors.notConnected')).catch((err) => this.error(err));
    this.restartDevice(60 * 1000).catch(this.error);
  }

  async migrate() {
    try {
      this.log(`checking device migration for ${this.getName()}`);
      const legacy = this.legacyValues();
      const rebuilt = await DeviceMigrator.migrateCapabilities(this, this.driver.capabilitiesFor(this.settings));
      await this.restoreLegacyValues(legacy);

      const deviceClass = this.settings.class_thermostat ? 'thermostat' : 'other';
      if (this.getClass() !== deviceClass) {
        this.log(`changing class to ${deviceClass} for ${this.getName()}`);
        await this.setClass(deviceClass);
      }

      await DeviceMigrator.syncCapabilityOptions(this, this.targetOptions(), { force: rebuilt });
    } catch (error) {
      this.error(error);
    }
  }

  // a gateway with SAT (fw 2) always shows SAT; the heating_control tile switches it (sat/enabled)
  async syncSat() {
    if (!this.support.hasSat() || this.settings.sat_control) return;
    this.log('gateway has SAT: showing SAT');
    await this.setSettings({ sat_control: true });
    this.settings = this.getSettings();
    await SettingsView.update(this).catch((error) => this.error(error));
  }

  // values of the 1.x capabilities, renamed in 2.0.0
  legacyValues() {
    return Object.entries(LEGACY_CAPABILITIES)
      .filter(([old]) => this.hasCapability(old) && this.getCapabilityValue(old) !== null)
      .map(([old, cap]) => [cap, this.getCapabilityValue(old)]);
  }

  async restoreLegacyValues(legacy) {
    for (const [cap, value] of legacy) {
      // eslint-disable-next-line no-continue
      if (!this.hasCapability(cap) || this.getCapabilityValue(cap) !== null) continue;
      // eslint-disable-next-line no-await-in-loop
      await this.setCapabilityValue(cap, value).catch((error) => this.error(error));
    }
  }

  // a target can only be changed in Homey when its control is enabled, within its own limits
  targetOptions() {
    const s = this.settings;
    let room = { setable: false };
    const thermostat = s.room_target_device || (s.room_target_temp_control && this.support.takesOverride());
    if (thermostat || s.sat_control) room = { setable: true, ...this.roomLimits() };
    const limits = (enabled, min, max) => (enabled ? { setable: true, min, max } : { setable: false });
    return {
      target_temperature: { step: s.room_target_temp_step || 0.5, ...room },
      'target_temperature.dhw': limits(s.dhw_target_temp_control, s.dhw_target_temp_min, s.dhw_target_temp_max),
      'target_temperature.boiler_max': limits(s.boiler_target_temp_control, s.boiler_target_temp_min, s.boiler_target_temp_max),
    };
  }

  onAdded() {
    this.log('Device added', this.getName());
  }

  // settings chosen in pair or repair; the settings page only shows them (lib/SettingsView.js)
  async applySetup(settings, support) {
    if (support) {
      this.support = support;
      await this.setStoreValue('support', support.toJSON());
    }
    await this.setSettings(settings);
    this.settings = this.getSettings();
    await SettingsView.update(this);
    await this.restartDevice(1000);
  }

  // a learned support fact is kept, and shown on the settings page
  supportChanged(changed) {
    if (!changed) return;
    this.setStoreValue('support', this.support.toJSON())
      .then(() => SettingsView.update(this))
      .catch((error) => this.error(error));
  }

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onDeleted() {
    await this.stop();
    this.log('Device deleted', this.getName());
  }

  async onUninit() {
    await this.saveHistory();
    await this.stop();
    this.log('Device unInit', this.getName());
  }

  // flow, return, modulation, room setpoint, room temperature, average return and outside temperature of the last 6 hours for the widget chart, and the
  // return temperature while burning for heating. Kept over restarts in one store key (~8 kB).
  startHistory() {
    if (this.historyTimer) return;
    const logs = this.getStoreValue('logs') || { history: this.getStoreValue('history') };
    const since = Date.now() - HISTORY_MS;
    this.history = (logs.history || []).filter((p) => p[0] >= since);
    this.returnBuckets = logs.returnBuckets || [];
    this.updateReturnAvg();
    let count = 0;
    const record = () => {
      const flow = this.getCapabilityValue('measure_temperature.boiler');
      const ret = this.getCapabilityValue('measure_temperature.return');
      if (flow === null && ret === null) return;
      const now = Date.now();
      this.history.push([now, flow, ret, this.getCapabilityValue('meter_burner_modulation'), this.getCapabilityValue('target_temperature'), this.getCapabilityValue('measure_temperature'),
        this.getCapabilityValue('measure_temperature.return_avg'), this.getCapabilityValue('measure_temperature.outside')]);
      while (this.history.length && this.history[0][0] < now - HISTORY_MS) this.history.shift();
      // saved at once, so a restart soon after start keeps it, then every 10 minutes
      if (count % HISTORY_SAVE_EVERY === 0) this.saveHistory().catch((error) => this.error(error));
      count += 1;
    };
    // the first reading as soon as the gateway has sent values
    this.historyFirst = this.homey.setTimeout(record, 30 * 1000);
    this.historyTimer = this.homey.setInterval(record, HISTORY_STEP_MS);
    this.returnTimer = this.homey.setInterval(() => {
      this.sampleReturn();
      this.updateOutsideTemp();
    }, RETURN_STEP_MS);
  }

  // sat/outside_temp comes only while SAT is on or has taken over (fw 2.0.0 satPublishMQTT), every 7-11 min
  satRuns() {
    return !!(this.satEnabled || this.satActive);
  }

  // SAT on: SAT's outdoor temp (Homey, weather or boiler). SAT off: the boiler's (MsgID 27) of the last hour, else null.
  updateOutsideTemp() {
    const fresh = (reading) => (reading && Date.now() - reading.at < OUTSIDE_VALID_MS ? reading.value : null);
    let value = this.satRuns() ? fresh(this.satOutside) : null;
    if (value === null) value = fresh(this.boilerOutside);
    if (value === null) value = fresh(this.outsideSeed);
    if (this.getCapabilityValue('measure_temperature.outside') !== value) this.setCapability('measure_temperature.outside', value);
  }

  onSatState(short, on) {
    if (short === '/sat/enabled') this.satEnabled = on;
    else this.satActive = on;
    // SAT off: its last outdoor temp and the value from before the connect no longer count
    if (!this.satRuns()) {
      this.satOutside = undefined;
      this.outsideSeed = null;
    }
    this.updateOutsideTemp();
    this.updateFault();
  }

  // boiler fault, or a water pressure problem seen by SAT (it only checks the pressure while it runs)
  updateFault() {
    const pressure = this.satRuns() && this.pressureProblem;
    if (this.boilerFault === undefined && !pressure && !this.faultByPressure) return;
    this.faultByPressure = pressure;
    this.setCapability('alarm_fault', !!this.boilerFault || pressure);
  }

  // a low return temperature while heating lets the boiler condense: averaged over burn time only
  sampleReturn() {
    const ret = this.getCapabilityValue('measure_temperature.return');
    const burning = this.getCapabilityValue('ch_onoff') && this.getCapabilityValue('flame_onoff') && !this.getCapabilityValue('dhw_onoff');
    if (!burning || typeof ret !== 'number') return;
    const hour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const last = this.returnBuckets[this.returnBuckets.length - 1];
    if (last && last[0] === hour) {
      last[1] += ret;
      last[2] += 1;
    } else this.returnBuckets.push([hour, ret, 1]);
    this.updateReturnAvg();
  }

  // hourly buckets [hour, sum, samples] of the last 24 hours
  updateReturnAvg() {
    const since = Date.now() - RETURN_AVG_MS;
    this.returnBuckets = this.returnBuckets.filter((b) => b[0] >= since);
    const sum = this.returnBuckets.reduce((a, b) => a + b[1], 0);
    const samples = this.returnBuckets.reduce((a, b) => a + b[2], 0);
    if (samples) this.setCapability('measure_temperature.return_avg', Math.round((sum / samples) * 10) / 10);
  }

  // the whole store is sent on every write, so this is saved now and then, not per reading
  async saveHistory() {
    if (!this.history || this.stopped) return;
    await this.setStoreValue('logs', { history: this.history, returnBuckets: this.returnBuckets })
      .catch((error) => this.error(error));
    if (this.getStoreValue('history')) await this.unsetStoreValue('history').catch((error) => this.error(error));
  }

  // the instance is not used again after delete/uninit, so no restart may run after this
  async stop() {
    this.stopped = true;
    this.homey.clearInterval(this.historyTimer);
    this.homey.clearTimeout(this.historyFirst);
    this.homey.clearInterval(this.returnTimer);
    this.homey.clearTimeout(this.restartTimer);
    this.homey.clearTimeout(this.commandOkTimer);
    if (this.mainRoom) this.mainRoom.stop();
    if (this.thermostatLink) this.thermostatLink.stop();
    this.homey.clearTimeout(this.overrideTimer);
    await this.endClient();
  }

  // detach before ending, so events of the old client no longer touch this device
  async endClient() {
    if (!this.client) return;
    const { client } = this;
    this.client = null;
    await client.endAsync(true).catch((error) => this.error(error));
  }

  async restartDevice(delay) {
    if (this.stopped) return;
    // a running init would use the old settings: it restarts when done
    if (this.initializing) {
      this.restartRequested = true;
      return;
    }
    // a waiting retry is replaced, so a settings change does not wait for it
    this.homey.clearTimeout(this.restartTimer);
    this.homey.clearTimeout(this.commandOkTimer);
    await this.endClient();
    const dly = delay || 1000 * 5;
    this.log(`Device will restart in ${dly / 1000} seconds`);
    this.restartTimer = this.homey.setTimeout(() => {
      this.restartTimer = null;
      this.onInit().catch((error) => this.error(error));
    }, dly);
  }

  setCapability(capability, value) {
    if (this.hasCapability(capability) && value !== undefined) {
      if (LEGACY_TRIGGERS[capability] && this.getCapabilityValue(capability) !== value) {
        const [card, token] = LEGACY_TRIGGERS[capability];
        this.homey.flow.getDeviceTriggerCard(card)
          .trigger(this, { [token]: value })
          .catch((error) => this.error(error));
      }
      this.setCapabilityValue(capability, value)
        .then(() => {
          if (capability === 'heating_control') this.onHeatingControl();
        })
        .catch((error) => {
          this.log(error, capability, value);
        });
    }
  }

  // target_temperature shows SAT's target or the thermostat's, whichever controls now
  onHeatingControl() {
    this.rooms().forEach((room) => room.updateState());
    const target = this.satInControl() ? this.satTarget : this.thermostatSetpoint;
    if (Number.isFinite(target) && this.getCapabilityValue('target_temperature') !== target) this.setCapability('target_temperature', target);
  }

  setSetting(setting, value) {
    this.settings = this.getSettings();
    if (this.settings && this.settings[setting] !== value) {
      const settings = {};
      settings[setting] = value;
      this.log('New setting:', settings);
      this.setSettings(settings)
        .catch((error) => {
          this.log(error, setting, value);
        });
    }
  }

  // publishes to <top topic>/set/<uid>/<subTopic>
  async publishSet(subTopic, payload) {
    if (!this.client || !this.client.connected) throw Error(this.homey.__('errors.notConnected'));
    if (this.getCapabilityValue('alarm_offline')) throw Error(this.homey.__('errors.gatewayOffline'));
    // stored first: the echo can arrive before publishAsync resolves
    if (subTopic.startsWith('sat/zone/')) {
      const now = Date.now();
      this.sentZone[subTopic] = (this.sentZone[subTopic] || []).filter((s) => now - s.at < OWN_ECHO_MS).concat({ payload, at: now });
    }
    await this.client.publishAsync(`${this.gwSetTopic}/${subTopic}`, payload);
  }

  // a write to sat/zone/<n>/<input> by anyone on the broker: one this Homey did not send comes from another source
  // (another Homey, Home Assistant). A value that differs from this Homey's own for that zone is a clash.
  onZoneWrite(subTopic, payload) {
    const match = subTopic.match(/^sat\/zone\/(\d)\/(room_temp|setpoint)$/);
    if (!match) return;
    const sent = this.sentZone[subTopic] || [];
    if (sent.some((s) => s.payload === payload && Date.now() - s.at < OWN_ECHO_MS)) return;
    const own = sent[sent.length - 1];
    const zone = Number(match[1]);
    const value = Number(payload);
    const isNew = !this.foreignZones().includes(zone);
    this.foreignSeen[zone] = Date.now();
    this.rooms().filter((r) => r.zone === zone).forEach((room) => {
      if (own && Math.abs(value - Number(own.payload)) > CLASH_C) room.noteClash(match[2], payload);
      if (Number.isFinite(value)) room.onZoneValue(match[2], value);
    });
    if (isNew) {
      this.log(`another source writes to SAT zone ${zone}`);
      this.updateZoneCount();
    }
  }

  // zones another source wrote to in the last 10 minutes
  foreignZones() {
    const seen = this.foreignSeen || {};
    return Object.keys(seen).filter((zone) => Date.now() - seen[zone] < FOREIGN_MS).map(Number);
  }

  // the gateway gives no ack: a command counts as carried out when no command_dropped follows within a minute
  async publishCommand(command) {
    await this.publishSet('command', command);
    const sent = { command, at: Date.now() };
    this.sentCommands = (this.sentCommands || []).filter((c) => c.at > sent.at - COMMAND_DROP_MS).concat(sent);
    this.homey.clearTimeout(this.commandOkTimer);
    this.commandOkTimer = this.homey.setTimeout(() => {
      if (sent.dropped || !this.commandWarning) return;
      this.commandWarning = null;
      this.updateWarning();
    }, COMMAND_DROP_MS);
  }

  async sendCommand(command, source) {
    await this.publishCommand(command);
    this.log(`Command sent by ${source}: ${command}`);
    return true;
  }

  // firmware without sat/enabled leaves heating_control empty: SAT is then assumed to control
  satInControl() {
    // settings are missing until onInit has run; a Room can ask before that
    return !!(this.settings && this.settings.sat_control) && this.getCapabilityValue('heating_control') !== 'thermostat';
  }

  // the target limits, within SAT's 5-30 °C when SAT is used (fw 2.0.0 satHandleTargetTemp)
  roomLimits() {
    const s = this.settings;
    const min = s.room_target_temp_min ?? 5;
    const max = s.room_target_temp_max ?? 25;
    if (!s.sat_control) return { min, max };
    const satMax = Math.min(Math.max(max, 5), 30);
    return { min: Math.min(Math.max(min, 5), satMax), max: satMax };
  }

  async setTargetTempRoom(temp, source) {
    if (this.satInControl()) {
      // SAT ignores the thermostat setpoint
      const { min, max } = this.roomLimits();
      if (temp > max || temp < min) throw Error(this.homey.__('errors.outOfRange'));
      await this.publishSet('sat/target', String(temp));
      this.log(`SAT Target Temperature set by ${source} to ${temp}`);
      return true;
    }
    if (temp > this.settings.room_target_temp_max
      || temp < this.settings.room_target_temp_min) throw Error(this.homey.__('errors.outOfRange'));
    if (this.settings.room_target_device) {
      await this.thermostatLink.set(temp);
      this.log(`Room Target Temperature set by ${source} to ${temp} via ${this.settings.room_target_device_name}`);
      return true;
    }
    if (!this.settings.room_target_temp_control) throw Error(this.homey.__('errors.controlDisabled'));
    if (!this.support.takesOverride()) throw Error(this.homey.__('errors.thermostatRefuses'));
    await this.publishCommand(`TT=${temp}`);
    this.checkOverride(temp);
    this.log(`Room Target Temperature set by ${source} to ${temp}`);
    return true;
  }

  // a thermostat that reads MsgID 9 can still ignore it: its own setpoint (MsgID 16) must follow within 5 minutes.
  // Firmware with thermostat/override_refused (fw 2.0.0-beta.474+) judges this itself.
  // A setpoint that changed to another value (e.g. the thermostat's schedule) proves nothing.
  checkOverride(temp) {
    this.homey.clearTimeout(this.overrideTimer);
    if (this.fwOverrideVerdict) return;
    const before = this.thermostatSetpoint;
    this.overrideTimer = this.homey.setTimeout(() => {
      const own = this.thermostatSetpoint;
      if (typeof own !== 'number' || own !== before || Math.abs(own - temp) <= 0.25) return;
      this.log(`thermostat kept ${own} after TT=${temp}: it does not take a setpoint from the OTGW`);
      this.overrideRefused();
    }, OVERRIDE_CHECK_MS);
  }

  overrideRefused(refused = true) {
    if (!this.support.setOverrideRefused(refused)) return;
    this.supportChanged(true);
    DeviceMigrator.syncCapabilityOptions(this, this.targetOptions()).catch((error) => this.error(error));
  }

  // a problem with the thermostat in Homey (lib/ThermostatLink.js), shown as device warning
  setLinkWarning(warning) {
    if (warning === (this.linkWarning || null)) return;
    this.linkWarning = warning;
    this.updateWarning();
  }

  // SAT only uses indoor_temp while its external temp source is on (fw 2.0.0 satGetRoomTemp)
  async setSatRoomTemp(temp, source) {
    this.checkSatInControl();
    this.checkSatRoomSource();
    if (!this.satExternalTemp) {
      await this.publishSet('sat/external_temp', 'true');
      this.satExternalTemp = true; // the retained sat/external_temp_enable corrects this
      this.log('SAT external room temperature source enabled');
    }
    // back to the fw default of 6 h (21600 s), from the 1 h that older app versions set
    if (this.satSensorMaxAge === 3600) {
      await this.publishSet('sat/sensor_max_age', '21600');
      this.satSensorMaxAge = 21600; // the retained sat/sensor_max_age corrects this
      this.log('SAT sensor max age set back to 21600 s');
    }
    await this.publishSet('sat/indoor_temp', String(temp));
    this.log(`SAT Room Temperature sent by ${source}: ${temp}`);
    return true;
  }

  // SAT drops a humidity value after 30 minutes (fw 2.0.0 satUpdateComfort).
  // It only corrects the thermostat's room temperature with it (fw 2.0.0 satGetRoomTemp).
  async setSatHumidity(humidity, source) {
    this.checkSatInControl();
    if (this.satEcho['/sat/thermal_comfort'] === false) throw Error(this.homey.__('errors.thermalComfortOff'));
    this.checkSatRoomSource();
    if (this.satEcho['/sat/external_temp_enable']) throw Error(this.homey.__('errors.externalTempOn'));
    await this.publishSet('sat/humidity', String(Math.round(humidity)));
    this.log(`SAT Room Humidity sent by ${source}: ${humidity}`);
    return true;
  }

  // a BLE sensor and multi-area go before Homey's and the thermostat's room temperature (fw 2.0.0 satGetRoomTemp)
  checkSatRoomSource() {
    if (this.satEcho['/sat/ble_temp_valid']) throw Error(this.homey.__('errors.bleRoomTemp'));
    if (this.satEcho['/sat/multi_area_enable']) throw Error(this.homey.__('errors.multiAreaOn'));
  }

  // inputs below are only used while SAT controls the boiler
  checkSatInControl() {
    if (!this.settings.sat_control) throw Error(this.homey.__('errors.satDisabled'));
    if (!this.satInControl()) throw Error(this.homey.__('errors.thermostatInControl'));
  }

  // SAT prefers this over the boiler's outdoor sensor and drops it after 1 hour (fw 2.0.0 satResolveOutsideTemp)
  async setSatOutdoorTemp(temp, source) {
    this.checkSatInControl();
    if (temp <= -50 || temp >= 100) throw Error(this.homey.__('errors.outOfRange'));
    await this.publishSet('sat/outdoor_temp', String(temp));
    this.log(`SAT Outdoor Temperature sent by ${source}: ${temp}`);
    return true;
  }

  async setSatWindow(window, source) {
    this.checkSatInControl();
    await this.sendSatWindow(window);
    this.log(`SAT window sent by ${source}: ${window}`);
    return true;
  }

  // SAT ignores sat/window while its window detection is off (fw 2.0.0 satHandleWindow)
  async sendSatWindow(window) {
    if (!this.satWindowDetection) {
      await this.publishSet('sat/window_detection', 'true');
      this.satWindowDetection = true; // the retained sat/window_detection_enable corrects this
      this.log('SAT window detection enabled');
    }
    await this.publishSet('sat/window', window === 'open' ? 'open' : 'closed');
  }

  async setSatPvSurplus(watts, source) {
    this.checkSatInControl();
    const surplus = await this.sendSatPvSurplus(watts);
    this.log(`SAT PV surplus sent by ${source}: ${surplus}`);
    return true;
  }

  // the surplus only acts while PV boost is on; SAT refuses values outside 0-50000 W (fw 2.0.0 satHandlePvSurplus)
  async sendSatPvSurplus(watts) {
    if (!this.satPvBoost) {
      await this.publishSet('sat/pv_boost_enabled', 'true');
      this.satPvBoost = true; // the retained sat/pv_boost_enabled corrects this
      this.log('SAT PV boost enabled');
    }
    const surplus = Math.round(Math.min(Math.max(watts, 0), 50000));
    await this.publishSet('sat/pv_surplus_w', String(surplus));
    return surplus;
  }

  // 'thermostat' disables SAT; the OTGW then hands the boiler back to the thermostat (fw satDisable, CS=0)
  async setHeatingControl(control, source) {
    if (!this.settings.sat_control) throw Error(this.homey.__('errors.satDisabled'));
    await this.publishSet('sat/enabled', String(control === 'sat'));
    this.log(`Heating control set by ${source} to ${control}`);
    return true;
  }

  // a trip leaves SAT enabled while the thermostat controls (fw satDisable), so Homey switches it off too
  onSatTripped() {
    if (!this.hasCapability('heating_control') || this.getCapabilityValue('heating_control') === 'thermostat') return;
    this.log('SAT safety trip: heating control set to thermostat');
    this.heatingControlSwitched('thermostat');
    this.setCapability('heating_control', 'thermostat');
    this.setHeatingControl('thermostat', 'safety trip').catch((error) => this.error(error));
  }

  // the SAT setting is opt-in, and switched off when the firmware goes below 2
  async onFirmwareVersion(version) {
    if (!(major(version) >= 2)) {
      // a downgraded gateway can leave its retained sat/enabled on the broker
      this.supportChanged(this.support.setSat(false));
      if (this.getSettings().sat_control) {
        this.log(`firmware ${version} has no SAT: disabling the SAT setting`);
        await this.applySetup({ firmware_otgw: version, sat_control: false });
        return;
      }
    }
    this.setSetting('firmware_otgw', version);
  }

  // a value set from the device UI is stored before the gateway confirms it, so both paths call this
  heatingControlSwitched(control) {
    const current = this.getCapabilityValue('heating_control');
    if (current === null || current === control) return;
    this.homey.flow.getDeviceTriggerCard('heating_control_switched')
      .trigger(this, {}, { source: control })
      .catch((error) => this.error(error));
  }

  async setSatPreset(preset, source) {
    if (!this.settings.sat_control) throw Error(this.homey.__('errors.satDisabled'));
    if (!this.satInControl()) throw Error(this.homey.__('errors.thermostatInControl'));
    await this.publishSet('sat/preset', preset);
    this.log(`SAT preset set by ${source} to ${preset}`);
    return true;
  }

  // the Room devices (SAT zones) of this gateway
  rooms(exceptId) {
    try {
      return this.homey.drivers.getDriver('room').getDevices()
        .filter((room) => room.getStoreValue('gateway') === this.getData().id && room.getData().id !== exceptId);
    } catch {
      return [];
    }
  }

  // SAT only runs extra rooms 1 to zone_count (fw 2.0.0 satZonePidAdvanceAll). Sent on every connect: older firmware has no
  // retained sat/zone_count (fw 2.0.0-beta.474+). Without rooms the count is left alone, unless the last room was deleted.
  // Zones another source fills count too.
  updateZoneCount(exceptId) {
    const zones = this.rooms(exceptId).map((room) => room.zone).filter(Boolean);
    if ((!zones.length && !exceptId) || !this.settings || !this.settings.sat_control || !this.client || !this.client.connected) return;
    const count = Math.max(0, ...zones, ...this.foreignZones());
    if (count === this.zoneCount) return;
    this.publishSet('sat/zone_count', String(count))
      .then(() => {
        this.zoneCount = count;
        this.log(`SAT zone count set to ${count}`);
      })
      .catch((error) => this.error(error));
  }

  // the boiler answered Unknown-DataId to a write of this MsgID (lib/Support.js)
  checkBoilerWrite(msgId) {
    if (this.support.boilerWrite(msgId) === Support.NO) throw Error(this.homey.__('errors.boilerNotSupported'));
  }

  async setMaxTargetTempBoiler(temp, source) {
    if (!this.settings.boiler_target_temp_control) throw Error(this.homey.__('errors.controlDisabled'));
    // a boiler that refuses SH= (MsgID 57) can still get the limit through SAT's own max
    const refused = this.support.boilerWrite(57) === Support.NO;
    if (!this.settings.sat_control) this.checkBoilerWrite(57);
    if (temp > this.settings.boiler_target_temp_max
      || temp < this.settings.boiler_target_temp_min) throw Error(this.homey.__('errors.outOfRange'));
    if (this.settings.sat_control) {
      // SAT sends its own max as SH= and caps it at 80 °C (fw 2.0.0 satMaxTSetSendStep), so it gets the same value
      if (this.satInControl() && temp > 80) throw Error(this.homey.__('errors.outOfRange'));
      await this.publishSet('sat/max_setpoint', String(Math.min(temp, 80)));
    }
    if (!refused) await this.publishCommand(`SH=${temp}`);
    this.log(`Boiler Target Temperature set by ${source} to ${temp}`);
    return true;
  }

  async setTargetTempDhw(temp, source) {
    if (!this.settings.dhw_target_temp_control) throw Error(this.homey.__('errors.controlDisabled'));
    this.checkBoilerWrite(56);
    // SAT then sends its own SW= on a change and after a restart (fw 2.0.0 satDhwSetpointSync)
    if (this.satRuns() && this.satEcho['/sat/dhw_enabled']) throw Error(this.homey.__('errors.satDhwOn'));
    if (temp > this.settings.dhw_target_temp_max
      || temp < this.settings.dhw_target_temp_min) throw Error(this.homey.__('errors.outOfRange'));
    await this.publishCommand(`SW=${temp}`);
    this.log(`DHW Target Temperature set by ${source} to ${temp}`);
    return true;
  }

  async setDhwBlock(onoff, source) {
    if (!this.settings.dhw_block_control) throw Error(this.homey.__('errors.controlDisabled'));
    await this.publishCommand(`BW=${1 * onoff}`);
    await this.publishCommand(`MW=${6 * onoff}`);
    this.log(`DHW blocking is set by ${source} to ${onoff}`);
    return true;
  }

  // available, unless the gateway lost the boiler
  async markAvailable() {
    if (this.linkLost) await this.setUnavailable(this.homey.__('status.boilerLinkLost'));
    else await this.setAvailable();
  }

  // alarm_problem.sat is on while any of its SAT topics reports a problem; the warning says which.
  // A retained value is the state at (re)connect, not a new problem: it does not fire the trigger.
  setSatProblem(topic, problem, retained) {
    const id = topic.split('/').pop();
    if (problem && !this.satProblems[topic] && !retained) {
      this.homey.flow.getDeviceTriggerCard('sat_problem')
        .trigger(this, { id, description: this.homey.__(`satProblem.${id}`) })
        .catch((error) => this.error(error));
    }
    this.satProblems[topic] = problem;
    const active = Object.keys(this.satProblems).filter((k) => this.satProblems[k] && SAT_PROBLEMS[k]);
    this.setCapability('alarm_problem.sat', active.length > 0);
    const warning = active.map((k) => this.homey.__(`satProblem.${k.split('/').pop()}`)).join(' ') || null;
    if (warning === this.satWarning) return;
    this.satWarning = warning;
    this.updateWarning();
  }

  // SAT's weather location (fw 2.0.0-beta.474+, retained, 0/0 = not set): filled from Homey, a warning when it is far from Homey
  checkSatLocation() {
    const { lat, lon } = this.satLocation;
    const homeyLat = this.homey.geolocation.getLatitude();
    const homeyLon = this.homey.geolocation.getLongitude();
    if (lat === undefined || lon === undefined || typeof homeyLat !== 'number' || typeof homeyLon !== 'number'
      || !this.settings.sat_control) return;
    let warning = null;
    if (lat === 0 && lon === 0) {
      if (!this.locationSent) {
        this.locationSent = true;
        Promise.all([
          this.publishSet('sat/weather_lat', homeyLat.toFixed(4)),
          this.publishSet('sat/weather_lon', homeyLon.toFixed(4)),
        ])
          .then(() => this.log('SAT location set from Homey'))
          .catch((error) => {
            this.locationSent = false;
            this.error(error);
          });
      }
    } else if (distanceKm(lat, lon, homeyLat, homeyLon) > LOCATION_FAR_KM) {
      warning = this.homey.__('warning.locationFar');
    }
    if (warning === this.locationWarning) return;
    this.locationWarning = warning;
    this.updateWarning();
  }

  // one device warning for SAT problems and a command that was not carried out
  updateWarning() {
    const warning = [this.satWarning, this.commandWarning, this.linkWarning, this.locationWarning].filter(Boolean).join(' ') || null;
    if (warning === this.warningText) return;
    this.warningText = warning;
    (warning ? this.setWarning(warning) : this.unsetWarning()).catch((error) => this.error(error));
  }

  // fw 1.7.10+ and 2.x publish a command the gateway gave up on or the PIC refused, e.g. 'TT=21' or 'ZZ=1 (NG)'
  onCommandDropped(command) {
    this.error(`Command not carried out: ${command}`);
    // only commands sent by Homey get a warning, e.g. 'SW=55 (NG)' after SW=55
    const name = command.split(' ')[0];
    const sent = (this.sentCommands || []).filter((c) => c.command === name && c.at > Date.now() - COMMAND_DROP_MS).pop();
    if (sent) {
      sent.dropped = true;
      this.commandWarning = this.homey.__('warning.commandDropped', { command: name });
      this.updateWarning();
    }
    this.homey.flow.getDeviceTriggerCard('command_dropped')
      .trigger(this, { command })
      .catch((error) => this.error(error));
  }

  async connectOTGW() {
    if (!this.settings.host) throw Error(this.homey.__('errors.noHost'));
    await this.endClient();
    this.climateCurrent = false;
    this.satProblems = {};
    this.satWarning = undefined;
    this.linkLost = false;
    this.satEnabled = false;
    this.satActive = false;
    this.boilerFault = undefined;
    this.pressureProblem = false;
    this.satEcho = {};
    this.satOutside = undefined;
    this.boilerOutside = null;
    this.zoneActive = {};
    this.zoneCount = undefined;
    this.satRoomSource = undefined;
    this.satLocation = {};
    this.sentZone = {};
    this.foreignSeen = {};
    this.locationWarning = null;
    this.fwOverrideVerdict = false;
    // the shown value stays until a source reports, for at most 1 h (sat/outside_temp is not retained)
    this.outsideSeed = { value: this.getCapabilityValue('measure_temperature.outside'), at: Date.now() };

    const handleMessage = (topic, message, packet) => {
      try {
        if (topic.startsWith(`${this.gwSetTopic}/sat/zone/`)) {
          this.onZoneWrite(topic.slice(this.gwSetTopic.length + 1), message.toString());
          return;
        }
        if (!topic.includes(this.gwValueTopic)) throw Error(`Unexpected topic ${topic}`);

        let short = topic.replace(this.gwValueTopic, '');
        if (short === '') short = '/'; // OTGW online/offline
        if (SAT_ECHOES.includes(short)) this.satEcho[short] = message.toString() === 'true';
        if (short === '/sat/external_temp_enable') {
          this.satExternalTemp = message.toString() === 'true';
          return;
        }
        if (short === '/sat/sensor_max_age') {
          this.satSensorMaxAge = Number(message.toString());
          return;
        }
        if (short === '/fault' || short === '/fault_indication') { // fw 2.x with legacy OT topics off: fault_indication
          this.boilerFault = message.toString() !== 'OFF';
          this.updateFault();
          return;
        }
        if (short === '/sat/pressure_health') { // ON: pressure too low, too high or dropping fast
          this.pressureProblem = message.toString() === 'ON';
          this.updateFault();
          return;
        }
        if (short === '/TrSet') this.thermostatSetpoint = Number(message.toString());
        if (short === '/sat/target') {
          this.satTarget = Number(message.toString());
          if (this.thermostatLink) this.thermostatLink.onSatTarget(this.satTarget);
        }
        if (short === '/sat/push_refused' && message.toString() === 'true') this.overrideRefused();
        if (short === '/sat/push_setpoint_enable') {
          this.satPushSetpoint = message.toString() === 'true';
          return;
        }
        if (short === '/sat/follow_thermostat_enable') {
          this.satFollowThermostat = message.toString() === 'true';
          return;
        }
        if (short === '/sat/room_source') {
          this.satRoomSource = message.toString();
          return;
        }
        if (short === '/sat/window_detection_enable') {
          this.satWindowDetection = message.toString() === 'true';
          return;
        }
        if (short === '/sat/zone_count') {
          this.zoneCount = Number(message.toString()); // not answered: two Homeys on one OTGW would keep overwriting each other
          this.rooms().forEach((room) => room.updateState());
          return;
        }
        if (short === '/sat/weather_lat' || short === '/sat/weather_lon') {
          this.satLocation[short === '/sat/weather_lat' ? 'lat' : 'lon'] = Number(message.toString());
          this.checkSatLocation();
          return;
        }
        if (short === '/otgw-firmware/thermostat/override_refused') {
          this.fwOverrideVerdict = true;
          this.homey.clearTimeout(this.overrideTimer);
          this.overrideRefused(message.toString() === 'true');
          return;
        }
        const zone = short.match(/^\/sat\/zone\/(\d)\/active$/);
        if (zone) {
          this.zoneActive[zone[1]] = message.toString() === 'true';
          this.rooms().forEach((room) => room.updateState());
          return;
        }
        if (short === '/sat/pv_boost_enabled') {
          this.satPvBoost = message.toString() === 'true';
          return;
        }
        // no boiler reply for 30 s (SAT): the device is unavailable, like a lost connection
        if (short === '/sat/ot_link_lost') {
          this.linkLost = message.toString() === 'true';
          if (!this.initializing) this.markAvailable().catch((error) => this.error(error));
          return;
        }
        if (short === '/otgw-firmware/boiler/supported_msgids') {
          this.supportChanged(this.support.setBoilerSupported(message.toString()));
          return;
        }
        if (short === '/otgw-firmware/thermostat/sent_msgids') {
          this.supportChanged(this.support.setThermostatSent(message.toString()));
          return;
        }
        if (short === '/otgw-firmware/boiler/unsupported_msgids') {
          this.supportChanged(this.support.setBoilerUnsupported(message.toString()));
          return;
        }
        // MsgID 9 is read by the thermostat: it accepts a room setpoint override (TT=)
        if (short === '/TrOverride') {
          this.supportChanged(this.support.noteThermostatRead(9));
          return;
        }
        if (short === '/sat/enabled' && !(major(this.getSettings().firmware_otgw) < 2)) {
          const changed = this.support.setSat(true);
          if (!this.settings.sat_control && !this.initializing) {
            this.setStoreValue('support', this.support.toJSON())
              .then(() => this.restartDevice(1000))
              .catch((error) => this.error(error));
          } else this.supportChanged(changed);
        }
        if (short === '/otgw-firmware/command_dropped') {
          this.onCommandDropped(message.toString());
          return;
        }
        if (short === '/Toutside' || short === '/sat/outside_temp') {
          const value = Number(message.toString());
          if (!Number.isFinite(value)) return;
          if (short === '/Toutside') this.boilerOutside = { value, at: Date.now() };
          else if (this.satRuns()) this.satOutside = { value, at: Date.now() };
          this.updateOutsideTemp();
          return;
        }
        if (short === '/sat/enabled' || short === '/sat/active') this.onSatState(short, message.toString() === 'true');
        if (SAT_PROBLEMS[short] !== undefined) {
          const problem = message.toString() === 'true';
          if (short === '/sat/safety_tripped' && problem) this.onSatTripped();
          this.setSatProblem(short, problem, packet && packet.retain);
          return;
        }
        if (short === '/sat/climate_current') this.climateCurrent = true;
        if (short === '/Tr') this.thermostatTr = { value: Number(message.toString()), at: Date.now() };
        if (short === '/Tr' && this.climateCurrent) return;
        const mapFunc = map[short];
        if (!mapFunc) return;
        // target_temperature follows SAT or the thermostat, never both
        if (short === (this.satInControl() ? '/TrSet' : '/sat/target')) return;
        const capVal = mapFunc(message.toString());
        if (capVal[0] === 'heating_control' && this.hasCapability('heating_control')) this.heatingControlSwitched(capVal[1]);
        if (capVal[0] === 'firmware_otgw') {
          this.onFirmwareVersion(capVal[1]).catch((error) => this.error(error));
          return;
        }

        if (topic.includes('version')) {
          this.setSetting(capVal[0], capVal[1]);
          return;
        }
        this.setCapability(capVal[0], capVal[1]);
      } catch (error) {
        this.error(error);
      }
    };

    const subscribeTopics = async () => {
      try {
        this.log(`Subscribing to ${this.gwValueTopic}/#`);
        this.zoneCount = undefined; // before subscribing: the retained sat/zone_count can arrive before the suback
        await this.client.subscribeAsync([`${this.gwValueTopic}/#`, `${this.gwSetTopic}/sat/zone/+/+`]);
        this.updateZoneCount();
        if (this.mainRoom) this.mainRoom.scheduleConfigure();
        if (!this.initializing) await this.markAvailable();
        this.log('mqtt subscriptions ok');
      } catch (error) {
        this.error(error);
      }
    };

    this.log('connecting to MQTT', this.driver.redact(this.settings));
    const client = await this.driver.connectMQTT(this.settings);
    if (this.stopped) {
      await client.endAsync(true).catch((error) => this.error(error));
      throw Error('Device was removed');
    }
    this.client = client;
    const isCurrent = () => this.client === client;
    // mqtt.js reconnects and resubscribes by itself, so connection events only reflect availability
    client
      .on('error', (error) => this.error(error))
      .on('offline', () => {
        this.log('mqtt broker is offline');
        if (isCurrent()) this.setUnavailable(this.homey.__('status.brokerOffline')).catch(this.error);
      })
      .on('reconnect', () => this.log('mqtt is trying to reconnect'))
      .on('close', () => {
        this.log('mqtt closed (disconnected)');
        if (isCurrent()) this.setUnavailable(this.homey.__('status.disconnected')).catch(this.error);
      })
      .on('end', () => this.log('mqtt client ended'))
      .on('connect', () => {
        if (isCurrent()) subscribeTopics().catch(this.error);
      })
      .on('message', (topic, message, packet) => {
        if (isCurrent()) handleMessage(topic, message, packet);
      });
    if (client.connected) await subscribeTopics();
  }

  registerListeners() {
    if (this.listenersSet) return;
    this.log('registering listeners');

    this.registerCapabilityListener('target_temperature', (temp) => this.setTargetTempRoom(temp, 'app'));
    this.registerCapabilityListener('target_temperature.dhw', (temp) => this.setTargetTempDhw(temp, 'app'));
    this.registerCapabilityListener('target_temperature.boiler_max', (temp) => this.setMaxTargetTempBoiler(temp, 'app'));
    this.registerCapabilityListener('dhw_block_onoff', (onoff) => this.setDhwBlock(onoff, 'app'));
    this.registerCapabilityListener('heating_control', async (control) => {
      await this.setHeatingControl(control, 'app');
      this.heatingControlSwitched(control);
    });
    this.registerCapabilityListener('sat_preset', (preset) => this.setSatPreset(preset, 'app'));
    this.listenersSet = true;
  }

}

module.exports = MyDevice;
