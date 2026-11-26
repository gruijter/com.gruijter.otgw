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

// The setup steps of pair and repair (pair/setup.html, repair/setup.html). Only the options the
// gateway's Support offers are shown; the texts are in locales under setup.
const Support = require('./Support');

// sat_control follows the gateway (on with fw 2 SAT, see MyDevice.syncSat). Pairing asks whether SAT runs (sat_enable,
// applied by the new device: lib/MainRoom.js configure); in repair SAT and its sensors are a view of their own.
const STEPS = [
  {
    id: 'sat', ids: ['sat_enable'], pairOnly: true, sat: true,
  },
  { id: 'room', ids: ['room_target_via', 'room_target_temp_min', 'room_target_temp_max', 'room_target_temp_step', 'class_thermostat'] },
  { id: 'dhw', ids: ['dhw_target_temp_control', 'dhw_target_temp_min', 'dhw_target_temp_max', 'dhw_block_control'] },
  { id: 'boiler', ids: ['boiler_target_temp_control', 'boiler_target_temp_min', 'boiler_target_temp_max'] },
  // only a text: OT values are not retained, a new device fills as they change
  { id: 'done', ids: [], pairOnly: true },
];

// option: offered only when Support.offers() says so; showIf: shown while that checkbox is on
const DEFS = {
  // where a target set in Homey goes while the thermostat controls: 'off', 'otgw' (TT=) or a Homey device id.
  // Stored as room_target_temp_control and room_target_device (+ _name), see viaOf().
  room_target_via: { type: 'select', value: 'off' },
  sat_enable: { type: 'checkbox', value: false, pairOnly: true },
  room_target_temp_min: {
    type: 'number', value: 5, min: 1, max: 30,
  },
  room_target_temp_max: {
    type: 'number', value: 25, min: 1, max: 30,
  },
  room_target_temp_step: {
    type: 'number', value: 0.5, min: 0.1, max: 1,
  },
  class_thermostat: { type: 'checkbox', value: true },
  dhw_target_temp_control: { type: 'checkbox', value: false, option: true },
  dhw_target_temp_min: {
    type: 'number', value: 55, min: 40, max: 65, showIf: 'dhw_target_temp_control',
  },
  dhw_target_temp_max: {
    type: 'number', value: 65, min: 40, max: 65, showIf: 'dhw_target_temp_control',
  },
  dhw_block_control: { type: 'checkbox', value: false },
  boiler_target_temp_control: { type: 'checkbox', value: false, option: true },
  boiler_target_temp_min: {
    type: 'number', value: 30, min: 30, max: 90, showIf: 'boiler_target_temp_control',
  },
  boiler_target_temp_max: {
    type: 'number', value: 90, min: 30, max: 90, showIf: 'boiler_target_temp_control',
  },
};

const MIN_MAX = [
  ['room_target_temp_min', 'room_target_temp_max'],
  ['dhw_target_temp_min', 'dhw_target_temp_max'],
  ['boiler_target_temp_min', 'boiler_target_temp_max'],
];

const IDS = STEPS.filter((st) => !st.pairOnly).flatMap((st) => st.ids);

const VIA_DEFAULTS = { room_target_temp_control: false, room_target_device: '', room_target_device_name: '' };

const defaults = () => ({
  ...Object.fromEntries(IDS.filter((id) => id !== 'room_target_via').map((id) => [id, DEFS[id].value])),
  ...VIA_DEFAULTS,
});

const viaOf = (settings) => {
  if (settings.room_target_device) return settings.room_target_device;
  return settings.room_target_temp_control ? 'otgw' : 'off';
};

// the choices: off, the OTGW when the thermostat takes it, and the thermostats in Homey ({ id, name })
const viaOptions = (homey, support, settings, thermostats = []) => {
  const options = [{ id: 'off', label: homey.__('setup.via_off'), info: homey.__('setup.via_off_info') }];
  if (support.takesOverride()) options.push({ id: 'otgw', label: homey.__('setup.via_otgw'), info: homey.__('setup.via_otgw_info') });
  // the chosen (also when Homey cannot list it now), else the found thermostat right after off and the OTGW
  const device = settings.room_target_device;
  const chosen = device && (thermostats.find((t) => t.id === device) || { id: device, name: settings.room_target_device_name || device });
  const first = chosen || thermostats.find((t) => t.found);
  [first, ...thermostats.filter((t) => !first || t.id !== first.id)].filter(Boolean)
    .forEach((t) => options.push({
      id: t.id, name: t.name, label: t.name, info: homey.__('setup.via_device_info'),
    }));
  return options;
};

// the current choice; while off, the thermostat found to be the OTGW's own, else the OTGW when the thermostat takes TT=
const viaChoice = (support, settings, thermostats = []) => {
  const via = viaOf(settings);
  if (via !== 'off') return via;
  const found = thermostats.find((t) => t.found);
  if (found) return found.id;
  return support.takesOverride() ? 'otgw' : 'off';
};

