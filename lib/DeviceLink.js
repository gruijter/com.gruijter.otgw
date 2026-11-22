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

const RESEND_MS = 60 * 1000; // SAT drops an area or zone value after 5 min
const MAX_AGE_MS = 60 * 60 * 1000; // as SAT_SENSOR_MAX_AGE in the device
const REFRESH_MS = 10 * 60 * 1000;

// Follows one capability of another Homey device (homey-api) and passes its value to onValue, again
// every resendMs. Stops repeating maxAgeMs after the device last reported, or while it is unavailable.
class DeviceLink {

  constructor(owner, {
    deviceId, capability, onValue, resendMs = RESEND_MS, maxAgeMs = MAX_AGE_MS,
  }) {
    this.owner = owner;
    this.deviceId = deviceId;
    this.capability = capability;
    this.onValue = onValue;
    this.resendMs = resendMs;
    this.maxAgeMs = maxAgeMs;
  }

  async start() {
    this.stop();
    const { api } = this.owner.homey.app;
    if (!api) throw Error('Homey API not ready');
    const device = await api.devices.getDevice({ id: this.deviceId });
    const cap = device && device.capabilitiesObj && device.capabilitiesObj[this.capability];
    if (!cap) throw Error(`linked device has no ${this.capability}`);
    this.name = device.name;
    this.available = device.available !== false;
    this.instance = device.makeCapabilityInstance(this.capability, (value) => this.received(value, Date.now()));
    this.lastRefresh = Date.now();
    this.timer = this.owner.homey.setInterval(() => this.tick(), this.resendMs);
    this.received(cap.value, Date.parse(cap.lastUpdated) || 0);
  }

  stop() {
    if (this.timer) this.owner.homey.clearInterval(this.timer);
    if (this.instance) this.instance.destroy();
    this.timer = null;
    this.instance = null;
  }

  // the current value, or null when the device is unavailable or has not reported within maxAgeMs
  get value() {
    if (!this.available || this.lastValue == null) return null;
    return Date.now() - this.lastSeen <= this.maxAgeMs ? this.lastValue : null;
  }

  // writes to the linked device; the echo of this write does not reach onValue (homey-api transactionId)
  async set(value) {
    if (!this.instance) throw Error('device link not started');
    await this.instance.setValue(value);
    this.lastValue = value;
    this.lastSeen = Date.now();
  }

  received(value, time) {
    this.lastValue = value;
    this.lastSeen = time;
    this.pass();
  }

  async tick() {
    if (Date.now() - this.lastRefresh >= REFRESH_MS) await this.refresh();
    this.pass();
  }

  // availability and lastUpdated come only with a fresh device read
  async refresh() {
    this.lastRefresh = Date.now();
    try {
      const device = await this.owner.homey.app.api.devices.getDevice({ id: this.deviceId, $cache: false });
      const cap = device && device.capabilitiesObj && device.capabilitiesObj[this.capability];
      this.available = !!cap && device.available !== false;
      const updated = cap && Date.parse(cap.lastUpdated);
      if (updated > this.lastSeen) this.lastSeen = updated;
    } catch (error) {
      this.available = false; // a deleted device ends here too
      this.owner.error(`device link ${this.name || this.deviceId}:`, error.message);
    }
  }

  pass() {
    const { value } = this;
    if (value == null) return;
    Promise.resolve()
      .then(() => this.onValue(value))
      .catch((error) => this.owner.error(`device link ${this.name || this.deviceId}:`, error.message));
  }

  // the base capability, else its first sub-capability (e.g. target_temperature.local of a zigbee2mqtt valve)
  static pick(caps, base) {
    return (caps || []).includes(base) ? base : (caps || []).find((c) => c.startsWith(`${base}.`));
  }

  // devices of other apps with this capability: [{ id, name, cap, device }], by name
  static async findDevices(homey, base, filter = () => true) {
    const { api } = homey.app;
    if (!api) throw Error(homey.__('room.apiNotReady'));
    return Object.values(await api.devices.getDevices({ $timeout: 15000 }))
      .filter((d) => !String(d.driverId).includes(homey.manifest.id))
      .map((d) => ({
        id: d.id, name: d.name, cap: DeviceLink.pick(d.capabilities, base), device: d,
      }))
      .filter((d) => d.cap && filter(d.device))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

}

module.exports = DeviceLink;
