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

// What the boiler, the thermostat and the gateway of one OTGW support, learned from its MQTT topics.
// Each answer is yes, no or unknown. The boiler lists only hold a MsgID after something tried it.
const YES = 'yes';
const NO = 'no';
const UNKNOWN = 'unknown';

const EMPTY = {
  sat: false, boilerUnsupported: [], boilerSupported: [], thermostatSent: [], thermostatReads: [], overrideRefused: false,
};

// '57W, 99R' -> ['57W', '99R'], sorted
const parseList = (csv) => String(csv || '').split(',').map((id) => id.trim()).filter(Boolean)
  .sort();

class Support {

  constructor(facts) {
    this.facts = { ...EMPTY, ...(facts || {}) };
  }

  toJSON() {
    return { ...this.facts };
  }

  // the setters return true when a fact changed, so the caller can store it

  setList(key, csv) {
    const list = parseList(csv);
    if (list.join() === [...(this.facts[key] || [])].sort().join()) return false;
    this.facts[key] = list;
    return true;
  }

  // otgw-firmware/boiler/unsupported_msgids (fw 1.7.10+ and 2.x, retained): '57W,99R' = MsgID 57 write, 99 read
  setBoilerUnsupported(csv) {
    return this.setList('boilerUnsupported', csv);
  }

  // otgw-firmware/boiler/supported_msgids (fw 2.0.0-beta.411+, retained): what the boiler acknowledged
  setBoilerSupported(csv) {
    return this.setList('boilerSupported', csv);
  }

  // otgw-firmware/thermostat/sent_msgids (fw 2.0.0-beta.411+, retained): '9R' = the thermostat reads MsgID 9
  setThermostatSent(csv) {
    return this.setList('thermostatSent', csv);
  }

  // a retained sat/enabled topic: the firmware has SAT
  setSat(available) {
    if (this.facts.sat === !!available) return false;
    this.facts.sat = !!available;
    return true;
  }

  // a value of a MsgID the thermostat reads, e.g. TrOverride (MsgID 9)
  noteThermostatRead(msgId) {
    if (this.facts.thermostatReads.includes(msgId)) return false;
    this.facts.thermostatReads = [...this.facts.thermostatReads, msgId];
    return true;
  }

  // the thermostat kept its own setpoint after a TT= or SAT's TC=
  setOverrideRefused(refused) {
    if (this.facts.overrideRefused === !!refused) return false;
    this.facts.overrideRefused = !!refused;
    return true;
  }

  // the thermostat takes a room setpoint from the OTGW (TT=)
  takesOverride() {
    return this.thermostatRead(9) === YES && !this.facts.overrideRefused;
  }

  boilerWrite(msgId) {
    if (this.facts.boilerUnsupported.includes(`${msgId}W`)) return NO;
    return this.facts.boilerSupported.includes(`${msgId}W`) ? YES : UNKNOWN;
  }

  thermostatRead(msgId) {
    return this.facts.thermostatReads.includes(msgId) || this.facts.thermostatSent.includes(`${msgId}R`) ? YES : UNKNOWN;
  }

  hasSat() {
    return this.facts.sat;
  }

  // whether a setup option can be offered; an option that is already on stays offered
  offers(option, settings = {}) {
    if (option === 'room_target_temp_control') return this.takesOverride(); // TT= answers the thermostat's read of MsgID 9
    if (settings[option] === true) return true;
    switch (option) {
      case 'dhw_target_temp_control': return this.boilerWrite(56) !== NO; // SW=
      case 'boiler_target_temp_control': return this.boilerWrite(57) !== NO || this.hasSat(); // SH=, or SAT's own max
      default: return true;
    }
  }

}

Support.YES = YES;
Support.NO = NO;
Support.UNKNOWN = UNKNOWN;

module.exports = Support;
