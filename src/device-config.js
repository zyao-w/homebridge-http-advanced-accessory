const { resolveBearerToken } = require("./http/auth.js");
const { mergeHeaders, resolveHeaders } = require("./http/headers.js");
const { createMapper } = require("./mappers/index.js");
const { compileTemplate } = require("./expression.js");
const { missingMainStates } = require("./main-states.js");

const SETTING_KEYS = [
	"manufacturer",
	"model",
	"serialNumber",
	"forceRefreshDelay",
	"setterDelay",
	"debug",
	"username",
	"password",
	"bearerToken",
	"immediately",
	"timeout",
	"retries",
	"cacheTTL",
	"maxConcurrent",
	"allowUnsafeEval",
	"statusFault",
];

const DEFAULT_INFORMATION = {
	manufacturer: "Custom Manufacturer",
	model: "HTTP Accessory Model",
	serialNumber: "HTTP Accessory Serial Number",
};

// HomeKit rejects an empty value, so anything but text or a number falls back to the default
function informationValue(value, fallback) {
	const text = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
	return typeof text === "string" && text.trim() ? text.trim() : fallback;
}

// An unreadable token is reported in `error`. A token that is read but has a line break is a mistake in the
// configuration and throws, like a header value with one: the request would fail with a message that holds the token.
function resolveToken(value, where) {
	let token;
	try {
		token = resolveBearerToken(value);
	} catch (error) {
		return { bearerToken: "", error };
	}
	if (/[\r\n]/.test(token)) {
		throw new Error(`${where}: the bearer token contains a line break`);
	}
	return { bearerToken: token };
}

// Mappers are written flat ({ type, regexp }); the mapper classes take their parameters separately
function createMapperFromEntry(entry, context, where) {
	const { type, ...parameters } = entry;

	if (type === "static") {
		const pairs = Array.isArray(parameters.mapping) ? parameters.mapping : [];
		parameters.mapping = Object.fromEntries(pairs.map(({ from, to }) => [from, to]));
	} else if (type === "script" && !context.allowUnsafeEval) {
		throw new Error(`${where}: a "script" mapper runs arbitrary JavaScript and needs "allowUnsafeEval": true`);
	}

	let mapper;
	try {
		mapper = createMapper(type, parameters, context);
	} catch (error) {
		throw new Error(`${where}: ${error.message}`);
	}
	if (!mapper && context.warn) {
		context.warn(`${where}: unknown mapper type "${entry.type}" ignored`);
	}
	return mapper;
}

function createAction(definition, context, where) {
	if (!definition.url) {
		throw new Error(`${where} has no url`);
	}

	const action = {
		url: definition.url,
		httpMethod: definition.httpMethod || "GET",
		body: definition.body || "",
		resultOnError: definition.resultOnError,
	};

	if (definition.mappers) {
		action.mappers = definition.mappers.map((entry) => createMapperFromEntry(entry, context, where)).filter(Boolean);
	}
	if (definition.bearerToken !== undefined) {
		// Overrides the device and platform token for this action only
		action.auth = resolveToken(definition.bearerToken, where);
	}
	if (Array.isArray(definition.headers) && mergeHeaders(definition.headers).length > 0) {
		// Sent in addition to the headers of the device; the same name replaces them
		const resolved = resolveHeaders(definition.headers, where);
		action.headers = resolved.headers;
		if (resolved.error) action.headersError = resolved.error;
	}
	if (definition.inconclusive) {
		action.inconclusive = createAction(definition.inconclusive, context, `${where} inconclusive`);
	}

	return action;
}

// Set templates are compiled when the device loads, so a mistake shows at startup and not on the first set.
// The message names the part and the position, never the template: an address can carry a key or a token.
function checkTemplates(action, context, where) {
	for (const [part, template] of [
		["url", action.url],
		["body", action.body],
	]) {
		if (!template) continue;
		try {
			compileTemplate(template, { unsafe: context.allowUnsafeEval });
		} catch (error) {
			throw new Error(`${where}: ${error.message} (in the ${part}). Full JavaScript needs "allowUnsafeEval": true`);
		}
	}
}

