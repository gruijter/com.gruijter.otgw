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

const { Driver } = require('homey');
const mqtt = require('mqtt');
const net = require('net');
const util = require('util');
const BrokerScanner = require('../../lib/BrokerScanner');
const DeviceLink = require('../../lib/DeviceLink');
const MainRoom = require('../../lib/MainRoom');
const PairSetup = require('../../lib/PairSetup');
const SettingsView = require('../../lib/SettingsView');
const Support = require('../../lib/Support');

const setTimeoutPromise = util.promisify(setTimeout);

// keep identical to the list in driver.compose.json
const capabilities = [
  'measure_temperature',
  'target_temperature',
  'target_temperature.boiler_max',
  'measure_temperature.dhw',
  'target_temperature.dhw',

  'ch_onoff',
  'dhw_onoff',
  'flame_onoff',
  'meter_burner_modulation',
  'measure_pressure.ch',
  'measure_water.dhw',
  'measure_temperature.boiler',
  'measure_temperature.boiler_target',
  'measure_temperature.return',
  'measure_temperature.return_avg',
  'measure_temperature.outside',
  'meter_burner_starts',
  'meter_burner_hours',
  'meter_burner_dhwhours',
  'alarm_fault',
  'alarm_offline',

  // dhw_block_onoff and the SAT capabilities are added on demand from device settings
];

const SAT_CAPABILITIES = ['heating_control', 'sat_preset', 'sat_mode', 'sat_room_source', 'alarm_open', 'alarm_problem.sat'];

// the capabilities of a device with these settings, in tile order
const capabilitiesFor = (settings) => [
  ...capabilities,
  ...(settings.dhw_block_control ? ['dhw_block_onoff'] : []),
  ...(settings.sat_control ? SAT_CAPABILITIES : []),
];

// the support of a discovered gateway, from its retained topics
const gatewaySupport = (gateway) => {
  const support = new Support();
  support.setSat(gateway.sat === true && !(parseInt(gateway.version, 10) < 2));
  support.setBoilerUnsupported(gateway.unsupported);
  support.setBoilerSupported(gateway.supported);
  support.setThermostatSent(gateway.thermostatSent);
  return support;
};

class MyDriver extends Driver {

  async onInit() {
    this.log('OTGW driver has been initialized');
  }

  capabilitiesFor(settings) {
    return capabilitiesFor(settings);
  }

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onPair(session) {
    let mqttSettings = null;
    let discovered = [];
    let gateway = null;
    // started right away, so the result is ready when the view asks for it
    const brokerScan = this.scanBrokers();

    session.setHandler('discover_brokers', () => brokerScan);

    session.setHandler('get_settings', () => null);

    session.setHandler('mqtt', async (settings) => {
      discovered = await this.findGateways(settings);
      mqttSettings = settings;
      await session.showView('list_devices');
      return discovered;
    });

    // online first, so the active gateway is the one selected; short names, the tile cuts long ones
    session.setHandler('list_devices', async () => [...discovered]
      .sort((a, b) => b.online - a.online)
      .map(({ uid, online }) => ({
        name: this.gatewayName(uid, online),
        data: { id: uid },
      })));

    session.setHandler('list_devices_selection', (devices) => {
      const uid = devices && devices[0] && devices[0].data.id;
      gateway = discovered.find((gw) => gw.uid === uid) || null;
    });

    session.setHandler('setup_get', async () => {
      if (!gateway) throw Error(this.homey.__('errors.noGateway'));
      const thermostats = await this.thermostats();
      const support = gatewaySupport(gateway);
      const settings = { ...PairSetup.defaults(), sat_control: support.hasSat(), sat_enable: gateway.satOn === true };
      return {
        ...PairSetup.getSetup(this.homey, {
          support, settings, thermostats, pairing: true,
        }),
        back: 'list_devices',
      };
    });

    session.setHandler('setup_set', async ({ settings: values } = {}) => {
      if (!gateway || !mqttSettings) throw Error(this.homey.__('errors.noGateway'));
      const support = gatewaySupport(gateway);
      const { sat_enable: satEnable, ...chosen } = PairSetup.parseSetup(this.homey, {
        support, settings: PairSetup.defaults(), values, thermostats: await this.thermostats(), pairing: true,
      });
      const settings = {
        ...mqttSettings,
        uid: gateway.uid,
        topic: this.valueTopic(mqttSettings) + gateway.uid,
        ...(gateway.version && { firmware_otgw: gateway.version }),
        ...chosen,
        sat_control: support.hasSat(),
      };
      return {
        device: {
          name: this.manifest.name[this.homey.i18n.getLanguage()] || this.manifest.name.en, // the driver name: Boiler, Ketel, ...
          data: { id: gateway.uid },
          class: settings.class_thermostat ? 'thermostat' : 'other',
          capabilities: capabilitiesFor(settings),
          settings: { ...settings, ...SettingsView.texts(this.homey, settings, support) },
          // SAT on or off as chosen, applied by the device once connected
          store: { support: support.toJSON(), ...(satEnable !== undefined && satEnable !== (gateway.satOn === true) && { satEnable }) },
        },
      };
    });
  }

