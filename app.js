/*
Copyright 2023 - 2024, Robin de Gruijter (gruijter@hotmail.com)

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

const Homey = require('homey');
const { HomeyAPI } = require('homey-api');

class MyApp extends Homey.App {

  async onInit() {
    this.registerFlowListeners();
    await this.initApi();
    this.log('App has been initialized');
  }

  async onUninit() {
    if (this.apiRetryId) this.homey.clearTimeout(this.apiRetryId);
  }

  // used by DeviceLink to read and set other Homey devices
  async initApi() {
    if (this.apiRetryId) this.homey.clearTimeout(this.apiRetryId);
    try {
      this.api = await Promise.race([
        HomeyAPI.createAppAPI({ homey: this.homey }),
        new Promise((resolve, reject) => {
          this.homey.setTimeout(() => reject(new Error('HomeyAPI.createAppAPI timeout')), 10000);
        }),
      ]);
      this.log('HomeyAPI connected');
    } catch (err) {
      this.error('HomeyAPI init failed, retrying in 1 min:', err);
      this.apiRetryId = this.homey.setTimeout(() => {
        this.initApi().catch((error) => this.error(error));
      }, 60000);
    }
  }

  registerFlowListeners() {
    // deprecated 1.x card, kept for existing flows
    const setTargetTempRoom = this.homey.flow.getActionCard('set_target_temp_room');
    setTargetTempRoom.registerRunListener((args) => args.device.setTargetTempRoom(args.temp, 'flow'));

    const setMaxTargetTempBoiler = this.homey.flow.getActionCard('set_max_target_temp_boiler');
    setMaxTargetTempBoiler.registerRunListener((args) => args.device.setMaxTargetTempBoiler(args.temp, 'flow'));

    const setTargetTempDhw = this.homey.flow.getActionCard('set_target_temp_dhw');
    setTargetTempDhw.registerRunListener((args) => args.device.setTargetTempDhw(args.temp, 'flow'));

    const setDhwBlock = this.homey.flow.getActionCard('set_dhw_block');
    setDhwBlock.registerRunListener((args) => args.device.setDhwBlock(args.block, 'flow'));

    const setSatRoomTemp = this.homey.flow.getActionCard('set_sat_room_temp');
    setSatRoomTemp.registerRunListener((args) => args.device.setSatRoomTemp(args.temp, 'flow'));

    const setSatHumidity = this.homey.flow.getActionCard('set_sat_humidity');
    setSatHumidity.registerRunListener((args) => args.device.setSatHumidity(args.humidity, 'flow'));

    const setSatOutdoorTemp = this.homey.flow.getActionCard('set_sat_outdoor_temp');
    setSatOutdoorTemp.registerRunListener((args) => args.device.setSatOutdoorTemp(args.temp, 'flow'));

    const setSatWindow = this.homey.flow.getActionCard('set_sat_window');
    setSatWindow.registerRunListener((args) => args.device.setSatWindow(args.window, 'flow'));

    const setSatPvSurplus = this.homey.flow.getActionCard('set_sat_pv_surplus');
    setSatPvSurplus.registerRunListener((args) => args.device.setSatPvSurplus(args.watts, 'flow'));

    const setHeatingControl = this.homey.flow.getActionCard('set_heating_control');
    setHeatingControl.registerRunListener((args) => args.device.setHeatingControl(args.source, 'flow'));

    const heatingControlSwitched = this.homey.flow.getDeviceTriggerCard('heating_control_switched');
    heatingControlSwitched.registerRunListener((args, state) => args.source === state.source);

    const heatingControlIs = this.homey.flow.getConditionCard('heating_control_is');
    heatingControlIs.registerRunListener((args) => args.device.getCapabilityValue('heating_control') === args.source);

    const setSatPreset = this.homey.flow.getActionCard('set_sat_preset');
    setSatPreset.registerRunListener((args) => args.device.setSatPreset(args.preset, 'flow'));

    const sendCommand = this.homey.flow.getActionCard('send_command');
    sendCommand.registerRunListener((args) => args.device.sendCommand(args.command, 'flow'));
  }

}

module.exports = MyApp;
