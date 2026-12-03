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
const REFRESH_MS = 10 * 60 * 1000;

// Follows one capability of another Homey device (homey-api) and passes its value to onValue, again
// every resendMs. A device that reports only on change keeps its last value; it stops while unavailable.
class DeviceLink {

  constructor(owner, {
    deviceId, capability, onValue, resendMs = RESEND_MS,
  }) {
    this.owner = owner;
    this.deviceId = deviceId;
    this.capability = capability;
    this.onValue = onValue;
    this.resendMs = resendMs;
  }

  // resolves without starting when stop() runs meanwhile
  async start() {
    this.stop();
    const { gen } = this;
    const { api } = this.owner.homey.app;
    if (!api) throw Error('Homey API not ready');
    const device = await api.devices.getDevice({ id: this.deviceId });
    if (gen !== this.gen) return;
    const cap = device && device.capabilitiesObj && device.capabilitiesObj[this.capability];
    if (!cap) throw Error(`linked device has no ${this.capability}`);
    this.name = device.name;
    this.available = device.available !== false;
    // a reported value means the device is back
    this.instance = device.makeCapabilityInstance(this.capability, (value) => {
      this.available = true;
      this.received(value);
    });
    this.lastRefresh = Date.now();
    this.timer = this.owner.homey.setInterval(() => this.tick(), this.resendMs);
    this.received(cap.value);
  }

  stop() {
    this.gen = (this.gen || 0) + 1;
    if (this.timer) this.owner.homey.clearInterval(this.timer);
    if (this.instance) this.instance.destroy();
    this.timer = null;
    this.instance = null;
  }

  // the current value, or null when the device is unavailable
  get value() {
    return this.available && this.lastValue != null ? this.lastValue : null;
  }

  // writes to the linked device; the echo of this write does not reach onValue (homey-api transactionId)
  async set(value) {
    if (!this.instance) throw Error('device link not started');
    await this.instance.setValue(value);
    this.lastValue = value;
  }

  received(value) {
    this.lastValue = value;
    this.pass();
  }

  async tick() {
    if (Date.now() - this.lastRefresh >= REFRESH_MS) await this.refresh();
    this.pass();
  }

  // availability comes only with a fresh device read
  async refresh() {
    this.lastRefresh = Date.now();
    try {
      const device = await this.owner.homey.app.api.devices.getDevice({ id: this.deviceId, $cache: false });
      const cap = device && device.capabilitiesObj && device.capabilitiesObj[this.capability];
      this.available = !!cap && device.available !== false;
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
