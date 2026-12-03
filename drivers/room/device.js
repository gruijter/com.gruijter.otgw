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

const { Device } = require('homey');
const DeviceLink = require('../../lib/DeviceLink');

const RETRY_MS = 60 * 1000;
const MAX_ZONES = 4; // SAT_MAX_ZONES (fw 2.0.0)
const CLASH_MS = 10 * 60 * 1000;
const STATE_MS = 60 * 1000;
// what SAT accepts for a zone (fw 2.0.0 satHandleZoneRoomTemp, satHandleZoneSetpoint)
const ROOM_TEMP = { min: -10, max: 50 };
const SETPOINT = { min: 5, max: 30 };

const within = (value, { min, max }) => typeof value === 'number' && value >= min && value <= max;

// One SAT zone (store: gateway, linked, zone). Temperature and target come from the linked thermostat
// or valve and go to sat/zone/<zone>/room_temp and /setpoint, again every minute: SAT drops a zone
// after zone_timeout_s (default 300 s). A target set on this device is written to the linked device.
// Without a linked device (linked null) the room follows a zone that another source fills, and only sends a target set here.
class RoomDevice extends Device {

  async onInit() {
    this.gatewayId = this.getStoreValue('gateway');
    this.linkedId = this.getStoreValue('linked');
    this.follow = !this.linkedId;
    this.zone = this.driver.claimZone(this);
    if (this.zone && this.zone !== this.getStoreValue('zone')) await this.setStoreValue('zone', this.zone);
    this.tempCap = this.getStoreValue('tempCap') || 'measure_temperature';
    this.targetCap = this.getStoreValue('targetCap') || 'target_temperature';
    // not a thermostat, so Homey Climate does not show the linked valve twice
    if (this.getClass() !== 'sensor') await this.setClass('sensor');
    this.registerCapabilityListener('target_temperature', (value) => this.setTarget(value));
    this.stateTimer = this.homey.setInterval(() => {
      this.updateState();
      const gw = this.gateway();
      if (gw) gw.updateZoneCount(); // a zone another source stopped filling no longer counts
    }, STATE_MS);
    await this.start();
    this.log(`Room ${this.getName()} has been initialized as zone ${this.zone}`);
  }

  async start() {
    this.homey.clearTimeout(this.retryTimer);
    this.stopLinks();
    this.starting = true;
    try {
      if (this.follow) {
        this.started = true;
        const gw = this.gateway();
        if (gw) gw.updateZoneCount();
        await this.showSource(gw);
        return;
      }
      const tempLink = new DeviceLink(this, {
        deviceId: this.linkedId, capability: this.tempCap, onValue: (value) => this.onRoomTemp(value),
      });
      const targetLink = new DeviceLink(this, {
        deviceId: this.linkedId, capability: this.targetCap, onValue: (value) => this.onTarget(value),
      });
      this.tempLink = tempLink;
      this.targetLink = targetLink;
      await tempLink.start();
      await targetLink.start();
      if (this.stopped) return;
      this.started = true;
      const gw = this.gateway();
      if (gw) gw.updateZoneCount();
      await this.showSource(gw);
    } catch (error) {
      if (this.stopped) return;
      this.error(error.message);
      this.stopLinks();
      this.retryTimer = this.homey.setTimeout(() => {
        this.start().catch((err) => this.error(err));
      }, RETRY_MS);
    } finally {
      this.starting = false;
      if (!this.stopped) this.updateState();
    }
  }

  stopLinks() {
    if (this.tempLink) this.tempLink.stop();
    if (this.targetLink) this.targetLink.stop();
    this.tempLink = null;
    this.targetLink = null;
    this.started = false;
  }

  // a start() still running then ends without retry
  stop() {
    this.stopped = true;
    this.driver.releaseZone(this);
    this.homey.clearTimeout(this.retryTimer);
    this.homey.clearInterval(this.stateTimer);
    this.stopLinks();
  }

  async onUninit() {
    this.stop();
  }

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onDeleted() {
    this.stop();
    const gw = this.gateway();
    if (gw) gw.updateZoneCount(this.getData().id);
    this.log('Room deleted', this.getName());
  }

  // read-only settings: the linked device, its OTGW and the zone number
  async showSource(gw) {
    const source = this.follow ? this.homey.__('room.otherSource') : this.tempLink.name || '';
    const view = { view_source: source, view_gateway: gw ? gw.getName() : '', view_zone: this.zone ? String(this.zone) : '' };
    const now = this.getSettings();
    if (Object.keys(view).some((key) => now[key] !== view[key])) await this.setSettings(view).catch((error) => this.error(error));
  }

