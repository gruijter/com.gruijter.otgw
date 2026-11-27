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

  gatewayById(gatewayId) {
    try {
      return this.homey.drivers.getDriver('otgw').getDevices().find((gw) => gw.getData().id === gatewayId) || null;
    } catch {
      return null;
    }
  }

  // the zone of a room, claimed at its start. Synchronous, so two rooms that start together cannot take the same zone.
  // A zone already held by another room here gives the first free one; null when all are taken.
  claimZone(room) {
    this.claims = this.claims || {};
    const gatewayId = room.getStoreValue('gateway');
    const held = this.claims[gatewayId] || (this.claims[gatewayId] = {});
    const { id } = room.getData();
    let zone = room.getStoreValue('zone');
    if (!zone || (held[zone] && held[zone] !== id)) {
      const gw = this.gatewayById(gatewayId);
      const foreign = gw ? gw.foreignZones() : [];
      zone = null;
      for (let z = 1; z <= MAX_ZONES && !zone; z += 1) if (!held[z] && !foreign.includes(z)) zone = z;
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

  // the zones of each OTGW with SAT: free, used by a room on this Homey, or filled by another source
  zoneList() {
    return this.satGateways().map((gw) => {
      const gatewayId = gw.getData().id;
      const foreign = gw.foreignZones();
      const rooms = this.getDevices().filter((r) => r.getStoreValue('gateway') === gatewayId);
      const zones = [];
      for (let zone = 1; zone <= MAX_ZONES; zone += 1) {
        const room = rooms.find((r) => r.getStoreValue('zone') === zone);
        let state = 'free';
        if (room) state = 'own';
        else if (foreign.includes(zone)) state = 'foreign';
        zones.push({ zone, state, room: room ? room.getName() : null });
      }
      return { id: gatewayId, name: gw.getName(), zones };
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onPair(session) {
    let choice = null;
    // noSat: no OTGW with SAT (fw 2); satOff: SAT is there, but the thermostat controls the heating now
    session.setHandler('status', async () => {
      const gateways = this.satGateways();
      if (!gateways.length) return 'noSat';
      return gateways.some((gw) => gw.satInControl()) ? 'ok' : 'satOff';
    });
    session.setHandler('zones', async () => this.zoneList());
    session.setHandler('select_zone', async (selected) => {
      choice = selected;
    });
    session.setHandler('list_devices', () => this.onPairListDevices(choice));
  }

  // the thermostats and valves for the chosen zone; a zone filled by another source can also just follow that source
  async onPairListDevices(choice) {
    const { api } = this.homey.app;
    if (!api) throw Error(this.homey.__('room.apiNotReady'));
    const gw = choice && this.gatewayById(choice.gatewayId);
    if (!gw) throw Error(this.homey.__('room.noSatGateway'));
    const gatewayId = gw.getData().id;
    const { zone } = choice;
    const settings = { view_gateway: gw.getName(), view_zone: String(zone) };

    const linked = this.getDevices().filter((r) => r.getStoreValue('gateway') === gatewayId).map((r) => r.getStoreValue('linked'));
    const list = Object.values(await api.devices.getDevices({ $timeout: 15000 }))
      .filter((d) => !String(d.driverId).includes(this.homey.manifest.id) && !linked.includes(d.id))
      .map((device) => ({
        device, tempCap: DeviceLink.pick(device.capabilities, 'measure_temperature'), targetCap: DeviceLink.pick(device.capabilities, 'target_temperature'),
      }))
      .filter((d) => d.tempCap && d.targetCap)
      .map(({ device, tempCap, targetCap }) => ({
        heating: HEATING_CLASSES.includes(device.class),
        name: device.name,
        data: { id: `${gatewayId}-${device.id}` },
        store: {
          gateway: gatewayId, linked: device.id, zone, tempCap, targetCap,
        },
        settings: { ...settings, view_source: device.name },
      }))
      // thermostats and valves first
      .sort((a, b) => (b.heating - a.heating) || a.name.localeCompare(b.name))
      .map(({ heating, ...device }) => device);
    if (gw.foreignZones().includes(zone)) {
      list.unshift({
        name: this.homey.__('room.followName', { zone }),
        data: { id: `${gatewayId}-zone${zone}` },
        store: { gateway: gatewayId, linked: null, zone },
        settings: { ...settings, view_source: this.homey.__('room.otherSource') },
      });
    }
    return list;
  }

}

module.exports = RoomDriver;