  // a menu: another broker or gateway, or one setup step. data.id cannot be changed by an app;
  // the device only uses the uid and topic settings.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onRepair(session, device) {
    this.log('Repairing of device started', device.getName());
    let mqttSettings = null;
    let discovered = [];
    let stepIds = null;
    let saved = false;
    const brokerScan = this.scanBrokers();

    session.setHandler('start_get', () => ({
      saved,
      choices: [
        { id: 'gateway', label: this.homey.__('repair.start_gateway') },
        ...(device.getSettings().sat_control ? [{ id: 'sat', label: this.homey.__('setup.step_sat') }] : []),
        ...PairSetup.stepsFor(device.support, device.getSettings())
          .map((st) => ({ id: st.id, label: this.homey.__(`setup.step_${st.id}`) })),
      ],
    }));

    session.setHandler('start_set', (id) => {
      saved = false;
      if (id === 'gateway') return 'mqtt_settings';
      if (id === 'sat') return 'sensors';
      stepIds = [id];
      return 'setup';
    });

    session.setHandler('setup_get', async () => ({
      ...PairSetup.getSetup(this.homey, {
        support: device.support, settings: device.getSettings(), stepIds, thermostats: await this.thermostats(device),
      }),
      back: 'repair_start',
    }));

    session.setHandler('setup_set', async ({ settings: values } = {}) => {
      const chosen = PairSetup.parseSetup(this.homey, {
        support: device.support, settings: device.getSettings(), stepIds, values, thermostats: await this.thermostats(),
      });
      this.log('new settings:', chosen);
      await device.applySetup(chosen);
      saved = true;
      return { next: 'repair_start' };
    });

    // the device's MainRoom is missing when its init failed
    const mainRoom = () => device.mainRoom || new MainRoom(device);
    const satOn = () => device.getCapabilityValue('heating_control') === 'sat';
    // how the thermostat follows SAT: the thermostat in Homey, else SAT's own push via the OTGW when the thermostat takes it
    const followVia = () => {
      const s = device.getSettings();
      if (s.room_target_device) return s.room_target_device_name || s.room_target_device;
      return device.support.takesOverride() ? 'OTGW' : null;
    };
    const syncValue = (setting, state) => {
      const value = device.getSettings()[setting];
      if (value !== undefined) return value;
      return state !== false;
    };
    session.setHandler('sensors_get', async () => ({
      satEnabled: satOn(),
      followVia: followVia(),
      thermostatFollows: syncValue('sat_thermostat_follows', device.getSettings().room_target_device ? true : device.satPushSetpoint),
      followsThermostat: syncValue('sat_follows_thermostat', device.satFollowThermostat),
      ...(await MainRoom.options(this.homey, mainRoom().config)),
    }));

    // SAT on or off as the heating_control tile does (sat/enabled); the devices only while on
    session.setHandler('sensors_set', async (values = {}) => {
      const on = values.satEnabled === true;
      if (on) {
        const links = await MainRoom.parse(this.homey, values);
        this.log('new sensors:', JSON.stringify(links));
        await device.setStoreValue('links', links);
        const sync = { sat_follows_thermostat: values.followsThermostat !== false };
        if (followVia()) sync.sat_thermostat_follows = values.thermostatFollows !== false;
        await device.setSettings(sync);
        device.settings = device.getSettings();
        if (device.mainRoom) device.mainRoom.start();
      }
      if (on !== satOn()) {
        const control = on ? 'sat' : 'thermostat';
        await device.setHeatingControl(control, 'repair');
        device.heatingControlSwitched(control);
      }
      saved = true;
      return true;
    });