  gateway() {
    try {
      return this.homey.drivers.getDriver('otgw').getDevices().find((gw) => gw.getData().id === this.gatewayId) || null;
    } catch {
      return null;
    }
  }

  // unavailable without its OTGW, while SAT is off or without the linked device; a warning while SAT leaves the zone out
  updateState() {
    if (this.starting) return; // start() checks when done
    const gw = this.gateway();
    if (!this.zone) this.retryZone(gw);
    let reason = null;
    if (!this.zone) reason = this.homey.__('room.roomsFull', { max: MAX_ZONES });
    else if (!gw) reason = this.homey.__('room.gatewayMissing');
    else if (!(gw.getSettings() || {}).sat_control) reason = this.homey.__('errors.satDisabled');
    else if (!gw.satInControl()) reason = this.homey.__('room.satOff');
    else if (this.follow && !gw.foreignZones().includes(this.zone)) reason = this.homey.__('room.sourceMissing');
    else if (!this.follow && (!this.started || this.tempLink.value === null)) reason = this.homey.__('room.linkMissing');
    if (reason !== this.unavailableReason) {
      this.unavailableReason = reason;
      this.log(reason ? `unavailable: ${reason}` : 'available');
      (reason ? this.setUnavailable(reason) : this.setAvailable()).catch((error) => this.error(error));
    }
    // sat/zone/<n>/active comes for zones 1 to zone_count (fw 2.0.0-beta.474+; before only with zone count > 1)
    this.notUsed = !reason && gw.zoneCount >= this.zone && (gw.zoneActive || {})[this.zone] === false;
    this.updateWarning();
  }

  // another source writes other values to this zone (OTGW device onZoneWrite)
  noteClash(input, value) {
    if (!this.clashAt || Date.now() - this.clashAt >= CLASH_MS) this.log(`another source writes ${input} ${value} to zone ${this.zone}`);
    this.clashAt = Date.now();
    this.updateWarning();
  }

  updateWarning() {
    const clash = this.clashAt && Date.now() - this.clashAt < CLASH_MS;
    const warning = [clash && this.homey.__('room.clash'), this.notUsed && this.homey.__('room.notUsed')].filter(Boolean).join(' ') || null;
    if (warning === (this.warningText || null)) return;
    this.warningText = warning;
    (warning ? this.setWarning(warning) : this.unsetWarning()).catch((error) => this.error(error));
  }

  // a room added while all zones were taken gets the first one that comes free
  retryZone(gw) {
    this.zone = this.driver.claimZone(this);
    if (!this.zone) return;
    this.log(`claimed zone ${this.zone}`);
    this.setStoreValue('zone', this.zone)
      .then(() => (this.tempLink || this.follow) && this.showSource(gw))
      .catch((error) => this.error(error));
    if (gw) gw.updateZoneCount();
  }

  // a value another source wrote to this zone (OTGW device onZoneWrite); a following room shows it
  onZoneValue(input, value) {
    if (!this.follow) return;
    const capability = input === 'room_temp' ? 'measure_temperature' : 'target_temperature';
    if (this.getCapabilityValue(capability) !== value) this.setCapabilityValue(capability, value).catch((error) => this.error(error));
    this.updateState();
  }

  async onRoomTemp(value) {
    if (this.getCapabilityValue('measure_temperature') !== value) await this.setCapabilityValue('measure_temperature', value);
    if (within(value, ROOM_TEMP)) await this.publish('room_temp', value);
  }

  async onTarget(value) {
    if (this.getCapabilityValue('target_temperature') !== value) await this.setCapabilityValue('target_temperature', value);
    if (within(value, SETPOINT)) await this.publish('setpoint', value);
  }

  async setTarget(value) {
    if (this.follow) {
      await this.publish('setpoint', value);
      this.log(`${this.getName()} target set to ${value}`);
      return;
    }
    if (!this.targetLink) throw Error(this.homey.__('room.linkMissing'));
    await this.targetLink.set(value);
    await this.publish('setpoint', value);
    this.log(`${this.getName()} target set to ${value}`);
  }

  // skipped while the OTGW cannot take it; updateState shows why
  async publish(input, value) {
    this.updateState();
    const gw = this.gateway();
    if (!gw || !(gw.getSettings() || {}).sat_control || !this.zone) return;
    await gw.publishSet(`sat/zone/${this.zone}/${input}`, String(value)).catch(() => {});
  }

}

module.exports = RoomDevice;