function createCharacteristic(entry, context, label) {
	if (!entry || typeof entry.characteristic !== "string" || !entry.characteristic) {
		throw new Error(`${label}: a characteristic entry has no "characteristic" name`);
	}

	const name = entry.characteristic;
	const where = `${label} ${name}`;
	const characteristic = { name, props: entry.props || {} };
	const { minValue, maxValue } = characteristic.props;
	if (typeof minValue === "number" && typeof maxValue === "number" && minValue > maxValue) {
		throw new Error(`${where}: "minValue" (${minValue}) is higher than "maxValue" (${maxValue})`);
	}

	if (entry.get) characteristic.get = createAction(entry.get, context, `${where} get`);
	if (entry.set) {
		characteristic.set = createAction(entry.set, context, `${where} set`);
		checkTemplates(characteristic.set, context, `${where} set`);
	}

	return characteristic;
}

/** @param {string} label Names the device or service in messages, for example `Device "Lamp"` */
function createCharacteristics(entries, context, label) {
	const characteristics = (entries || []).map((entry) => createCharacteristic(entry, context, label));
	const seen = new Set();
	for (const { name } of characteristics) {
		if (seen.has(name)) {
			throw new Error(`${label}: characteristic "${name}" is listed twice`);
		}
		seen.add(name);
	}
	return characteristics;
}

/**
 * Each additional service keeps its values in `state[id]`, next to the characteristics of the device in `state`.
 * An id that equals the name of a characteristic of the device would clash with it.
 */
function createAdditionalServices(entries, device, state, context) {
	const primaryNames = new Set((device.characteristics || []).map((entry) => entry && entry.characteristic));
	const services = [];
	const ids = new Set();

	(entries || []).forEach((entry, index) => {
		// The form shows an empty row for a list that has no entries; it is not a service
		if (entry && typeof entry === "object" && Object.keys(entry).length === 0) {
			return;
		}

		const where = `Device "${device.name}" additional service ${index + 1}`;
		if (!entry || typeof entry.id !== "string" || !entry.id.trim()) {
			throw new Error(`${where} has no "id"`);
		}
		const id = entry.id;
		const label = `Device "${device.name}" service "${id}"`;
		if (typeof entry.service !== "string" || !entry.service) {
			throw new Error(`${label} has no "service"`);
		}
		if (ids.has(id)) {
			throw new Error(`Device "${device.name}": the service id "${id}" is used twice`);
		}
		if (id === "__proto__" || primaryNames.has(id)) {
			throw new Error(`${label}: the id clashes with a characteristic of the device, choose another one`);
		}
		ids.add(id);

		state[id] = {};
		services.push({
			id,
			name: typeof entry.name === "string" && entry.name ? entry.name : `${device.name} ${id}`,
			service: entry.service,
			optionCharacteristic: entry.optionCharacteristic || [],
			characteristics: createCharacteristics(entry.characteristics, context, label),
			state: state[id],
		});
	});

	return services;
}

// A sensor, lock, door or alarm whose current state is not set up shows its safe state ("no smoke", "closed")
// for ever, so HomeKit gets an error for it instead. Said at the start, for every service of the device.
function warnAboutMissingStates(device, characteristics, additionalServices, warn) {
	if (!warn) return;
	const services = [
		{
			service: device.service,
			entries: characteristics,
			where: `Device "${device.name}"`,
			kind: `the service ${device.service}`,
		},
		...additionalServices.map((extra) => ({
			service: extra.service,
			entries: extra.characteristics,
			where: `Device "${device.name}" service "${extra.id}"`,
			kind: `the service ${extra.service}`,
		})),
	];
	for (const { service, entries, where, kind } of services) {
		for (const name of missingMainStates(service, entries)) {
			warn(
				`${where}: ${kind} has no "${name}" with a "get" or "set" action, so HomeKit shows "No Response" for it. Add it to "characteristics"; without it the sensor would always show its safe state`
			);
		}
	}
}

