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

const MAX_ZONES = 4; // SAT_MAX_ZONES (fw 2.0.0)
const HEATING_CLASSES = ['thermostat', 'heater', 'radiator'];

// the base capability, else its first sub-capability (e.g. target_temperature.local of a zigbee2mqtt valve)
const pick = (caps, base) => (caps.includes(base) ? base : caps.find((c) => c.startsWith(`${base}.`)));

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

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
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
        device: d, tempCap: pick(d.capabilities || [], 'measure_temperature'), targetCap: pick(d.capabilities || [], 'target_temperature'),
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
        }));
    });
    // thermostats and valves first
    return list
      .sort((a, b) => (b.heating - a.heating) || a.name.localeCompare(b.name))
      .map(({ heating, ...device }) => device);
  }

}

module.exports = RoomDriver;