    session.setHandler('discover_brokers', () => brokerScan);

    session.setHandler('get_settings', () => {
      const {
        host, port, tls, username, password, topic,
      } = device.getSettings();
      return {
        host, port, tls, username, password, topic: (topic || '').replace(/\/value\/[^/]+$/, ''),
      };
    });

    session.setHandler('mqtt', async (settings) => {
      discovered = await this.findGateways(settings);
      mqttSettings = settings;
      await session.showView('select_gateway');
      return discovered;
    });

    session.setHandler('list_gateways', () => ({
      gateways: [...discovered].sort((a, b) => b.online - a.online).map((gw) => ({ ...gw, name: this.gatewayName(gw.uid, gw.online) })),
      current: device.getSettings().uid,
    }));

    // another gateway can have other support: its retained facts replace the learned ones
    session.setHandler('select_gateway', async (uid) => {
      const gateway = discovered.find((gw) => gw.uid === uid);
      if (!mqttSettings || !gateway) throw Error(this.homey.__('errors.noGateway'));
      const newSettings = { ...mqttSettings, uid, topic: this.valueTopic(mqttSettings) + uid };
      this.log('new settings:', this.redact(newSettings));
      const support = uid === device.getSettings().uid ? device.support : gatewaySupport(gateway);
      await device.applySetup(newSettings, support);
      saved = true;
      return true;
    });

