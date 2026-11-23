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

// The settings page only shows labels: view_<id> holds the text of setting <id>, which is changed
// via pair or repair (lib/PairSetup.js). The settings themselves are not in the manifest.
const PairSetup = require('./PairSetup');

const PREFIX = 'view_';
const MQTT_IDS = ['host', 'port', 'tls', 'username', 'password', 'topic'];
const IDS = [...MQTT_IDS, ...PairSetup.IDS];

const textOf = (homey, settings, support, id) => {
  const value = settings[id];
  const def = PairSetup.DEFS[id];
  if (id === 'password') return value ? '••••' : '-';
  if (id === 'tls') return homey.__(value ? 'settings_view.on' : 'settings_view.off');
  if (id === 'room_target_via') return PairSetup.viaText(homey, settings);
  if (!def) return value === undefined || value === null || value === '' ? '-' : String(value);
  if (def.showIf && settings[def.showIf] !== true) return '-';
  if (def.type === 'checkbox') {
    if (value !== true && !PairSetup.offered(support, settings, id)) return homey.__('settings_view.not_available');
    return homey.__(value === true ? 'settings_view.on' : 'settings_view.off');
  }
  return value === undefined || value === null ? '-' : String(value);
};

// view_<id> texts for these settings, e.g. for the settings of a new device
const texts = (homey, settings, support) => Object.fromEntries(IDS
  .map((id) => [`${PREFIX}${id}`, textOf(homey, settings, support, id)]));

const update = async (device) => {
  const settings = device.getSettings();
  const changed = Object.entries(texts(device.homey, settings, device.support))
    .filter(([key, text]) => settings[key] !== text);
  if (changed.length) await device.setSettings(Object.fromEntries(changed));
};

module.exports = {
  PREFIX,
  IDS,
  texts,
  update,
};