/**
 * Validates a platform device and merges the platform `defaults` under its own settings.
 *
 * An unreadable bearerToken does not throw: it is reported in `authError` so the device can log it
 * and fail its requests instead of falling back to Basic authentication.
 *
 * @param {Object} device One entry of the platform `devices`
 * @param {Object} [defaults] The platform `defaults`
 * @param {{warn?: Function}} [options]
 */
function normalizeDevice(device, defaults = {}, options = {}) {
	if (!device || typeof device.name !== "string" || !device.name) {
		throw new Error('A device has no "name"');
	}
	if (typeof device.service !== "string" || !device.service) {
		throw new Error(`Device "${device.name}" has no "service"`);
	}

	const settings = {};
	for (const key of SETTING_KEYS) {
		const value = device[key] !== undefined ? device[key] : defaults[key];
		if (value !== undefined) {
			settings[key] = value;
		}
	}

	const forceRefreshDelay = settings.forceRefreshDelay || 0;
	const token = resolveToken(settings.bearerToken, `Device "${device.name}"`);
	// The headers of the platform defaults come first, so that a device can replace them by name
	const headers = resolveHeaders(mergeHeaders(defaults.headers, device.headers), `Device "${device.name}"`);
	const state = {};
	const context = { state, warn: options.warn, allowUnsafeEval: settings.allowUnsafeEval === true };

	const characteristics = createCharacteristics(device.characteristics, context, `Device "${device.name}"`);
	const additionalServices = createAdditionalServices(device.additionalServices, device, state, context);
	warnAboutMissingStates(device, characteristics, additionalServices, context.warn);

	return {
		id: deviceId(device),
		name: device.name,
		enabled: device.enabled !== false,
		service: device.service,
		optionCharacteristic: device.optionCharacteristic || [],
		information: {
			manufacturer: informationValue(settings.manufacturer, DEFAULT_INFORMATION.manufacturer),
			model: informationValue(settings.model, DEFAULT_INFORMATION.model),
			serialNumber: informationValue(settings.serialNumber, DEFAULT_INFORMATION.serialNumber),
		},
		forceRefreshDelay,
		setterDelay: settings.setterDelay || 0,
		debug: settings.debug,
		statusFault: settings.statusFault === true,
		auth: {
			username: settings.username || "",
			password: settings.password || "",
			bearerToken: token.bearerToken,
			immediately: settings.immediately !== undefined ? settings.immediately : true,
		},
		allowUnsafeEval: context.allowUnsafeEval,
		authError: token.error || headers.error || null,
		http: {
			timeout: settings.timeout,
			retries: settings.retries,
			cacheTTL: settings.cacheTTL !== undefined ? settings.cacheTTL : forceRefreshDelay,
			maxConcurrent: settings.maxConcurrent,
			headers: headers.headers,
		},
		state,
		characteristics,
		additionalServices,
	};
}

// The validation turns a number or a boolean into text ("name": 12 is "12"), so the same is done here for a device
// that is not checked yet. A checked and an unchecked device of one entry then give the same name and identifier.
function textOf(value) {
	return typeof value === "number" || typeof value === "boolean"
		? String(value)
		: typeof value === "string"
			? value
			: "";
}

/** The name of a device as text, or "" when it has none. */
function deviceName(device) {
	return device && typeof device === "object" ? textOf(device.name) : "";
}

/** The identifier that names the accessory in HomeKit: the `id`, or the name when there is none. "" when there is neither. */
function deviceId(device) {
	return device && typeof device === "object" ? textOf(device.id) || textOf(device.name) : "";
}

module.exports = { normalizeDevice, deviceId, deviceName };
