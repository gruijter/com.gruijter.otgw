/*
Copyright 2023 - 2026, Robin de Gruijter (gruijter@hotmail.com)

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

const DeviceLink = require('./DeviceLink');

const MAX_AREAS = 4; // SAT_MAX_AREAS (fw 2.0.0)
const RESEND_MS = 60 * 1000; // SAT drops an area after 5 min (SAT_AREA_STALE_MS)
const SLOW_MS = 10 * 60 * 1000; // outdoor temp: SAT keeps it 1 h
const RETRY_MS = 60 * 1000;
const TR_MAX_AGE_MS = 60 * 60 * 1000;
const CONFIG_DELAY_MS = 5 * 1000; // the retained settings arrive first
const PV_MIN_MS = 20 * 1000; // a meter can report every second

// The Homey devices that feed SAT for the OTGW's own room (store 'links', chosen in repair):
// temps: sensors averaged with the thermostat (sat/area/0 = thermostat, 1-3 = sensors), windows,
// outdoor ('weather' or a sensor), pv (an energy meter, export = surplus) and pvLoad (the heat pump's power). Only runs with SAT.
class MainRoom {

  constructor(device) {
    this.device = device;
    this.homey = device.homey;
    this.links = [];
    this.intervals = [];
    this.timeouts = [];
  }

  get config() {
    return {
      thermostat: true, temps: [], windows: [], ...(this.device.getStoreValue('links') || {}),
    };
  }

  // the number of areas: the thermostat (when counted) plus the sensors
  areaCount(config = this.config) {
    return config.temps.length ? config.temps.length + (config.thermostat ? 1 : 0) : 0;
  }

  start() {
    this.stop();
    if (!this.device.settings.sat_control) return;
    const { config } = this;
    const first = config.thermostat ? 1 : 0;
    if (config.temps.length && config.thermostat) this.every(RESEND_MS, () => this.sendThermostat());
    config.temps.forEach((t, i) => this.follow(t, (value) => this.send(`sat/area/${first + i}`, value)));
    // all windows removed while one was open: SAT gets closed once
    const wasOpen = this.sentWindow === 'open';
    this.sentWindow = undefined;
    this.windowLinks = config.windows.map((w) => this.follow(w, () => this.onWindow(), { resendMs: SLOW_MS }));
    if (config.windows.length) this.every(SLOW_MS, () => this.onWindow()); // a window sensor that went unavailable counts as closed
    else if (wasOpen) this.onWindow();
    this.pvSentAt = 0;
    if (config.outdoor === 'weather') {
      const weather = () => {
        this.sendWeather().catch((error) => this.device.error(error));
      };
      weather();
      this.every(SLOW_MS, weather);
    } else if (config.outdoor) this.follow(config.outdoor, (value) => this.send('sat/outdoor_temp', value), { resendMs: SLOW_MS });
    this.pvLoad = null;
    if (config.pv && config.pvLoad) this.pvLoad = this.follow(config.pvLoad, () => {});
    if (config.pv) this.follow(config.pv, (watts) => this.sendPv(watts));
    this.scheduleConfigure();
  }

  // after a (re)connect; the count is not published back by the OTGW, so it is sent again
  scheduleConfigure() {
    this.sentCount = undefined;
    this.after(CONFIG_DELAY_MS, () => this.configure());
  }

  after(ms, fn) {
    const timer = this.homey.setTimeout(() => {
      this.timeouts = this.timeouts.filter((t) => t !== timer);
      fn();
    }, ms);
    this.timeouts.push(timer);
  }

  stop() {
    this.links.forEach((link) => link.stop());
    this.intervals.forEach((timer) => this.homey.clearInterval(timer));
    this.timeouts.forEach((timer) => this.homey.clearTimeout(timer));
    this.links = [];
    this.intervals = [];
    this.timeouts = [];
  }

  every(ms, fn) {
    this.intervals.push(this.homey.setInterval(fn, ms));
  }

  // a link that cannot start (Homey API not ready, device gone) tries again every minute
  follow({ id, cap }, onValue, options = {}) {
    const link = new DeviceLink(this.device, {
      deviceId: id, capability: cap, onValue, resendMs: RESEND_MS, ...options,
    });
    this.links.push(link);
    const start = () => {
      link.start().catch((error) => {
        this.device.error(`link ${id}:`, error.message);
        if (this.links.includes(link)) this.after(RETRY_MS, start);
      });
    };
    start();
    return link;
  }

  send(topic, value) {
    if (!this.device.settings.sat_control) return;
    this.device.publishSet(topic, String(value)).catch(() => {});
  }

  sendThermostat() {
    const tr = this.device.thermostatTr;
    if (tr && Date.now() - tr.at < TR_MAX_AGE_MS) this.send('sat/area/0', tr.value);
  }

  onWindow() {
    const window = (this.windowLinks || []).some((link) => link.value === true) ? 'open' : 'closed';
    if (!this.device.settings.sat_control) return;
    this.device.sendSatWindow(window)
      .then(() => {
        if (window !== this.sentWindow) this.device.log(`SAT window sent by Homey devices: ${window}`);
        this.sentWindow = window;
      })
      .catch(() => {});
  }

  // export plus what the heat pump already uses of it: without the load the surplus drops once it runs
  sendPv(gridWatts) {
    if (!this.device.settings.sat_control || Date.now() - this.pvSentAt < PV_MIN_MS) return;
    this.pvSentAt = Date.now();
    const load = (this.pvLoad && this.pvLoad.value) || 0;
    this.device.sendSatPvSurplus(Math.max(load - gridWatts, 0)).catch(() => {});
  }

  async sendWeather() {
    try {
      const weather = await this.homey.app.api.weather.getWeather();
      if (typeof weather.temperature === 'number') this.send('sat/outdoor_temp', weather.temperature);
    } catch (error) {
      this.device.error('Homey weather:', error.message);
    }
  }

  // averaged sensors: multi-area on with the count, and areas as room source. Undone once the sensors are removed.
  async configure() {
    const d = this.device;
    if (!d.settings.sat_control || !d.client || !d.client.connected) return;
    const count = this.areaCount();
    const set = async (topic, value, current) => {
      if (current === value) return;
      await d.publishSet(topic, value);
      d.log(`${topic} set to ${value}`);
    };
    try {
      // SAT on or off as chosen at pairing
      const satEnable = d.getStoreValue('satEnable');
      if (typeof satEnable === 'boolean') {
        await d.publishSet('sat/enabled', String(satEnable));
        d.log(`SAT ${satEnable ? 'switched on' : 'switched off'} as chosen at pairing`);
        await d.unsetStoreValue('satEnable');
      }
      if (count) {
        await set('sat/multi_area', 'true', d.satEcho['/sat/multi_area_enable'] ? 'true' : 'false');
        await set('sat/multi_area_count', String(count), this.sentCount);
        this.sentCount = String(count);
        await set('sat/room_source', 'areas', d.satRoomSource);
        await d.setStoreValue('areasSet', true);
      } else if (d.getStoreValue('areasSet')) {
        await set('sat/multi_area', 'false', d.satEcho['/sat/multi_area_enable'] ? 'true' : 'false');
        if (d.satRoomSource === 'areas') await set('sat/room_source', 'auto', d.satRoomSource);
        await d.setStoreValue('areasSet', false);
      }
      // the sync settings chosen in repair (lib/PairSetup.js); a thermostat in Homey replaces SAT's own TC= push
      const { room_target_device: device, sat_thermostat_follows: follows, sat_follows_thermostat: followed } = d.settings;
      const bool = (value) => (value ? 'true' : 'false');
      if (device || follows !== undefined) {
        await set('sat/push_setpoint', bool(!device && follows), d.satPushSetpoint === undefined ? undefined : bool(d.satPushSetpoint));
      }
      if (followed !== undefined) {
        await set('sat/follow_thermostat', bool(followed), d.satFollowThermostat === undefined ? undefined : bool(d.satFollowThermostat));
      }
    } catch (error) {
      d.error('SAT room sensors:', error.message);
    }
  }

  // the choices for the repair view, and the current links
  static async options(homey, config) {
    const [temps, windows, meters, loads] = await Promise.all([
      DeviceLink.findDevices(homey, 'measure_temperature'),
      DeviceLink.findDevices(homey, 'alarm_contact'),
      DeviceLink.findDevices(homey, 'measure_power', (d) => !!(d.energyObj && d.energyObj.cumulative)),
      DeviceLink.findDevices(homey, 'measure_power'),
    ]);
    const list = (devices) => devices.map(({ id, name, cap }) => ({ id, name, cap }));
    return {
      maxTemps: MAX_AREAS,
      config,
      temps: list(temps),
      windows: list(windows),
      meters: list(meters),
      loads: list(loads),
    };
  }

  // the links from the view's choice, checked against the device lists
  static async parse(homey, values = {}) {
    const opts = await MainRoom.options(homey);
    const one = (list, id) => list.find((d) => d.id === id) || null;
    const many = (list, ids) => (ids || []).map((id) => one(list, id)).filter(Boolean);
    const config = {
      thermostat: values.thermostat !== false,
      temps: many(opts.temps, values.temps),
      windows: many(opts.windows, values.windows),
      outdoor: values.outdoor === 'weather' ? 'weather' : one(opts.temps, values.outdoor),
      pv: one(opts.meters, values.pv),
      pvLoad: one(opts.loads, values.pvLoad),
    };
    const max = MAX_AREAS - (config.thermostat ? 1 : 0);
    if (config.temps.length > max) throw Error(homey.__('sensors.tooMany', { max }));
    return config;
  }

}

module.exports = MainRoom;
