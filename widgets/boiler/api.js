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

const CAPABILITIES = [
  'measure_temperature', 'target_temperature',
  'measure_temperature.boiler', 'measure_temperature.boiler_target', 'measure_temperature.return',
  'measure_temperature.dhw', 'target_temperature.dhw', 'measure_water.dhw',
  'measure_pressure.ch', 'meter_burner_modulation',
  'ch_onoff', 'dhw_onoff', 'flame_onoff', 'alarm_fault', 'alarm_offline',
  'heating_control', 'sat_mode', 'measure_temperature.outside',
];

// the widget sends Homey's device UUID, which only the undocumented device.__id holds (com.kia_hyundai, verified live)
const findDevice = (homey, id) => {
  const devices = homey.drivers.getDriver('otgw').getDevices();
  if (!id) return devices[0] || null;
  return devices.find((d) => String(d.__id) === String(id) || d.getData().id === id)
    || (devices.length === 1 ? devices[0] : null);
};

module.exports = {
  async getBoiler({ homey, query }) {
    const device = findDevice(homey, query && query.deviceId);
    if (!device) return null;
    const values = {};
    CAPABILITIES.forEach((cap) => {
      values[cap] = device.hasCapability(cap) ? device.getCapabilityValue(cap) : null;
    });
    // the Extra rooms (SAT zones) of this boiler
    let rooms = [];
    try {
      rooms = homey.drivers.getDriver('room').getDevices()
        .filter((room) => room.getStoreValue('gateway') === device.getData().id)
        .sort((a, b) => a.getStoreValue('zone') - b.getStoreValue('zone'))
        .map((room) => ({
          name: room.getName(),
          temp: room.getCapabilityValue('measure_temperature'),
          target: room.getCapabilityValue('target_temperature'),
          available: room.getAvailable(),
        }));
    } catch {
      rooms = [];
    }
    return {
      name: device.getName(),
      rooms,
      available: device.getAvailable(),
      values,
      history: device.history || [],
      warning: device.warningText || null,
      problem: device.linkLost ? homey.__('status.boilerLinkLost') : null,
    };
  },
};
