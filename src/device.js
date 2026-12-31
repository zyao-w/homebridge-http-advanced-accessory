const ActionRunner = require("./runner.js");
const HttpClient = require("./http/client.js");
const Poller = require("./poller.js");
const { INCONCLUSIVE } = require("./mappers/index.js");
const { renderTemplate } = require("./template.js");
const { findService } = require("./service-aliases.js");
const { NO_STATUS } = require("./status.js");

const INTEGER_FORMATS = ["int", "uint16", "uint8", "uint32", "uint64"];

// A failing poll is logged once, then reminded about at this interval until it recovers
const OUTAGE_REMINDER_MS = 5 * 60 * 1000;

function formatDuration(ms) {
	const minutes = Math.round(ms / 60000);
	if (minutes < 1) return `${Math.max(1, Math.round(ms / 1000))}s`;
	return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const compactName = (characteristic) => characteristic.displayName.replace(/\s/g, "");

/**
 * Identifies a characteristic by letters and digits only. HomeKit names a few of them with punctuation ("Current
 * Heater-Cooler State", "PM2.5 Density"), and both CurrentHeaterCoolerState and CurrentHeater-CoolerState have been
 * written in configurations, so the two spellings name the same characteristic.
 */
const matchKey = (name) => String(name).replace(/[^A-Za-z0-9]/g, "");

/** Binds one normalized device to a HomeKit accessory. */
class DeviceController {
	/**
	 * @param {{device: Object, accessory: Object, api: Object, log: Function}} options
	 */
	constructor({ device, accessory, api, log, status }) {
		this.device = device;
		this.accessory = accessory;
		this.api = api;
		this.log = log;
		this.status = status || NO_STATUS;

		this.client = new HttpClient({ auth: device.auth, ...device.http });
		this.poller = new Poller({ log: (message) => this.debugLog(message) });
		this.runner = new ActionRunner({ client: this.client, log, debug: device.debug, authError: device.authError });
		this.setTimers = new Map();
		// Per characteristic with a delayed set: the value from before the first set, and the number of the last set
		this.pendingSets = new Map();
		// Characteristics whose last poll failed; HomeKit reads them as a communication error until a poll succeeds
		this.pollFailures = new Set();
		// When each failing poll started and when it was last logged
		this.outages = new Map();
		this.unsubscribers = [];
	}

	debugLog(...args) {
		if (this.device.debug) {
			this.log(...args);
		}
	}

	_communicationError() {
		const { HapStatusError, HAPStatus } = this.api.hap;
		return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
	}

	/** Creates the services of the device and binds their characteristics. Throws on an unknown service. */
	start() {
		const { Service, Characteristic } = this.api.hap;
		const { device, accessory } = this;

		// Every service type is checked first, so a mistake leaves the cached accessory as it was
		const ServiceType = findService(Service, device.service);
		if (!ServiceType) {
			throw new Error(`Device "${device.name}" has an unknown service "${device.service}"`);
		}
		const extraTypes = device.additionalServices.map((extra) => {
			const type = findService(Service, extra.service);
			if (!type) {
				throw new Error(`Device "${device.name}" service "${extra.id}" has an unknown service "${extra.service}"`);
			}
			return type;
		});

		if (this.runner.authError) {
			this.log("ERROR: " + this.runner.authError.message);
		}
		if (!device.enabled) {
			this.log("Device is disabled: no requests are sent and HomeKit shows it as not responding");
		}

		const information =
			accessory.getService(Service.AccessoryInformation) || accessory.addService(Service.AccessoryInformation);
		information
			.setCharacteristic(Characteristic.Manufacturer, device.information.manufacturer)
			.setCharacteristic(Characteristic.Model, device.information.model)
			.setCharacteristic(Characteristic.SerialNumber, device.information.serialNumber);

		// A cached accessory is rebuilt so that its services always match the current configuration
		for (const existing of [...accessory.services]) {
			if (existing.UUID !== Service.AccessoryInformation.UUID) {
				accessory.removeService(existing);
			}
		}

		this._bindService(accessory.addService(ServiceType, device.name), {
			displayName: device.name,
			serviceType: device.service,
			characteristics: device.characteristics,
			optionCharacteristic: device.optionCharacteristic,
			state: device.state,
		});
		// The subtype keeps the identity of a service when the others around it change
		device.additionalServices.forEach((extra, index) => {
			this._bindService(accessory.addService(extraTypes[index], extra.name, extra.id), {
				id: extra.id,
				displayName: extra.name,
				serviceType: extra.service,
				characteristics: extra.characteristics,
				optionCharacteristic: extra.optionCharacteristic,
				state: extra.state,
			});
		});
	}

	/**
	 * @param {Object} service The HAP service
	 * @param {{id?: string, displayName: string, serviceType: string, characteristics: Object[], optionCharacteristic: string[], state: Object}} bucket
	 *   `state` is where the values of this service are kept; `id` is set for an additional service
	 */
	_bindService(service, bucket) {
		const entries = new Map(bucket.characteristics.map((entry) => [matchKey(entry.name), entry]));
		const bound = new Set();
		// The slots of this service, to tell whether any of its reads is failing
		bucket.keys = new Set();
		const bind = (characteristic) => {
			bound.add(matchKey(compactName(characteristic)));
			this._bind(characteristic, entries.get(matchKey(compactName(characteristic))), bucket);
		};

		for (const characteristic of [...service.characteristics]) {
			bind(characteristic);
		}
		const optional = new Set(bucket.optionCharacteristic.map(matchKey));
		for (const characteristic of [...service.optionalCharacteristics]) {
			if (optional.has(matchKey(compactName(characteristic)))) {
				bind(characteristic);
				service.addCharacteristic(characteristic);
			}
		}
		if (this.device.statusFault) {
			this._attachFault(service, bucket, bound);
		}

		for (const [key, entry] of entries) {
			if (!bound.has(key)) {
				const where = bucket.id
					? `service "${bucket.id}" (${bucket.serviceType})`
					: `the service ${bucket.serviceType}`;
				this.log(
					`WARNING: ${where} has no characteristic "${entry.name}" to bind, or it is not listed in optionCharacteristic`
				);
			}
		}
	}

	_bind(characteristic, entry, bucket) {
		// The values are kept under the name the configuration uses, so `state.CurrentHeaterCoolerState` finds them
		const name = entry ? entry.name : compactName(characteristic);
		// `key` tells apart characteristics with the same name in different services
		const slot = {
			name,
			key: bucket.id ? `${bucket.id}.${name}` : name,
			state: bucket.state,
			displayName: bucket.displayName,
			bucket,
		};
		bucket.keys.add(slot.key);

		if (entry && Object.keys(entry.props).length > 0) {
			characteristic.setProps(entry.props);
		}

		// A disabled device keeps its services, and with them its place in HomeKit, but answers nothing
		if (!this.device.enabled) {
			characteristic.onGet(async () => {
				if (name === "Name") return bucket.displayName;
				throw this._communicationError();
			});
			characteristic.onSet(async () => {
				throw this._communicationError();
			});
			return;
		}

		characteristic.onGet(() => this._get(slot, entry, characteristic));
		characteristic.onSet((value) => this._set(slot, entry, characteristic, value));

		if (entry && entry.get) {
			this.status.track(slot.key);
		}
		if (entry && entry.get && this.device.forceRefreshDelay > 0) {
			this._startPolling(slot, entry.get, characteristic);
		}
	}

	/**
	 * Adds the Status Fault characteristic to a service that offers it. A characteristic that the configuration maps
	 * itself is left alone.
	 */
	_attachFault(service, bucket, bound) {
		const where = bucket.id ? `service "${bucket.id}" (${bucket.serviceType})` : `the service ${bucket.serviceType}`;
		if (bound.has("StatusFault")) {
			return;
		}
		const offered = [...service.characteristics, ...service.optionalCharacteristics].find(
			(characteristic) => compactName(characteristic) === "StatusFault"
		);
		if (!offered) {
			this.log(`WARNING: ${where} has no Status Fault characteristic, so statusFault does not apply to it`);
			return;
		}
		service.addCharacteristic(offered);
		bucket.fault = offered;
		offered.updateValue(this.api.hap.Characteristic.StatusFault.NO_FAULT);
	}

	/** Shows the service as faulty while any of its characteristics fails to read. */
	_updateFault(bucket) {
		if (!bucket.fault) return;
		const { StatusFault } = this.api.hap.Characteristic;
		const failing = [...bucket.keys].some((key) => this.pollFailures.has(key));
		bucket.fault.updateValue(failing ? StatusFault.GENERAL_FAULT : StatusFault.NO_FAULT);
	}

	/**
	 * Checks a mapped value against the format of the characteristic and converts a number. A value that does not fit is
	 * a failed read: it is thrown so that the callers handle it like a failed request, and HomeKit shows "No Response".
	 * Without it NaN would be taken as a good answer, and text that HomeKit does not know would become "no" (HAP-NodeJS
	 * reads everything but "1" and "true" as false), so a sensor would stay on its last state or show "no motion".
	 */
	_convert(characteristic, value) {
		const { format } = characteristic.props;
		// The values are not put in the messages, which go to the log and the status file
		if (format === "bool") {
			// Exactly the values that HAP-NodeJS reads as they are written; "True" or " 1" would be read as "no"
			if (![true, false, 0, 1, "true", "false", "0", "1"].includes(value)) {
				throw new Error("The answer is not a yes/no value, so it was not used");
			}
			return value;
		}
		const isInteger = INTEGER_FORMATS.includes(format);
		if (!isInteger && format !== "float") {
			return value;
		}
		const number = isInteger ? parseInt(value) : parseFloat(value);
		if (Number.isNaN(number)) {
			throw new Error("The answer is not a number, so it was not used");
		}
		return number;
	}

	_publish(slot, characteristic, value) {
		value = this._convert(characteristic, value);

		slot.state[slot.name] = value;
		this.pollFailures.delete(slot.key);
		this.status.ok(slot.key, value);
		characteristic.updateValue(value);
		this._updateFault(slot.bucket);
		return value;
	}

	async _get(slot, entry, characteristic) {
		if (!entry || !entry.get) {
			return slot.name === "Name" ? slot.displayName : characteristic.value;
		}

		// Polled characteristics answer from the last polled value
		if (this.device.forceRefreshDelay > 0) {
			if (this.pollFailures.has(slot.key)) {
				throw this._communicationError();
			}
			return slot.state[slot.name] ?? characteristic.value;
		}

		try {
			const value = await this.runner.readValue(entry.get);
			this.debugLog(slot.key + " getter function returned with data: " + value);
			return this._publish(slot, characteristic, value);
		} catch (error) {
			this.log("GetState function failed: %s", error.message);
			this.pollFailures.add(slot.key);
			this.status.fail(slot.key, error.message);
			this._updateFault(slot.bucket);
			throw this._communicationError();
		}
	}

	_startPolling(slot, action, characteristic) {
		const key = slot.key;
		this.debugLog("creating new poller for " + key);

		const publish = (value) => {
			this.debugLog(key + " poller returned data: " + value);
			// Fails before the outage is closed when the value is not a number
			value = this._convert(characteristic, value);
			const outage = this.outages.get(key);
			if (outage) {
				this.outages.delete(key);
				this.log("Poller for %s recovered after %s", key, formatDuration(Date.now() - outage.since));
			}
			this._publish(slot, characteristic, value);
		};
		const failed = (error) => {
			this.pollFailures.add(key);
			this.status.fail(key, error && error.message);
			this._updateFault(slot.bucket);
			const message = error && error.message;
			const now = Date.now();
			const outage = this.outages.get(key);
			if (!outage) {
				this.outages.set(key, { since: now, lastLogged: now });
				this.log("Poller for %s errored: %s", key, message);
			} else if (now - outage.lastLogged >= OUTAGE_REMINDER_MS) {
				outage.lastLogged = now;
				this.log("Poller for %s is still failing after %s: %s", key, formatDuration(now - outage.since), message);
			}
		};

		// Actions that issue the same request share one poll
		this.unsubscribers.push(
			this.poller.subscribe(
				this.runner.pollKey(action),
				{
					poll: () => {
						this.debugLog("requested update for action " + key);
						return this.runner.readRequest(action, { fresh: true });
					},
					intervalMs: this.device.forceRefreshDelay * 1000,
				},
				{
					onResult: (response) => this.runner.mapResponse(action, response.body).then(publish).catch(failed),
					onError: (error) => this.runner.recoverFromError(action, error).then(publish).catch(failed),
				}
			)
		);
	}

	async _set(slot, entry, characteristic, value) {
		if (!entry || !entry.set) {
			return;
		}

		const name = slot.key;
		if (this.device.setterDelay === 0) {
			this.debugLog("updating " + name + " with value " + value);
			await this._dispatchSet(slot, entry.set, value);
			return;
		}

		// Optimistic answer: with a delay HomeKit never sees errors of the request
		this.debugLog("updating " + name + " with value " + value + " in " + this.device.setterDelay + "ms");
		if (this.setTimers.has(characteristic)) {
			clearTimeout(this.setTimers.get(characteristic));
			this.debugLog("clearing timeout for setter " + name);
		}
		// The value to go back to when the request fails: the one that was last confirmed, or read, before this set
		const pending = this.pendingSets.get(characteristic) || {
			previous: slot.state[slot.name] ?? characteristic.value,
			count: 0,
		};
		pending.count += 1;
		const count = pending.count;
		this.pendingSets.set(characteristic, pending);
		this.setTimers.set(
			characteristic,
			setTimeout(() => {
				this.setTimers.delete(characteristic);
				this._dispatchSet(slot, entry.set, value).then(
					() => this._finishSet(slot, characteristic, count),
					() => this._finishSet(slot, characteristic, count, true)
				);
			}, this.device.setterDelay)
		);
	}

	/**
	 * Ends a delayed set. HomeKit has been told that it worked, so a failure puts the last known value back, and the
	 * Home app shows what the device really does. A newer set that is on its way decides on its own.
	 */
	_finishSet(slot, characteristic, count, failed = false) {
		const pending = this.pendingSets.get(characteristic);
		if (!pending || pending.count !== count) {
			return;
		}
		this.pendingSets.delete(characteristic);
		// A set that worked or a read in the meantime is newer than the value from before the first set
		const known = slot.state[slot.name] ?? pending.previous;
		if (failed && known !== undefined && known !== null) {
			this.debugLog("restoring the last known value %s after the failed set", known);
			characteristic.updateValue(known);
		}
	}

	async _dispatchSet(slot, action, value) {
		this.debugLog("setDispatch:actionName:value: ", slot.key, value);

		try {
			const mappedValue = this.runner.applyMappers(action.mappers, value);
			if (mappedValue === INCONCLUSIVE) {
				throw new Error(`The mappers could not convert the value ${value}, nothing was sent`);
			}
			const scope = { value, state: this.device.state, mappedValue };
			const unsafe = this.device.allowUnsafeEval;
			const url = renderTemplate(action.url, scope, { unsafe });
			const body = action.body ? renderTemplate(action.body, scope, { unsafe }) : action.body;
			await this.runner.writeRequest(action, url, body);
		} catch (error) {
			this.log("SetState function failed: %s", error.message);
			throw this._communicationError();
		}

		slot.state[slot.name] = value;
	}

	/** Stops polling and cancels delayed set requests. */
	stop() {
		for (const unsubscribe of this.unsubscribers) unsubscribe();
		this.unsubscribers = [];
		for (const timer of this.setTimers.values()) clearTimeout(timer);
		this.setTimers.clear();
		this.pendingSets.clear();
	}
}

module.exports = DeviceController;