// the text of the current choice, for the settings page
const viaText = (homey, settings) => {
  const via = viaOf(settings);
  if (via === 'off') return homey.__('setup.via_off');
  if (via === 'otgw') return homey.__('setup.via_otgw');
  return settings.room_target_device_name || via;
};

const valueOf = (settings, id) => (settings[id] === undefined ? DEFS[id].value : settings[id]);

const offered = (support, settings, id) => !DEFS[id].option || support.offers(id, settings);

const stepsFor = (support, settings, stepIds, pairing = false) => STEPS
  .filter((st) => !stepIds || stepIds.includes(st.id))
  .filter((st) => !st.pairOnly || pairing)
  .filter((st) => !st.sat || support.hasSat());

// a translation, or '' when the key has none
const text = (homey, key) => {
  const value = homey.__(key);
  return value && value !== key ? value : '';
};

// the boiler refuses SH=: the setting then only limits SAT (sat/max_setpoint)
const satOnlyBoiler = (support, id) => id === 'boiler_target_temp_control' && support.boilerWrite(57) === Support.NO;

const info = (homey, support, id) => {
  if (satOnlyBoiler(support, id)) return homey.__('setup.boiler_target_temp_control_sat_info');
  return text(homey, `setup.${id}_info`);
};

// steps and settings for the view; an option that is not offered becomes a note
const getSetup = (homey, {
  support, settings = {}, stepIds, thermostats, pairing,
} = {}) => {
  const steps = stepsFor(support, settings, stepIds, pairing);
  const items = [];
  steps.forEach((st) => st.ids.forEach((id) => {
    const def = DEFS[id];
    if (def.showIf && !offered(support, settings, def.showIf)) return;
    if (!offered(support, settings, id)) {
      items.push({
        id: `note_${id}`, type: 'note', step: st.id, label: homey.__(`setup.${id}_off`),
      });
      return;
    }
    items.push({
      id,
      step: st.id,
      type: def.type,
      label: homey.__(satOnlyBoiler(support, id) ? 'setup.boiler_target_temp_control_sat' : `setup.${id}`),
      info: info(homey, support, id),
      infoSat: text(homey, `setup.${id}_info_sat`), // shown instead while SAT is on
      value: id === 'room_target_via' ? viaChoice(support, settings, thermostats) : valueOf(settings, id),
      options: def.type === 'select' ? viaOptions(homey, support, settings, thermostats) : undefined,
      min: def.min,
      max: def.max,
      showIf: def.showIf ? { id: def.showIf, value: true } : undefined,
    });
  }));
  return {
    steps: steps.map((st) => ({
      id: st.id,
      title: homey.__(`setup.step_${st.id}`),
      text: text(homey, `setup.step_${st.id}_text`),
      textSat: text(homey, `setup.step_${st.id}_text_sat`), // shown instead while SAT is on
    })),
    settings: items,
    sat: settings.sat_control === true,
  };
};

// the settings of the given steps from the view's values; rejects a wrong number
const parseSetup = (homey, {
  support, settings = {}, stepIds, values = {}, thermostats, pairing,
} = {}) => {
  const out = {};
  stepsFor(support, settings, stepIds, pairing).forEach((st) => st.ids.forEach((id) => {
    const def = DEFS[id];
    if (def.type === 'select') {
      const option = viaOptions(homey, support, settings, thermostats).find((o) => o.id === values[id]) || { id: 'off' };
      const device = !['off', 'otgw'].includes(option.id);
      Object.assign(out, {
        room_target_temp_control: option.id === 'otgw',
        room_target_device: device ? option.id : '',
        room_target_device_name: device ? option.name : '',
      });
      return;
    }
    if (def.type === 'checkbox') {
      out[id] = offered(support, settings, id) && values[id] === true;
      return;
    }
    const parentOn = !def.showIf || (offered(support, settings, def.showIf) && values[def.showIf] === true);
    if (!parentOn || values[id] === undefined) {
      out[id] = valueOf(settings, id);
      return;
    }
    const value = Number(values[id]);
    if (values[id] === '' || !Number.isFinite(value) || value < def.min || value > def.max) {
      throw Error(homey.__('errors.invalidNumber', { label: homey.__(`setup.${id}`), min: def.min, max: def.max }));
    }
    out[id] = value;
  }));
  MIN_MAX.forEach(([min, max]) => {
    if (out[min] !== undefined && out[max] !== undefined && out[min] > out[max]) throw Error(homey.__('errors.minAboveMax'));
  });
  return out;
};

module.exports = {
  STEPS,
  DEFS,
  IDS,
  defaults,
  viaOf,
  viaText,
  offered,
  stepsFor,
  getSetup,
  parseSetup,
};
