const ActionRunner = require("./runner.js");
const HttpClient = require("./http/client.js");
const Poller = require("./poller.js");
const { INCONCLUSIVE } = require("./mappers/index.js");
const { renderTemplate } = require("./template.js");
const { findService } = require("./service-aliases.js");
const { NO_STATUS } = require("./status.js");
const { isMainState } = require("./main-states.js");

const INTEGER_FORMATS = ["int", "uint16", "uint8", "uint32", "uint64"];

// The range of each number format of HAP; a characteristic can narrow it with minValue and maxValue
const FORMAT_RANGE = {
	int: [-2147483648, 2147483647],
	uint8: [0, 255],
	uint16: [0, 65535],
	uint32: [0, 4294967295],
	uint64: [0, 2 ** 64 - 1],
};

// Values that were set are written to the accessory cache after this delay, so a burst of sets is saved once
const SAVE_DELAY_MS = 2000;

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
		// Keys of the characteristics whose last set value is kept in `accessory.context`
		this.rememberKeys = new Set();
		this.saveTimer = null;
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

		// A cached accessory is rebuilt so that its services always match the current configuration. When the build
		// fails halfway, the services it had are put back, so a mistake in one characteristic does not empty the accessory.
		const previous = accessory.services.filter((existing) => existing.UUID !== Service.AccessoryInformation.UUID);
		for (const existing of previous) {
			accessory.removeService(existing);
		}

		try {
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
		} catch (error) {
			this._restoreServices(previous);
			throw new Error(`Device "${device.name}" could not be set up: ${error.message}`);
		}
		this._forgetOldValues();
	}

	/** Puts the services back that a failed build had removed, and takes away what it had added. */
	_restoreServices(previous) {
		const { Service } = this.api.hap;
		const { accessory } = this;
		for (const added of [...accessory.services]) {
			if (added.UUID !== Service.AccessoryInformation.UUID && !previous.includes(added)) {
				accessory.removeService(added);
			}
		}
		for (const service of previous) {
			if (!accessory.services.includes(service)) {
				accessory.addService(service);
			}
		}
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

		// Nothing reads the value of this characteristic, so the last value that was set is all there is to know
		if (entry && entry.set && !entry.get) {
			this.rememberKeys.add(slot.key);
			this._restoreValue(slot, characteristic);
		}

		// The current state of a sensor, lock, door or alarm that nothing reads or sets (the configuration check warns
		// about it): HomeKit gets an error, and not the safe state that it would start with
		if (isMainState(bucket.serviceType, name) && !(entry && (entry.get || entry.set))) {
			characteristic.onGet(async () => {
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
		// HAP-NodeJS would move a number outside the range to the nearest end, so -1 for "unknown" would become 0
		const [formatMin, formatMax] = FORMAT_RANGE[format] || [];
		const { minValue, maxValue } = characteristic.props;
		const lower = Number.isFinite(minValue) ? minValue : formatMin;
		const upper = Number.isFinite(maxValue) ? maxValue : formatMax;
		if ((lower !== undefined && number < lower) || (upper !== undefined && number > upper)) {
			throw new Error(
				`The answer is outside the range of the characteristic (${lower ?? "no minimum"} to ${upper ?? "no maximum"}), so it was not used. Widen it with "props" ("minValue", "maxValue") if the value is right`
			);
		}
		return number;
	}

	/**
	 * A state has a few fixed values: on/off, a lock, an alarm. HomeKit starts such a characteristic on its first
	 * value ("off", "unlocked", "disarmed"), which is made up when nothing has told what the device does. A
	 * continuous value such as a brightness is not treated like this.
	 */
	_isState(characteristic) {
		const { format, validValues, minValue, maxValue } = characteristic.props;
		if (format === "bool") return true;
		if (Array.isArray(validValues) && validValues.length > 0) return true;
		return (
			INTEGER_FORMATS.includes(format) &&
			Number.isFinite(minValue) &&
			Number.isFinite(maxValue) &&
			maxValue - minValue <= 9
		);
	}

	/** True for a state that is only set, and has not been set (or restored) since the start. */
	_isUnknownState(slot, entry, characteristic) {
		return (
			Boolean(entry && entry.set) &&
			slot.state[slot.name] === undefined &&
			// Answered optimistically, the request is on its way
			!this.pendingSets.has(characteristic) &&
			this._isState(characteristic)
		);
	}

	/** Puts the value that was last set before the start back, from the accessory cache of Homebridge. */
	_restoreValue(slot, characteristic) {
		const saved = this.accessory.context && this.accessory.context.lastValues;
		if (!saved || !Object.prototype.hasOwnProperty.call(saved, slot.key)) {
			return;
		}
		const value = saved[slot.key];
		try {
			characteristic.updateValue(value);
		} catch (error) {
			return;
		}
		// A value that the characteristic no longer accepts (the configuration changed) is not taken as known
		if (characteristic.value !== value) {
			return;
		}
		slot.state[slot.name] = value;
		this.debugLog("restored the last set value of %s: %s", slot.key, value);
	}

	/** Remembers a value that was set, in the accessory cache, for the next start. */
	_remember(slot, value) {
		if (!this.rememberKeys.has(slot.key) || !this.accessory.context) {
			return;
		}
		const saved = (this.accessory.context.lastValues = this.accessory.context.lastValues || {});
		if (saved[slot.key] === value) {
			return;
		}
		saved[slot.key] = value;
		if (!this.saveTimer) {
			this.saveTimer = setTimeout(() => this._save(), SAVE_DELAY_MS);
			if (this.saveTimer.unref) this.saveTimer.unref();
		}
	}

	_save() {
		clearTimeout(this.saveTimer);
		this.saveTimer = null;
		try {
			this.api.updatePlatformAccessories([this.accessory]);
		} catch (error) {
			this.log("Could not save the last set values: %s", error.message);
		}
	}

	/** Drops the saved values of characteristics that are not set-only any more. A disabled device keeps all of them. */
	_forgetOldValues() {
		const saved = this.accessory.context && this.accessory.context.lastValues;
		if (!saved || !this.device.enabled) {
			return;
		}
		for (const key of Object.keys(saved)) {
			if (!this.rememberKeys.has(key)) delete saved[key];
		}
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
			if (slot.name === "Name") return slot.displayName;
			// The start value of HomeKit ("off", "unlocked", ...) would be a made-up state
			if (this._isUnknownState(slot, entry, characteristic)) {
				throw this._communicationError();
			}
			return characteristic.value;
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
			// The start value of a state is made up, so it is not one to go back to
			previous: slot.state[slot.name] ?? (this._isState(characteristic) ? undefined : characteristic.value),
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
		if (!failed) {
			return;
		}
		if (known !== undefined && known !== null) {
			this.debugLog("restoring the last known value %s after the failed set", known);
			characteristic.updateValue(known);
		} else if (this._isState(characteristic)) {
			// Nothing is known about the state, so the Home app shows "No Response" and not a state that was made up
			characteristic.updateValue(this._communicationError());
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
		this._remember(slot, value);
	}

	/** Stops polling and cancels delayed set requests. */
	stop() {
		for (const unsubscribe of this.unsubscribers) unsubscribe();
		this.unsubscribers = [];
		for (const timer of this.setTimers.values()) clearTimeout(timer);
		this.setTimers.clear();
		this.pendingSets.clear();
		if (this.saveTimer) this._save();
	}
}

module.exports = DeviceController;