    session.setHandler('disconnect', () => this.log('Repairing of device ended', device.getName()));
  }

  // otgw-A0F262F586F8 -> A0F262F586F8, with offline in front
  gatewayName(uid, online) {
    const id = String(uid).replace(/^otgw-/i, '');
    const offline = this.homey.__('pair.offline');
    return online ? id : `${offline.charAt(0).toUpperCase()}${offline.slice(1)} · ${id}`;
  }

  // thermostats of other apps in Homey, [] while the Homey API is not ready. With a device, the one whose setpoint
  // and room temperature match the OTGW's (MsgID 16 and 24) comes first and is marked found, when only one matches.
  async thermostats(device) {
    try {
      const list = (await DeviceLink.findDevices(this.homey, 'target_temperature', (d) => d.class === 'thermostat'))
        .map(({ id, name, device: d }) => ({ id, name, d }));
      const value = (d, base) => {
        const cap = DeviceLink.pick(d.capabilities, base);
        return cap && d.capabilitiesObj && d.capabilitiesObj[cap] ? d.capabilitiesObj[cap].value : null;
      };
      const setpoint = device && device.thermostatSetpoint;
      const tr = device && device.thermostatTr && device.thermostatTr.value;
      const near = (a, b, max) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= max;
      const matches = list.filter(({ d }) => near(value(d, 'target_temperature'), setpoint, 0.25) && near(value(d, 'measure_temperature'), tr, 0.5));
      if (matches.length === 1) {
        const found = matches[0];
        found.found = true;
        list.splice(list.indexOf(found), 1);
        list.unshift(found);
      }
      return list.map(({ id, name, found }) => ({ id, name, found }));
    } catch (error) {
      this.error('thermostats:', error.message);
      return [];
    }
  }

  // gateways announced under <top topic>/value/ on the broker, rejects when there are none
  async findGateways(mqttSettings) {
    let mqttClient = null;
    try {
      this.log('MQTT settings', this.redact(mqttSettings));
      mqttClient = await this.connectMQTT(mqttSettings);
      const gateways = await this.discoverGateways(mqttClient, `${this.valueTopic(mqttSettings)}+`);
      await mqttClient.endAsync(true);
      this.log(gateways);
      if (gateways.length === 0) throw Error(this.homey.__('errors.noGateway'));
      return gateways;
    } catch (error) {
      if (mqttClient) mqttClient.end(true);
      throw error;
    }
  }

  // MQTT brokers on the /24 subnet of Homey, never rejects
  async scanBrokers() {
    try {
      const localIp = (await this.homey.cloud.getLocalAddress()).split(':')[0];
      if (!net.isIPv4(localIp)) {
        this.log(`no broker scan, local address ${localIp} is not IPv4`);
        return [];
      }
      const started = Date.now();
      const brokers = await BrokerScanner.scan(localIp);
      this.log(`broker scan of ${localIp}/24 took ${Date.now() - started} ms`, brokers);
      return brokers;
    } catch (error) {
      this.error(error);
      return [];
    }
  }

  // OTGW/value/ or <top topic>/value/
  valueTopic(mqttSettings) {
    const top = (mqttSettings.topic || '').trim().replace(/\/+$/, '') || 'OTGW';
    return `${top}/value/`;
  }

  // settings without the broker password, for logging
  redact(mqttSettings) {
    return { ...mqttSettings, password: mqttSettings.password ? '***' : '' };
  }

  // returns a connected MQTT client, or rejects on the first error or after timeoutMs
  connectMQTT(mqttSettings, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (!mqttSettings || !mqttSettings.host) {
        reject(Error(this.homey.__('errors.noHost')));
        return;
      }
      const protocol = mqttSettings.tls ? 'mqtts' : 'mqtt';
      const host = `${protocol}://${mqttSettings.host}:${mqttSettings.port}`;
      const options = {
        clientId: `Homey_${Math.random().toString(16).substring(2, 8)}`,
        username: mqttSettings.username,
        password: mqttSettings.password,
        rejectUnauthorized: false,
        keepalive: 60,
        reconnectPeriod: 10000,
        clean: true,
        queueQoSZero: false,
      };
      const client = mqtt.connect(host, options);
      let timer;
      let onConnect;
      const finish = (error) => {
        this.homey.clearTimeout(timer);
        client.off('connect', onConnect);
        client.off('error', finish);
        if (!error) {
          resolve(client);
          return;
        }
        client.end(true);
        this.error(error);
        reject(error);
      };
      onConnect = () => finish();
      timer = this.homey.setTimeout(() => finish(Error(this.homey.__('errors.timeout', { host }))), timeoutMs);
      client.once('connect', onConnect).once('error', finish);
    });
  }

  async discoverGateways(mqttClient, searchTopic) {
    const gateways = new Map();
    const facts = new Map();
    const fact = (uid, key, value) => facts.set(uid, { ...facts.get(uid), [key]: value });
    // retained: <top topic>/value/<uid> the online/offline status; version, boiler support and SAT in newer firmware
    const factTopics = {
      '/otgw-firmware/version': 'version',
      '/otgw-firmware/boiler/unsupported_msgids': 'unsupported',
      '/otgw-firmware/boiler/supported_msgids': 'supported',
      '/otgw-firmware/thermostat/sent_msgids': 'thermostatSent',
      '/sat/enabled': 'sat',
    };
    const topics = [searchTopic, ...Object.keys(factTopics).map((sub) => `${searchTopic}${sub}`)];
    const messageListener = (topic, message) => {
      this.log(`message received from topic: ${topic}`, message.toString());
      const sub = Object.keys(factTopics).find((end) => topic.endsWith(end));
      if (sub) {
        const uid = topic.slice(0, -sub.length).split('/').pop();
        fact(uid, factTopics[sub], sub === '/sat/enabled' ? true : message.toString());
        if (sub === '/sat/enabled') fact(uid, 'satOn', message.toString() === 'true');
        return;
      }
      const uid = topic.split('/').pop();
      if (uid) gateways.set(uid, message.toString() !== 'offline');
    };
    const errorListener = (error) => this.error(error);
    mqttClient.on('error', errorListener);
    mqttClient.on('message', messageListener);
    await mqttClient.subscribeAsync(topics);
    await setTimeoutPromise(1500); // the retained messages arrive right after subscribing
    await mqttClient.unsubscribeAsync(topics);
    mqttClient.removeListener('message', messageListener);
    mqttClient.removeListener('error', errorListener);
    return [...gateways].map(([uid, online]) => ({ uid, online, ...facts.get(uid) }));
  }

}

module.exports = MyDriver;
