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

const STEPS = [
  { id: 'room', ids: ['room_target_temp_control', 'room_target_temp_min', 'room_target_temp_max', 'room_target_temp_step', 'class_thermostat'] },
  { id: 'sat', ids: ['sat_control'] },
  { id: 'dhw', ids: ['dhw_target_temp_control', 'dhw_target_temp_min', 'dhw_target_temp_max', 'dhw_block_control'] },
  { id: 'boiler', ids: ['boiler_target_temp_control', 'boiler_target_temp_min', 'boiler_target_temp_max'] },
];

// option: offered only when Support.offers() says so; showIf: shown while that checkbox is on
const DEFS = {
  room_target_temp_control: { type: 'checkbox', value: false, option: true },
  room_target_temp_min: {
    type: 'number', value: 1, min: 1, max: 30, showIf: 'room_target_temp_control',
  },
  room_target_temp_max: {
    type: 'number', value: 30, min: 1, max: 30, showIf: 'room_target_temp_control',
  },
  room_target_temp_step: {
    type: 'number', value: 0.1, min: 0.1, max: 1,
  },
  class_thermostat: { type: 'checkbox', value: false },
  sat_control: { type: 'checkbox', value: false, option: true },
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

const IDS = STEPS.flatMap((st) => st.ids);

const defaults = () => Object.fromEntries(IDS.map((id) => [id, DEFS[id].value]));

const valueOf = (settings, id) => (settings[id] === undefined ? DEFS[id].value : settings[id]);

const offered = (support, settings, id) => !DEFS[id].option || support.offers(id, settings);

// SAT shows only on a gateway with SAT, or while it is still on
const stepsFor = (support, settings, stepIds) => STEPS
  .filter((st) => !stepIds || stepIds.includes(st.id))
  .filter((st) => st.id !== 'sat' || support.hasSat() || settings.sat_control === true);

const info = (homey, support, id) => {
  // the boiler refuses SH=: the setting then only limits SAT
  if (id === 'boiler_target_temp_control' && support.boilerWrite(57) === Support.NO) return homey.__('setup.boiler_target_temp_control_sat_info');
  const key = `setup.${id}_info`;
  const text = homey.__(key);
  return text && text !== key ? text : '';
};

// steps and settings for the view; an option that is not offered becomes a note
const getSetup = (homey, { support, settings = {}, stepIds } = {}) => {
  const steps = stepsFor(support, settings, stepIds);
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
      label: homey.__(`setup.${id}`),
      info: info(homey, support, id),
      value: valueOf(settings, id),
      min: def.min,
      max: def.max,
      showIf: def.showIf ? { id: def.showIf, value: true } : undefined,
    });
  }));
  return {
    steps: steps.map((st) => ({ id: st.id, title: homey.__(`setup.step_${st.id}`), text: homey.__(`setup.step_${st.id}_text`) })),
    settings: items,
  };
};

// the settings of the given steps from the view's values; rejects a wrong number
const parseSetup = (homey, {
  support, settings = {}, stepIds, values = {},
} = {}) => {
  const out = {};
  stepsFor(support, settings, stepIds).forEach((st) => st.ids.forEach((id) => {
    const def = DEFS[id];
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
  offered,
  stepsFor,
  getSetup,
  parseSetup,
};
