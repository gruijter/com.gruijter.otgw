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

const RETRY_MS = 60 * 1000;
const SETTLE_MS = 5 * 1000; // only the last of quick target changes goes out
const SAME_C = 0.25; // as SAT's echo test of a TC= (fw 2.0.0 satFollowThermostatDecide)

// The wall thermostat as a device in Homey (setting room_target_device), for a thermostat that does not take a
// setpoint from the OTGW. A target set in Homey goes to it; while SAT controls, every SAT target goes to it too.
// A SAT target equal to the thermostat's own setpoint came from the thermostat (SAT follows its dial) and is not sent back.
class ThermostatLink {

  constructor(device) {
    this.device = device;
    this.homey = device.homey;
  }

  get active() {
    return !!this.device.settings.room_target_device;
  }

  start() {
    this.stop();
    if (!this.active) return;
    const { homey } = this;
    const id = this.device.settings.room_target_device;
    const { gen } = this;
    const run = async () => {
      const { api } = homey.app;
      if (!api) throw Error('Homey API not ready');
      const device = await api.devices.getDevice({ id });
      if (gen !== this.gen) return;
      const cap = DeviceLink.pick(device.capabilities, 'target_temperature');
      if (!cap) throw Error('linked thermostat has no target_temperature');
      this.link = new DeviceLink(this.device, {
        deviceId: id, capability: cap, onValue: () => {}, resendMs: 10 * 60 * 1000,
      });
      await this.link.start();
    };
    const start = () => {
      run().catch((error) => {
        if (gen !== this.gen) return;
        this.device.error('thermostat link:', error.message);
        if (this.link) this.link.stop();
        this.link = null;
        this.retryTimer = homey.setTimeout(start, RETRY_MS);
      });
    };
    start();
  }

  stop() {
    this.gen = (this.gen || 0) + 1;
    this.homey.clearTimeout(this.retryTimer);
    this.homey.clearTimeout(this.settleTimer);
    if (this.link) this.link.stop();
    this.link = null;
  }

  // a target set in Homey while the thermostat controls
  async set(temp) {
    if (!this.link || !this.link.available) throw Error(this.homey.__('errors.thermostatLink'));
    await this.send(temp);
  }

  async send(temp) {
    try {
      await this.link.set(temp);
      this.device.setLinkWarning(null);
    } catch (error) {
      this.device.setLinkWarning(this.homey.__('warning.thermostatLink'));
      throw error;
    }
  }

  // sat/target (retained, also after a change in the web UI, by a preset or an open window)
  onSatTarget(target) {
    const d = this.device;
    // only a change: a repeat (retained after a reconnect, SAT's 7-11 min heartbeat) would undo a thermostat
    // change that SAT has not adopted yet (it waits for two MsgID 16 frames, up to 80 s)
    const last = this.lastSatTarget;
    this.lastSatTarget = target;
    if (last === undefined || target === last) return;
    if (!this.active || !d.settings.sat_control || d.settings.sat_thermostat_follows === false) return;
    if (!d.satInControl() || !Number.isFinite(target)) return;
    this.homey.clearTimeout(this.settleTimer);
    this.settleTimer = this.homey.setTimeout(() => {
      const own = d.thermostatSetpoint;
      if (typeof own === 'number' && Math.abs(target - own) <= SAME_C) return;
      if (!this.link) return;
      this.send(target)
        .then(() => d.log(`SAT target ${target} sent to ${this.link.name}`))
        .catch((error) => d.error('thermostat link:', error.message));
    }, SETTLE_MS);
  }

}

module.exports = ThermostatLink;
