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
// Each answer is yes, no or unknown. The boiler list only holds a MsgID after something tried it.
const YES = 'yes';
const NO = 'no';
const UNKNOWN = 'unknown';

const EMPTY = { sat: false, boilerUnsupported: [], thermostatReads: [] };

class Support {

  constructor(facts) {
    this.facts = { ...EMPTY, ...(facts || {}) };
  }

  toJSON() {
    return { ...this.facts };
  }

  // the setters return true when a fact changed, so the caller can store it

  // otgw-firmware/boiler/unsupported_msgids (fw 1.7.10+ and 2.x, retained): '57W,99R' = MsgID 57 write, 99 read
  setBoilerUnsupported(csv) {
    const list = String(csv || '').split(',').map((id) => id.trim()).filter(Boolean);
    list.sort();
    if (list.join() === [...this.facts.boilerUnsupported].sort().join()) return false;
    this.facts.boilerUnsupported = list;
    return true;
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

  boilerWrite(msgId) {
    return this.facts.boilerUnsupported.includes(`${msgId}W`) ? NO : UNKNOWN;
  }

  thermostatRead(msgId) {
    return this.facts.thermostatReads.includes(msgId) ? YES : UNKNOWN;
  }

  hasSat() {
    return this.facts.sat;
  }

  // whether a setup option can be offered; an option that is already on stays offered
  offers(option, settings = {}) {
    if (settings[option] === true) return true;
    switch (option) {
      case 'room_target_temp_control': return this.thermostatRead(9) === YES; // TT= answers the thermostat's read of MsgID 9
      case 'sat_control': return this.hasSat();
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
