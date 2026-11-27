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

const { Driver } = require('homey');
const DeviceLink = require('../../lib/DeviceLink');

const MAX_ZONES = 4; // SAT_MAX_ZONES (fw 2.0.0)
const HEATING_CLASSES = ['thermostat', 'heater', 'radiator'];

// A room is a SAT zone: an extra room next to the OTGW's own, with its own target and temperature,
// both taken from a thermostat or radiator valve in Homey.
class RoomDriver extends Driver {

  async onInit() {
    this.log('Room driver has been initialized');
  }

  // OTGW devices with SAT switched on
  satGateways() {
    return this.homey.drivers.getDriver('otgw').getDevices().filter((gw) => gw.getSettings().sat_control);
  }

  // lowest zone number not used by another room of this gateway, or null when all are taken
  freeZone(gatewayId, rooms = this.getDevices()) {
    const used = rooms.filter((r) => r.getStoreValue('gateway') === gatewayId).map((r) => r.getStoreValue('zone'));
    for (let zone = 1; zone <= MAX_ZONES; zone += 1) if (!used.includes(zone)) return zone;
    return null;
  }

  // the zone of a room, claimed at its start: rooms added in one pairing all bring the same free zone.
  // Synchronous, so two rooms that start together cannot take the same zone. Null when all zones are taken.
  claimZone(room) {
    this.claims = this.claims || {};
    const gatewayId = room.getStoreValue('gateway');
    const held = this.claims[gatewayId] || (this.claims[gatewayId] = {});
    const { id } = room.getData();
    let zone = room.getStoreValue('zone');
    if (!zone || (held[zone] && held[zone] !== id)) {
      zone = null;
      for (let z = 1; z <= MAX_ZONES && !zone; z += 1) if (!held[z]) zone = z;
    }
    if (zone) held[zone] = id;
    return zone;
  }

  releaseZone(room) {
    const held = (this.claims || {})[room.getStoreValue('gateway')] || {};
    Object.keys(held).forEach((zone) => {
      if (held[zone] === room.getData().id) delete held[zone];
    });
  }

  // after a room is deleted: a room without zone takes a free one, then the highest zones move down into the gaps
  compactZones(gatewayId, exceptId) {
    const rooms = this.getDevices().filter((r) => r.gatewayId === gatewayId && r.getData().id !== exceptId);
    rooms.filter((r) => !r.zone).forEach((r) => r.retryZone(r.gateway()));
    const held = (this.claims || {})[gatewayId] || {};
    for (;;) {
      let free = null;
      for (let z = 1; z <= MAX_ZONES && !free; z += 1) if (!held[z]) free = z;
      const top = rooms.filter((r) => r.zone).sort((a, b) => b.zone - a.zone)[0];
      if (!free || !top || top.zone < free) return;
      delete held[top.zone];
      held[free] = top.getData().id;
      top.moveZone(free);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onPair(session) {
    // noSat: no OTGW with SAT (fw 2); satOff: SAT is there, but the thermostat controls the heating now
    session.setHandler('status', async () => {
      const gateways = this.satGateways();
      if (!gateways.length) return 'noSat';
      return gateways.some((gw) => gw.satInControl()) ? 'ok' : 'satOff';
    });
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  async onPairListDevices() {
    const { api } = this.homey.app;
    if (!api) throw Error(this.homey.__('room.apiNotReady'));
    const gateways = this.satGateways();
    if (!gateways.length) throw Error(this.homey.__('room.noSatGateway'));
    const free = gateways.map((gw) => ({ gw, zone: this.freeZone(gw.getData().id) })).filter((g) => g.zone);
    if (!free.length) throw Error(this.homey.__('room.roomsFull', { max: MAX_ZONES }));

    const linked = this.getDevices().map((r) => `${r.getStoreValue('gateway')}/${r.getStoreValue('linked')}`);
    const devices = Object.values(await api.devices.getDevices({ $timeout: 15000 }))
      .filter((d) => !String(d.driverId).includes(this.homey.manifest.id))
      .map((d) => ({
        device: d, tempCap: DeviceLink.pick(d.capabilities, 'measure_temperature'), targetCap: DeviceLink.pick(d.capabilities, 'target_temperature'),
      }))
      .filter((d) => d.tempCap && d.targetCap);

    const list = [];
    free.forEach(({ gw, zone }) => {
      const gatewayId = gw.getData().id;
      devices
        .filter(({ device }) => !linked.includes(`${gatewayId}/${device.id}`))
        .forEach(({ device, tempCap, targetCap }) => list.push({
          heating: HEATING_CLASSES.includes(device.class),
          name: gateways.length > 1 ? `${device.name} (${gw.getName()})` : device.name,
          data: { id: `${gatewayId}-${device.id}` },
          store: {
            gateway: gatewayId, linked: device.id, zone, tempCap, targetCap,
          },
          settings: { view_source: device.name, view_gateway: gw.getName(), view_zone: String(zone) },
        }));
    });
    // thermostats and valves first
    return list
      .sort((a, b) => (b.heating - a.heating) || a.name.localeCompare(b.name))
      .map(({ heating, ...device }) => device);
  }

}

module.exports = RoomDriver;
