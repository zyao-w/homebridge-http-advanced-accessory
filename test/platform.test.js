const HttpAdvancedPlatform = require("../src/platform.js");

class FakeCharacteristic {
	constructor(displayName, format = "string") {
		this.displayName = displayName;
		this.props = { format };
		this.value = null;
		this.setProps = jest.fn((props) => Object.assign(this.props, props));
		this.updateValue = jest.fn((value) => {
			this.value = value;
		});
	}
	onGet(handler) {
		this.getHandler = handler;
		return this;
	}
	onSet(handler) {
		this.setHandler = handler;
		return this;
	}
}

class FakeService {
	constructor(name) {
		this.displayName = name;
		this.UUID = this.constructor.UUID;
		this.characteristics = [];
		this.optionalCharacteristics = [];
	}
	addCharacteristic(characteristic) {
		if (!this.characteristics.includes(characteristic)) this.characteristics.push(characteristic);
		return characteristic;
	}
	setCharacteristic() {
		return this;
	}
}

class InformationService extends FakeService {
	static UUID = "information";
	constructor(name) {
		super(name);
		this.values = {};
	}
	setCharacteristic(characteristic, value) {
		this.values[characteristic] = value;
		return this;
	}
}

class SwitchService extends FakeService {
	static UUID = "switch";
	constructor(name) {
		super(name);
		this.characteristics = [new FakeCharacteristic("On", "bool"), new FakeCharacteristic("Name")];
	}
}

class LightService extends FakeService {
	static UUID = "light";
	constructor(name) {
		super(name);
		this.characteristics = [new FakeCharacteristic("On", "bool")];
		this.optionalCharacteristics = [
			new FakeCharacteristic("Brightness", "int"),
			new FakeCharacteristic("PM2.5 Density", "float"),
		];
	}
}

class HumidityService extends FakeService {
	static UUID = "humidity";
	constructor(name) {
		super(name);
		this.characteristics = [new FakeCharacteristic("Current Relative Humidity", "float")];
		this.optionalCharacteristics = [new FakeCharacteristic("Status Fault", "int")];
	}
}

class BatteryService extends FakeService {
	static UUID = "battery";
	constructor(name) {
		super(name);
		this.characteristics = [new FakeCharacteristic("Status Low Battery", "int")];
		this.optionalCharacteristics = [new FakeCharacteristic("Battery Level", "int")];
	}
}

class HeaterCoolerService extends FakeService {
	static UUID = "heater";
	constructor(name) {
		super(name);
		// HomeKit names these with a hyphen, which is how HAP-NodeJS has them
		this.characteristics = [
			new FakeCharacteristic("Current Heater-Cooler State", "int"),
			new FakeCharacteristic("Target Heater-Cooler State", "int"),
		];
		this.optionalCharacteristics = [new FakeCharacteristic("PM2.5 Density", "float")];
	}
}

class FakeAccessory {
	constructor(displayName, UUID) {
		this.displayName = displayName;
		this.UUID = UUID;
		this.services = [];
		this.context = {};
	}
	getService(Type) {
		return this.services.find((service) => service instanceof Type);
	}
	addService(Type, name, subtype) {
		// A service that was removed before can be added again, as in HAP-NodeJS
		if (typeof Type === "object") {
			this.services.push(Type);
			return Type;
		}
		const service = new Type(name);
		service.subtype = subtype;
		this.services.push(service);
		return service;
	}
	removeService(service) {
		this.services = this.services.filter((existing) => existing !== service);
	}
}

class HapStatusError extends Error {
	constructor(status) {
		super("HAP status " + status);
		this.status = status;
	}
}

function makeApi(storagePath) {
	const listeners = {};
	return {
		...(storagePath ? { user: { storagePath: () => storagePath } } : {}),
		hap: {
			Service: {
				AccessoryInformation: InformationService,
				Switch: SwitchService,
				Lightbulb: LightService,
				HeaterCooler: HeaterCoolerService,
				HumiditySensor: HumidityService,
				BatteryService,
			},
			Characteristic: {
				Manufacturer: "m",
				Model: "mo",
				SerialNumber: "s",
				StatusFault: { NO_FAULT: 0, GENERAL_FAULT: 1 },
			},
			uuid: { generate: (seed) => "uuid:" + seed },
			HapStatusError,
			HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
		},
		platformAccessory: FakeAccessory,
		on: (event, handler) => {
			listeners[event] = handler;
		},
		emit: (event) => listeners[event](),
		registerPlatformAccessories: jest.fn(),
		updatePlatformAccessories: jest.fn(),
		unregisterPlatformAccessories: jest.fn(),
	};
}

const fetchMock = jest.fn();
const originalFetch = global.fetch;
let responses;

beforeEach(() => {
	responses = {};
	fetchMock.mockReset();
	fetchMock.mockImplementation(async (url) => {
		const response = responses[url];
		if (response instanceof Error) throw response;
		if (response && typeof response === "object") {
			return { status: response.status, text: async () => response.body || "" };
		}
		return { status: 200, text: async () => (response === undefined ? "1" : response) };
	});
	global.fetch = fetchMock;
});

afterEach(() => {
	global.fetch = originalFetch;
	jest.useRealTimers();
});

function launch(config, { cached = [], storagePath } = {}) {
	const api = makeApi(storagePath);
	const log = Object.assign(jest.fn(), { error: jest.fn() });
	const platform = new HttpAdvancedPlatform(log, { platform: "HttpAdvancedPlatform", ...config }, api);
	cached.forEach((accessory) => platform.configureAccessory(accessory));
	api.emit("didFinishLaunching");
	return { api, log, platform };
}

const registered = (api) => (api.registerPlatformAccessories.mock.calls[0] || [])[2] || [];
const serviceOf = (accessory, UUID = "switch") => accessory.services.find((service) => service.UUID === UUID);
const urlOf = (call) => fetchMock.mock.calls[call][0];
const initOf = (call) => fetchMock.mock.calls[call][1];

const switchDevice = (extra = {}) => ({
	name: "Pump",
	service: "Switch",
	characteristics: [
		{
			characteristic: "On",
			get: { url: "http://h/status", mappers: [{ type: "static", mapping: [{ from: "RUN", to: "1" }] }] },
			set: { url: "http://h/set?v={value}", mappers: [{ type: "static", mapping: [{ from: "1", to: "on" }] }] },
		},
	],
	...extra,
});

describe("registering accessories", () => {
	test("registers a new accessory per device with a UUID derived from the name", () => {
		const { api, log } = launch({ devices: [switchDevice(), { name: "Fan", service: "Switch" }] });
		const [call] = api.registerPlatformAccessories.mock.calls;
		expect(call.slice(0, 2)).toEqual(["homebridge-http-advanced-accessory-zyao", "HttpAdvancedPlatform"]);
		expect(call[2].map((a) => [a.displayName, a.UUID])).toEqual([
			["Pump", "uuid:HttpAdvancedPlatform:Pump"],
			["Fan", "uuid:HttpAdvancedPlatform:Fan"],
		]);
		expect(api.updatePlatformAccessories).not.toHaveBeenCalled();
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
		expect(log.error).not.toHaveBeenCalled();
	});

	test("an explicit id keeps the UUID when the device is renamed", () => {
		const { api } = launch({ devices: [{ name: "Renamed pump", id: "pump-1", service: "Switch" }] });
		expect(registered(api)[0].UUID).toBe("uuid:HttpAdvancedPlatform:pump-1");
	});

	test("restores a cached accessory instead of registering it again", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:Pump");
		cached.addService(SwitchService, "Old");
		cached.addService(LightService, "Leftover");
		const oldSwitch = serviceOf(cached);

		const { api } = launch({ devices: [switchDevice()] }, { cached: [cached] });

		expect(api.registerPlatformAccessories).not.toHaveBeenCalled();
		expect(api.updatePlatformAccessories).toHaveBeenCalledWith([cached]);
		// The services are rebuilt from the configuration
		expect(cached.services.map((s) => s.UUID).sort()).toEqual(["information", "switch"]);
		expect(serviceOf(cached)).not.toBe(oldSwitch);
		expect(serviceOf(cached).characteristics[0].getHandler).toBeInstanceOf(Function);
	});

	test("unregisters cached accessories of devices that are no longer configured", () => {
		const stale = new FakeAccessory("Gone", "uuid:HttpAdvancedPlatform:Gone");
		const { api } = launch({ devices: [switchDevice()] }, { cached: [stale] });
		expect(api.unregisterPlatformAccessories).toHaveBeenCalledWith(
			"homebridge-http-advanced-accessory-zyao",
			"HttpAdvancedPlatform",
			[stale]
		);
	});

	test("a device that fails to load keeps its cached accessory", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:Pump");
		const { api, log } = launch(
			{ devices: [{ name: "Pump", service: "Switch", forceRefreshDelays: 5 }] },
			{ cached: [cached] }
		);
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
		expect(log.error).toHaveBeenCalledWith('Device "Pump": has an unknown setting "forceRefreshDelays"');
	});

	test("reports devices that cannot be loaded and continues with the others", () => {
		const { api, log } = launch({
			devices: [
				{ service: "Switch" },
				{ name: "NoService", service: "Nope" },
				{ name: "NoUrl", service: "Switch", characteristics: [{ characteristic: "On", get: {} }] },
				{ name: "Twice", service: "Switch", characteristics: [{ characteristic: "On" }, { characteristic: "On" }] },
				{ name: "Good", service: "Switch" },
			],
		});
		expect(registered(api).map((a) => a.displayName)).toEqual(["Good"]);
		expect(log.error).toHaveBeenCalledTimes(4);
		expect(log.error.mock.calls.map(([message]) => message).join("\n")).toMatch(/unknown service "Nope"/);
		expect(log.error.mock.calls.map(([message]) => message).join("\n")).toMatch(/On get has no url/);
		expect(log.error.mock.calls.map(([message]) => message).join("\n")).toMatch(/"On" is listed twice/);
	});

	test("rejects two devices with the same identifier", () => {
		const { api, log } = launch({
			devices: [
				{ name: "A", id: "same", service: "Switch" },
				{ name: "B", id: "same", service: "Switch" },
			],
		});
		expect(registered(api).map((a) => a.displayName)).toEqual(["A"]);
		expect(log.error).toHaveBeenCalledWith(expect.stringContaining("same identifier"));
	});

	test("reports unknown platform settings", () => {
		const { log } = launch({ devises: [] });
		expect(log.error).toHaveBeenCalledWith('Platform configuration: has an unknown setting "devises"');
	});

	test("requires allowUnsafeEval for script mappers", () => {
		const device = {
			name: "Scripted",
			service: "Switch",
			characteristics: [{ characteristic: "On", get: { url: "u", mappers: [{ type: "script", script: "value" }] } }],
		};
		const refused = launch({ devices: [device] });
		expect(registered(refused.api)).toEqual([]);
		expect(refused.log.error).toHaveBeenCalledWith(expect.stringContaining('"allowUnsafeEval": true'));

		const allowed = launch({ devices: [{ ...device, allowUnsafeEval: true }] });
		expect(registered(allowed.api)).toHaveLength(1);

		const fromDefaults = launch({ defaults: { allowUnsafeEval: true }, devices: [device] });
		expect(registered(fromDefaults.api)).toHaveLength(1);
	});
});

describe("disabled devices", () => {
	const disabled = (extra = {}) => switchDevice({ enabled: false, forceRefreshDelay: 1, ...extra });

	test("a device is enabled unless it says otherwise", () => {
		const { log } = launch({ devices: [switchDevice()] });
		expect(log).not.toHaveBeenCalledWith(expect.stringContaining("disabled"));
	});

	test("keeps the accessory registered with its services and logs that it is disabled", () => {
		const { api, log } = launch({ devices: [disabled()] });
		expect(registered(api).map((a) => a.displayName)).toEqual(["Pump"]);
		expect(serviceOf(registered(api)[0])).toBeDefined();
		expect(log).toHaveBeenCalledWith(expect.stringContaining('Configured Device "Pump" (disabled)'));
		expect(log).toHaveBeenCalledWith(
			"[Pump] Device is disabled: no requests are sent and HomeKit shows it as not responding"
		);
	});

	test("keeps the cached accessory", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:Pump");
		const { api } = launch({ devices: [disabled()] }, { cached: [cached] });
		expect(api.updatePlatformAccessories).toHaveBeenCalledWith([cached]);
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});

	test("sends no request, not even for the polling", async () => {
		jest.useFakeTimers();
		launch({ devices: [disabled()] });
		await jest.advanceTimersByTimeAsync(5000);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("answers reads and writes with a communication error and still answers Name", async () => {
		const { api } = launch({ devices: [disabled()] });
		const [on, name] = serviceOf(registered(api)[0]).characteristics;
		await expect(on.getHandler()).rejects.toMatchObject({ status: -70402 });
		await expect(on.setHandler(1)).rejects.toMatchObject({ status: -70402 });
		expect(await name.getHandler()).toBe("Pump");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("still reports a configuration that is wrong", () => {
		const { api, log } = launch({ devices: [disabled({ service: "Nonsense" })] });
		expect(registered(api)).toEqual([]);
		expect(log.error).toHaveBeenCalled();
	});

	test("enabled: true works like no setting, and the setting is not allowed in the defaults", () => {
		const on = launch({ devices: [switchDevice({ enabled: true })] });
		expect(registered(on.api)).toHaveLength(1);

		const inDefaults = launch({ defaults: { enabled: false }, devices: [switchDevice()] });
		expect(inDefaults.log.error).toHaveBeenCalledWith(expect.stringContaining('unknown setting "enabled"'));
	});
});

describe("status of the devices", () => {
	const fs = require("fs");
	const os = require("os");
	const path = require("path");
	let storagePath;
	const statusFile = () => path.join(storagePath, "homebridge-http-advanced-accessory", "status.json");
	const status = () => JSON.parse(fs.readFileSync(statusFile(), "utf8"));

	beforeEach(() => {
		storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "platform-status-"));
	});
	afterEach(() => {
		fs.rmSync(storagePath, { recursive: true, force: true });
	});

	test("is written when the devices are set up, with the ones that cannot load", () => {
		launch(
			{
				devices: [
					switchDevice(),
					{ name: "Off", service: "Switch", enabled: false },
					{ name: "Broken", service: "Nonsense" },
				],
			},
			{ storagePath }
		);
		const devices = status().devices;
		expect(devices.map((d) => [d.name, d.enabled, d.loaded])).toEqual([
			["Pump", true, true],
			["Off", false, true],
			["Broken", true, false],
		]);
		expect(devices[2].error).toContain("Nonsense");
		expect(devices[0].characteristics).toEqual([{ key: "On", state: "idle" }]);
		expect(devices[0].polling).toBe(false);
	});

	test("follows the reads: a value, then a failure with its reason, then the recovery", async () => {
		const { api, platform } = launch({ devices: [switchDevice()] }, { storagePath });
		const on = serviceOf(registered(api)[0]).characteristics[0];

		responses["http://h/status"] = "RUN";
		await on.getHandler();
		platform.status.flush();
		expect(status().devices[0].characteristics[0]).toMatchObject({ key: "On", state: "ok", lastValue: "1" });

		responses["http://h/status"] = new Error("ECONNREFUSED");
		await expect(on.getHandler()).rejects.toBeDefined();
		platform.status.flush();
		expect(status().devices[0].characteristics[0]).toMatchObject({ state: "failing", lastError: "ECONNREFUSED" });

		responses["http://h/status"] = "RUN";
		await on.getHandler();
		platform.status.flush();
		expect(status().devices[0].characteristics[0].state).toBe("ok");
	});

	test("follows the polling of a device", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = new Error("down");
		const { platform } = launch({ devices: [switchDevice({ forceRefreshDelay: 5 })] }, { storagePath });
		await jest.advanceTimersByTimeAsync(10);
		platform.status.flush();
		expect(status().devices[0].polling).toBe(true);
		expect(status().devices[0].characteristics[0]).toMatchObject({ state: "failing", lastError: "down" });
	});

	test("a disabled device records nothing about reads", async () => {
		const { api } = launch({ devices: [switchDevice({ enabled: false })] }, { storagePath });
		await expect(serviceOf(registered(api)[0]).characteristics[0].getHandler()).rejects.toBeDefined();
		expect(status().devices[0].characteristics).toEqual([]);
	});

	test("marks the plugin as stopped when Homebridge shuts down", () => {
		const { api } = launch({ devices: [switchDevice()] }, { storagePath });
		expect(status().stopped).toBe(false);
		api.emit("shutdown");
		expect(status().stopped).toBe(true);
	});

	test("contains no token, header value or URL", async () => {
		responses["http://h/status"] = new Error("HTTP 500");
		const { api, platform } = launch(
			{
				devices: [
					switchDevice({
						bearerToken: "secret-token-123",
						headers: [{ name: "X-Api-Key", value: "secret-header-456" }],
					}),
				],
			},
			{ storagePath }
		);
		await expect(serviceOf(registered(api)[0]).characteristics[0].getHandler()).rejects.toBeDefined();
		platform.status.flush();
		const text = fs.readFileSync(statusFile(), "utf8");
		for (const secret of ["secret-token-123", "secret-header-456", "http://h", "X-Api-Key"]) {
			expect(text).not.toContain(secret);
		}
	});

	test("does not stop the devices when the file cannot be written", () => {
		const blocker = path.join(storagePath, "blocked");
		fs.writeFileSync(blocker, "a file where the directory should be");
		const { api, log } = launch({ devices: [switchDevice()] }, { storagePath: blocker });
		expect(registered(api)).toHaveLength(1);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("cannot be written"));
	});
});

describe("accessory information", () => {
	// The fake HAP names its characteristics m (Manufacturer), mo (Model) and s (SerialNumber)
	const informationOf = (config) => {
		const { api } = launch(config);
		return registered(api)[0].getService(InformationService).values;
	};

	test("keeps the generic values when nothing is configured", () => {
		expect(informationOf({ devices: [switchDevice()] })).toEqual({
			m: "Custom Manufacturer",
			mo: "HTTP Accessory Model",
			s: "HTTP Accessory Serial Number",
		});
	});

	test("uses the device settings over the platform defaults", () => {
		const device = switchDevice({ model: "Pump 3000", serialNumber: "SN-42" });
		expect(informationOf({ defaults: { manufacturer: "Acme", model: "Generic" }, devices: [device] })).toEqual({
			m: "Acme",
			mo: "Pump 3000",
			s: "SN-42",
		});
	});

	test("does not change the identity of the accessory", () => {
		const plain = registered(launch({ devices: [switchDevice()] }).api)[0].UUID;
		const described = registered(launch({ devices: [switchDevice({ serialNumber: "SN-42" })] }).api)[0].UUID;
		expect(described).toBe(plain);
	});
});

describe("characteristics", () => {
	test("binds the optional characteristics that are listed and warns about unknown ones", () => {
		const { api, log } = launch({
			devices: [
				{
					name: "Lamp",
					service: "Lightbulb",
					optionCharacteristic: ["Brightness"],
					characteristics: [
						{ characteristic: "On" },
						{ characteristic: "Brightness", props: { minValue: 10 } },
						{ characteristic: "Hue" },
					],
				},
			],
		});
		const service = serviceOf(registered(api)[0], "light");
		expect(service.characteristics.map((c) => c.displayName)).toEqual(["On", "Brightness"]);
		expect(service.characteristics[1].setProps).toHaveBeenCalledWith({ minValue: 10 });
		expect(service.characteristics[0].setProps).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(expect.stringContaining('no characteristic "Hue"'));
	});

	test("matches characteristics by display name without spaces", () => {
		const { api } = launch({
			devices: [
				{
					name: "Air",
					service: "Lightbulb",
					optionCharacteristic: ["PM2.5Density"],
					characteristics: [{ characteristic: "PM2.5Density", get: { url: "http://h/air" } }],
				},
			],
		});
		expect(serviceOf(registered(api)[0], "light").characteristics.map((c) => c.displayName)).toContain("PM2.5 Density");
	});
});

describe("reading", () => {
	const characteristicOf = (api) => serviceOf(registered(api)[0]).characteristics[0];

	test("answers a get with the mapped value and updates the characteristic", async () => {
		responses["http://h/status"] = "RUN";
		const { api } = launch({ devices: [switchDevice()] });
		const characteristic = characteristicOf(api);
		expect(await characteristic.getHandler()).toBe("1");
		expect(characteristic.updateValue).toHaveBeenCalledWith("1");
	});

	test("fails a get with a communication error and logs the reason", async () => {
		responses["http://h/status"] = new Error("ECONNREFUSED");
		const { api, log } = launch({ devices: [switchDevice()] });
		await expect(characteristicOf(api).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith("[Pump] GetState function failed: %s", "ECONNREFUSED");
	});

	test("fails a get with a communication error when the server answers outside 2xx", async () => {
		responses["http://h/status"] = { status: 401, body: '{"detail":"Not authenticated"}' };
		const { api, log } = launch({ devices: [switchDevice()] });
		await expect(characteristicOf(api).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith("[Pump] GetState function failed: %s", "HTTP 401 Unauthorized");
	});

	test("resultOnError also covers an answer outside 2xx", async () => {
		responses["http://h/status"] = { status: 503, body: "" };
		const device = switchDevice();
		device.characteristics[0].get.resultOnError = "0";
		const { api } = launch({ devices: [device] });
		expect(await characteristicOf(api).getHandler()).toBe("0");
	});

	test("uses resultOnError instead of failing", async () => {
		responses["http://h/status"] = new Error("down");
		const device = switchDevice();
		device.characteristics[0].get.resultOnError = "0";
		const { api } = launch({ devices: [device] });
		expect(await characteristicOf(api).getHandler()).toBe("0");
	});

	test("follows the inconclusive fallback action", async () => {
		responses["http://h/a"] = "MAYBE";
		responses["http://h/b"] = "RUN";
		const { api } = launch({
			devices: [
				{
					name: "Pump",
					service: "Switch",
					characteristics: [
						{
							characteristic: "On",
							get: {
								url: "http://h/a",
								mappers: [{ type: "static", mapping: [{ from: "MAYBE", to: "inconclusive" }] }],
								inconclusive: { url: "http://h/b", mappers: [{ type: "static", mapping: [{ from: "RUN", to: "1" }] }] },
							},
						},
					],
				},
			],
		});
		expect(await characteristicOf(api).getHandler()).toBe("1");
	});

	test("answers the Name characteristic with the device name", async () => {
		const { api } = launch({ devices: [switchDevice()] });
		const name = serviceOf(registered(api)[0]).characteristics[1];
		expect(name.displayName).toBe("Name");
		expect(await name.getHandler()).toBe("Pump");
	});

	test("a characteristic without a get action answers with its current value", async () => {
		const { api } = launch({ devices: [{ name: "Pump", service: "Switch" }] });
		const characteristic = characteristicOf(api);
		characteristic.value = true;
		expect(await characteristic.getHandler()).toBe(true);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("simultaneous gets of the same request issue one HTTP request", async () => {
		responses["http://h/status"] = "1";
		const { api } = launch({
			devices: [
				{
					name: "Lamp",
					service: "Lightbulb",
					optionCharacteristic: ["Brightness"],
					characteristics: [
						{ characteristic: "On", get: { url: "http://h/status" } },
						{ characteristic: "Brightness", get: { url: "http://h/status" } },
					],
				},
			],
		});
		await Promise.all(serviceOf(registered(api)[0], "light").characteristics.map((c) => c.getHandler()));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("writing", () => {
	const characteristicOf = (api) => serviceOf(registered(api)[0]).characteristics[0];

	test("sends the mapped value", async () => {
		const { api } = launch({ devices: [switchDevice()] });
		await characteristicOf(api).setHandler("1");
		expect(urlOf(0)).toBe("http://h/set?v=on");
	});

	test("scales the value of a set and fails before sending when it is not a number", async () => {
		const scale = { type: "scale", inputMin: 0, inputMax: 100, outputMin: 0, outputMax: 255, round: 0 };
		const device = switchDevice({
			characteristics: [{ characteristic: "On", set: { url: "http://h/level/{value}", mappers: [scale] } }],
		});
		const { api, log } = launch({ devices: [device] });
		const characteristic = characteristicOf(api);

		await characteristic.setHandler(50);
		expect(urlOf(0)).toBe("http://h/level/128");

		fetchMock.mockClear();
		await expect(characteristic.setHandler("abc")).rejects.toMatchObject({ status: -70402 });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(
			"[Pump] SetState function failed: %s",
			"The mappers could not convert the value abc, nothing was sent"
		);
	});

	test("scales a polled value and treats a non-number as an error", async () => {
		jest.useFakeTimers();
		responses["http://h/level"] = "255";
		const scale = { type: "scale", inputMin: 0, inputMax: 255, outputMin: 0, outputMax: 1 };
		const device = switchDevice({
			forceRefreshDelay: 5,
			characteristics: [{ characteristic: "On", get: { url: "http://h/level", mappers: [scale] } }],
		});
		const { api } = launch({ devices: [device] });
		const characteristic = characteristicOf(api);
		await jest.advanceTimersByTimeAsync(0);
		expect(await characteristic.getHandler()).toBe(1);

		responses["http://h/level"] = "offline";
		await jest.advanceTimersByTimeAsync(5000);
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("templates see the value and the state keyed by characteristic name", async () => {
		const { api } = launch({
			devices: [
				{
					name: "Lamp",
					service: "Lightbulb",
					characteristics: [
						{
							characteristic: "On",
							set: {
								url: "http://h/p?x=${state.On}&v={value}",
								httpMethod: "POST",
								body: "n=${value == 1 ? 'a' : 'b'}",
							},
						},
					],
				},
			],
		});
		const service = serviceOf(registered(api)[0], "light");
		await service.characteristics[0].setHandler(1);
		expect(urlOf(0)).toBe("http://h/p?x=undefined&v=1");
		expect(initOf(0).method).toBe("POST");
		expect(Buffer.from(initOf(0).body).toString()).toBe("n=a");

		// A successful set becomes part of the state seen by later templates
		await service.characteristics[0].setHandler(0);
		expect(urlOf(1)).toBe("http://h/p?x=1&v=0");
	});

	test("fails a set with a communication error when the server answers outside 2xx", async () => {
		responses["http://h/set?v=on"] = { status: 500, body: "" };
		const { api, log } = launch({ devices: [switchDevice()] });
		await expect(characteristicOf(api).setHandler("1")).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith("[Pump] SetState function failed: %s", "HTTP 500 Internal Server Error");
	});

	test("fails a set with a communication error", async () => {
		responses["http://h/set?v=on"] = new Error("ECONNREFUSED");
		const { api, log } = launch({ devices: [switchDevice()] });
		await expect(characteristicOf(api).setHandler("1")).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith("[Pump] SetState function failed: %s", "ECONNREFUSED");
	});

	test("refuses a template the expression language does not offer unless allowUnsafeEval is set", () => {
		const device = {
			name: "Pump",
			service: "Switch",
			characteristics: [{ characteristic: "On", set: { url: "http://h/${[1].map(n => n)}" } }],
		};
		const refused = launch({ devices: [device] });
		expect(registered(refused.api)).toEqual([]);
		expect(refused.log.error).toHaveBeenCalledWith(expect.stringContaining('"allowUnsafeEval": true'));

		expect(registered(launch({ devices: [{ ...device, allowUnsafeEval: true }] }).api)).toHaveLength(1);
	});

	test("reports a template that fails when it runs as a communication error without sending a request", async () => {
		const { api } = launch({
			devices: [
				{
					name: "Pump",
					service: "Switch",
					allowUnsafeEval: true,
					characteristics: [{ characteristic: "On", set: { url: "http://h/${missing.prop}" } }],
				},
			],
		});
		await expect(characteristicOf(api).setHandler(1)).rejects.toMatchObject({ status: -70402 });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("a characteristic without a set action accepts the value", async () => {
		const { api } = launch({ devices: [{ name: "Pump", service: "Switch" }] });
		await expect(characteristicOf(api).setHandler(1)).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("setterDelay answers at once and sends only the last value", async () => {
		jest.useFakeTimers();
		const { api } = launch({ devices: [switchDevice({ setterDelay: 1000 })] });
		const characteristic = characteristicOf(api);
		await characteristic.setHandler("0");
		await characteristic.setHandler("1");
		expect(fetchMock).not.toHaveBeenCalled();
		await jest.advanceTimersByTimeAsync(1000);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(urlOf(0)).toBe("http://h/set?v=on");
	});
});

describe("status fault", () => {
	const room = (extra = {}) => ({
		name: "Room",
		service: "Switch",
		forceRefreshDelay: 5,
		statusFault: true,
		characteristics: [],
		additionalServices: [
			{
				id: "first",
				service: "HumiditySensor",
				characteristics: [{ characteristic: "CurrentRelativeHumidity", get: { url: "http://h/first" } }],
			},
			{
				id: "second",
				service: "HumiditySensor",
				characteristics: [{ characteristic: "CurrentRelativeHumidity", get: { url: "http://h/second" } }],
			},
		],
		...extra,
	});
	const faultOf = (accessory, id) =>
		accessory.services.find((s) => s.subtype === id).characteristics.find((c) => c.displayName === "Status Fault");

	test("is off by default", () => {
		const { api } = launch({ devices: [room({ statusFault: undefined })] });
		expect(faultOf(registered(api)[0], "first")).toBeUndefined();
	});

	test("follows the reads of each service on its own", async () => {
		jest.useFakeTimers();
		responses["http://h/first"] = "40";
		responses["http://h/second"] = "50";
		const { api } = launch({ devices: [room()] });
		const first = faultOf(registered(api)[0], "first");
		const second = faultOf(registered(api)[0], "second");
		await jest.advanceTimersByTimeAsync(0);
		expect([first.value, second.value]).toEqual([0, 0]);

		responses["http://h/first"] = { status: 503, body: "" };
		await jest.advanceTimersByTimeAsync(5000);
		expect([first.value, second.value]).toEqual([1, 0]);

		responses["http://h/first"] = "41";
		await jest.advanceTimersByTimeAsync(5000);
		expect([first.value, second.value]).toEqual([0, 0]);
	});

	test("a failed read makes the service faulty when there is no polling", async () => {
		responses["http://h/first"] = { status: 500, body: "" };
		responses["http://h/second"] = "50";
		const { api } = launch({ devices: [room({ forceRefreshDelay: 0 })] });
		const accessory = registered(api)[0];
		const humidity = (id) => accessory.services.find((s) => s.subtype === id).characteristics[0];

		await expect(humidity("first").getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(faultOf(accessory, "first").value).toBe(1);

		responses["http://h/first"] = "40";
		await humidity("first").getHandler();
		expect(faultOf(accessory, "first").value).toBe(0);
	});

	test("a result that resultOnError replaces is not a fault", async () => {
		jest.useFakeTimers();
		responses["http://h/first"] = { status: 503, body: "" };
		const device = room();
		device.additionalServices[0].characteristics[0].get.resultOnError = "0";
		const { api } = launch({ devices: [device] });
		await jest.advanceTimersByTimeAsync(0);
		expect(faultOf(registered(api)[0], "first").value).toBe(0);
	});

	test("warns about a service without the characteristic and leaves it as it is", () => {
		const { log } = launch({ devices: [room({ characteristics: [{ characteristic: "On" }] })] });
		expect(log).toHaveBeenCalledWith(expect.stringContaining("the service Switch has no Status Fault characteristic"));
		expect(log).not.toHaveBeenCalledWith(expect.stringContaining('"first"'));
	});

	test("leaves a Status Fault that the configuration maps itself", async () => {
		jest.useFakeTimers();
		responses["http://h/fault"] = "0";
		responses["http://h/first"] = { status: 503, body: "" };
		const device = room({
			additionalServices: [
				{
					id: "first",
					service: "HumiditySensor",
					optionCharacteristic: ["StatusFault"],
					characteristics: [
						{ characteristic: "CurrentRelativeHumidity", get: { url: "http://h/first" } },
						{ characteristic: "StatusFault", get: { url: "http://h/fault" } },
					],
				},
			],
		});
		const { api } = launch({ devices: [device] });
		await jest.advanceTimersByTimeAsync(0);
		expect(faultOf(registered(api)[0], "first").value).toBe(0);
	});
});

describe("additional services", () => {
	const sensor = (extra = {}) => ({
		name: "Air",
		service: "Switch",
		forceRefreshDelay: 5,
		characteristics: [{ characteristic: "On", get: { url: "http://h/air" } }],
		additionalServices: [
			{
				id: "humidity",
				service: "HumiditySensor",
				characteristics: [
					{
						characteristic: "CurrentRelativeHumidity",
						get: { url: "http://h/air", mappers: [{ type: "jpath", jpath: "$.rh" }] },
					},
				],
			},
			{
				id: "battery",
				name: "Battery",
				service: "BatteryService",
				optionCharacteristic: ["BatteryLevel"],
				characteristics: [
					{ characteristic: "StatusLowBattery", get: { url: "http://h/battery/low" } },
					{ characteristic: "BatteryLevel", get: { url: "http://h/battery/level" } },
				],
			},
		],
		...extra,
	});
	const characteristicsOf = (accessory, UUID) => serviceOf(accessory, UUID).characteristics;
	const named = (accessory, UUID, name) =>
		serviceOf(accessory, UUID).characteristics.find((c) => c.displayName === name);

	test("adds the services to the accessory in order, each with its own identifier", () => {
		const { api } = launch({ devices: [sensor()] });
		const [accessory] = registered(api);
		expect(accessory.services.map((s) => [s.UUID, s.subtype, s.displayName])).toEqual([
			["information", undefined, undefined],
			["switch", undefined, "Air"],
			["humidity", "humidity", "Air humidity"],
			["battery", "battery", "Battery"],
		]);
	});

	test("reads every service and shares one request between services that use the same URL", async () => {
		jest.useFakeTimers();
		responses["http://h/air"] = '{"rh":55.5}';
		responses["http://h/battery/low"] = "0";
		responses["http://h/battery/level"] = "87";
		const { api } = launch({ devices: [sensor()] });
		const [accessory] = registered(api);
		await jest.advanceTimersByTimeAsync(0);

		expect(fetchMock.mock.calls.map((call) => call[0]).sort()).toEqual([
			"http://h/air",
			"http://h/battery/level",
			"http://h/battery/low",
		]);
		expect(await named(accessory, "humidity", "Current Relative Humidity").getHandler()).toBe(55.5);
		expect(await named(accessory, "battery", "Status Low Battery").getHandler()).toBe(0);
		expect(await named(accessory, "battery", "Battery Level").getHandler()).toBe(87);
	});

	test("templates reach the values of an additional service as state.<id>.<characteristic>", async () => {
		jest.useFakeTimers();
		responses["http://h/air"] = "{}";
		responses["http://h/battery/level"] = "87";
		const device = sensor();
		device.characteristics[0].set = { url: "http://h/set?battery=${state.battery.BatteryLevel}&v={value}" };
		const { api } = launch({ devices: [device] });
		const [accessory] = registered(api);
		await jest.advanceTimersByTimeAsync(0);

		await characteristicsOf(accessory, "switch")[0].setHandler(1);
		expect(fetchMock.mock.calls.map((call) => call[0])).toContain("http://h/set?battery=87&v=1");
	});

	test("two services can use the same characteristic name without sharing values or failures", async () => {
		jest.useFakeTimers();
		responses["http://h/a"] = "11";
		responses["http://h/b"] = { status: 503, body: "" };
		const battery = (id, url) => ({
			id,
			service: "BatteryService",
			optionCharacteristic: ["BatteryLevel"],
			characteristics: [{ characteristic: "BatteryLevel", get: { url } }],
		});
		const device = {
			name: "Pair",
			service: "Switch",
			forceRefreshDelay: 5,
			additionalServices: [battery("a", "http://h/a"), battery("b", "http://h/b")],
		};
		const { api, log } = launch({ devices: [device] });
		const [accessory] = registered(api);
		await jest.advanceTimersByTimeAsync(0);

		const [first, second] = accessory.services.filter((s) => s.UUID === "battery");
		const level = (service) => service.characteristics.find((c) => c.displayName === "Battery Level");
		expect(await level(first).getHandler()).toBe(11);
		await expect(level(second).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith(
			"[Pair] Poller for %s errored: %s",
			"b.BatteryLevel",
			"HTTP 503 Service Unavailable"
		);
		expect(log).not.toHaveBeenCalledWith("[Pair] Poller for %s errored: %s", "a.BatteryLevel", expect.anything());
	});

	test("a failed read in an additional service does not touch the others", async () => {
		jest.useFakeTimers();
		responses["http://h/air"] = '{"rh":40}';
		responses["http://h/battery/low"] = { status: 401, body: "" };
		responses["http://h/battery/level"] = "50";
		const { api } = launch({ devices: [sensor()] });
		const [accessory] = registered(api);
		await jest.advanceTimersByTimeAsync(0);

		await expect(named(accessory, "battery", "Status Low Battery").getHandler()).rejects.toMatchObject({
			status: -70402,
		});
		expect(await named(accessory, "battery", "Battery Level").getHandler()).toBe(50);
		expect(await named(accessory, "humidity", "Current Relative Humidity").getHandler()).toBe(40);
	});

	test("reads without polling answer from the request of the service", async () => {
		responses["http://h/air"] = '{"rh":61}';
		const device = sensor({ forceRefreshDelay: 0 });
		const { api } = launch({ devices: [device] });
		const [accessory] = registered(api);
		expect(await named(accessory, "humidity", "Current Relative Humidity").getHandler()).toBe(61);
	});

	test("rebuilds the services of a cached accessory, including the additional ones", () => {
		const cached = new FakeAccessory("Air", "uuid:HttpAdvancedPlatform:Air");
		cached.addService(SwitchService, "Old");
		cached.addService(BatteryService, "Leftover", "gone");

		const { api } = launch({ devices: [sensor()] }, { cached: [cached] });
		expect(api.updatePlatformAccessories).toHaveBeenCalledWith([cached]);
		expect(cached.services.map((s) => [s.UUID, s.subtype])).toEqual([
			["information", undefined],
			["switch", undefined],
			["humidity", "humidity"],
			["battery", "battery"],
		]);
	});

	test("a cached accessory keeps its services when an additional service is unknown", () => {
		const cached = new FakeAccessory("Air", "uuid:HttpAdvancedPlatform:Air");
		cached.addService(SwitchService, "Old");
		const before = [...cached.services];

		const device = sensor();
		device.additionalServices[0].service = "Nope";
		const { api, log } = launch({ devices: [device] }, { cached: [cached] });

		expect(log.error).toHaveBeenCalledWith('Device "Air" service "humidity" has an unknown service "Nope"');
		expect(api.updatePlatformAccessories).not.toHaveBeenCalled();
		expect(cached.services).toEqual(before);
	});

	test.each([
		["has no id", { id: undefined }, /additional service 1 has no "id"/],
		["has no service", { service: undefined }, /service "humidity" has no "service"/],
		["clashes with a characteristic", { id: "On" }, /the id clashes with a characteristic of the device/],
		["is the prototype", { id: "__proto__" }, /the id clashes/],
	])("refuses a service that %s and keeps the other devices", (_, change, message) => {
		const device = sensor();
		device.additionalServices[0] = { ...device.additionalServices[0], ...change };
		const { api, log } = launch({ devices: [device, switchDevice()] });
		expect(registered(api).map((a) => a.displayName)).toEqual(["Pump"]);
		expect(log.error).toHaveBeenCalledWith(expect.stringMatching(message));
	});

	test("refuses two services with the same id", () => {
		const device = sensor();
		device.additionalServices[1].id = "humidity";
		const { api, log } = launch({ devices: [device] });
		expect(registered(api)).toEqual([]);
		expect(log.error).toHaveBeenCalledWith('Device "Air": the service id "humidity" is used twice');
	});

	test("ignores the empty row that the form shows for an empty list", () => {
		const { api } = launch({ devices: [switchDevice({ additionalServices: [{}] })] });
		expect(registered(api)[0].services.map((s) => s.UUID)).toEqual(["information", "switch"]);
	});

	test("warns about a characteristic the additional service does not have", () => {
		const device = sensor();
		device.additionalServices[0].characteristics.push({ characteristic: "Nope" });
		const { log } = launch({ devices: [device] });
		expect(log).toHaveBeenCalledWith(
			'[Air] WARNING: service "humidity" (HumiditySensor) has no characteristic "Nope" to bind, or it is not listed in optionCharacteristic'
		);
	});

	test("the startup log counts the services", () => {
		const { log } = launch({ devices: [sensor()] });
		expect(log).toHaveBeenCalledWith('Configured Device "Air" with 4 characteristic(s) and 2 additional service(s)');
	});

	test("the identity of the accessory does not depend on the additional services", () => {
		const plain = registered(launch({ devices: [sensor({ additionalServices: [] })] }).api)[0].UUID;
		const extended = registered(launch({ devices: [sensor()] }).api)[0].UUID;
		expect(extended).toBe(plain);
	});
});

describe("polling", () => {
	const lamp = (extra = {}) => ({
		name: "Lamp",
		service: "Lightbulb",
		optionCharacteristic: ["Brightness"],
		forceRefreshDelay: 5,
		characteristics: [
			{ characteristic: "On", get: { url: "http://h/status" } },
			{
				characteristic: "Brightness",
				get: { url: "http://h/status", mappers: [{ type: "static", mapping: [{ from: "1", to: "70" }] }] },
			},
		],
		...extra,
	});

	test("characteristics on the same request share one poll and publish coerced values", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "1";
		const { api } = launch({ devices: [lamp()] });
		const [on, brightness] = serviceOf(registered(api)[0], "light").characteristics;

		await jest.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(on.updateValue).toHaveBeenLastCalledWith("1");
		expect(brightness.updateValue).toHaveBeenLastCalledWith(70);

		await jest.advanceTimersByTimeAsync(5000);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test("answers a get from the polled value without a request", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "1";
		const { api } = launch({ devices: [lamp()] });
		await jest.advanceTimersByTimeAsync(0);
		fetchMock.mockClear();
		const [on] = serviceOf(registered(api)[0], "light").characteristics;
		expect(await on.getHandler()).toBe("1");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("keeps polling after a failed request", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = new Error("down");
		const { api, log } = launch({ devices: [lamp()] });
		await jest.advanceTimersByTimeAsync(0);
		expect(log).toHaveBeenCalledWith("[Lamp] Poller for %s errored: %s", "On", "down");

		responses["http://h/status"] = "1";
		await jest.advanceTimersByTimeAsync(5000);
		expect(serviceOf(registered(api)[0], "light").characteristics[0].updateValue).toHaveBeenLastCalledWith("1");
	});

	describe("log noise of a failing poll", () => {
		const logged = (log, message, name = "On") =>
			log.mock.calls.filter((call) => call[0] === `[Lamp] ${message}` && call[1] === name);
		const minutes = (count) => count * 60 * 1000;

		test("logs the first failure once and not every poll", async () => {
			jest.useFakeTimers();
			responses["http://h/status"] = { status: 503, body: "" };
			const { log } = launch({ devices: [lamp()] });
			await jest.advanceTimersByTimeAsync(minutes(4));
			expect(logged(log, "Poller for %s errored: %s")).toHaveLength(1);
			expect(logged(log, "Poller for %s is still failing after %s: %s")).toHaveLength(0);
		});

		test("reminds every five minutes while it keeps failing", async () => {
			jest.useFakeTimers();
			responses["http://h/status"] = { status: 503, body: "" };
			const { log } = launch({ devices: [lamp()] });
			await jest.advanceTimersByTimeAsync(minutes(5) + 10000);
			const reminders = logged(log, "Poller for %s is still failing after %s: %s");
			expect(reminders).toHaveLength(1);
			expect(reminders[0].slice(1)).toEqual(["On", "5m", "HTTP 503 Service Unavailable"]);
			await jest.advanceTimersByTimeAsync(minutes(5));
			expect(logged(log, "Poller for %s is still failing after %s: %s")).toHaveLength(2);
		});

		test("logs the recovery and starts over for a new failure", async () => {
			jest.useFakeTimers();
			responses["http://h/status"] = { status: 503, body: "" };
			const { log } = launch({ devices: [lamp()] });
			await jest.advanceTimersByTimeAsync(minutes(2));

			responses["http://h/status"] = "1";
			await jest.advanceTimersByTimeAsync(10000);
			expect(logged(log, "Poller for %s recovered after %s")).toHaveLength(1);
			expect(logged(log, "Poller for %s recovered after %s")[0][2]).toBe("2m");

			await jest.advanceTimersByTimeAsync(minutes(1));
			expect(logged(log, "Poller for %s recovered after %s")).toHaveLength(1);

			responses["http://h/status"] = { status: 503, body: "" };
			await jest.advanceTimersByTimeAsync(10000);
			expect(logged(log, "Poller for %s errored: %s")).toHaveLength(2);
		});

		test("a healthy poll logs nothing", async () => {
			jest.useFakeTimers();
			responses["http://h/status"] = "1";
			const { log } = launch({ devices: [lamp()] });
			await jest.advanceTimersByTimeAsync(minutes(10));
			expect(logged(log, "Poller for %s errored: %s")).toHaveLength(0);
			expect(logged(log, "Poller for %s recovered after %s")).toHaveLength(0);
		});
	});

	test("a failed poll makes HomeKit reads fail until a poll succeeds", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "1";
		const { api } = launch({ devices: [lamp()] });
		const [on] = serviceOf(registered(api)[0], "light").characteristics;
		await jest.advanceTimersByTimeAsync(0);
		expect(await on.getHandler()).toBe("1");

		responses["http://h/status"] = { status: 401, body: "{}" };
		await jest.advanceTimersByTimeAsync(5000);
		await expect(on.getHandler()).rejects.toMatchObject({ status: -70402 });

		responses["http://h/status"] = "0";
		await jest.advanceTimersByTimeAsync(5000);
		expect(await on.getHandler()).toBe("0");
	});

	test("a poll that fails before it ever succeeded makes HomeKit reads fail", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = { status: 401, body: "" };
		const { api } = launch({ devices: [lamp()] });
		const [on] = serviceOf(registered(api)[0], "light").characteristics;
		await jest.advanceTimersByTimeAsync(0);
		await expect(on.getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("an inconclusive poll without a fallback makes HomeKit reads fail", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "7";
		const device = lamp({
			characteristics: [
				{
					characteristic: "On",
					get: { url: "http://h/status", mappers: [{ type: "static", mapping: [{ from: "7", to: "inconclusive" }] }] },
				},
			],
		});
		const { api } = launch({ devices: [device] });
		const [on] = serviceOf(registered(api)[0], "light").characteristics;
		await jest.advanceTimersByTimeAsync(0);
		await expect(on.getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("resultOnError keeps HomeKit reads working while polls fail", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = { status: 503, body: "" };
		const device = lamp();
		device.characteristics[0].get.resultOnError = "0";
		const { api } = launch({ devices: [device] });
		const [on] = serviceOf(registered(api)[0], "light").characteristics;
		await jest.advanceTimersByTimeAsync(0);
		expect(await on.getHandler()).toBe("0");
	});

	test("stops when Homebridge shuts down", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "7";
		const { api } = launch({ devices: [lamp()] });
		await jest.advanceTimersByTimeAsync(0);
		api.emit("shutdown");
		fetchMock.mockClear();
		await jest.advanceTimersByTimeAsync(20000);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("does not poll characteristics without a get action", async () => {
		jest.useFakeTimers();
		launch({
			devices: [{ name: "Pump", service: "Switch", forceRefreshDelay: 5, characteristics: [{ characteristic: "On" }] }],
		});
		await jest.advanceTimersByTimeAsync(20000);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("authentication", () => {
	const get = async (config, device = {}) => {
		const { api, log } = launch({ ...config, devices: [{ ...switchDevice(), ...device }] });
		const characteristic = serviceOf(registered(api)[0]).characteristics[0];
		const result = await characteristic.getHandler().catch((error) => error);
		return { result, log };
	};
	const header = (call) => initOf(call).headers.Authorization;

	test("uses the platform default token and lets a device override it", async () => {
		await get({ defaults: { bearerToken: "platform" } });
		await get({ defaults: { bearerToken: "platform" } }, { bearerToken: "device" });
		expect(header(0)).toBe("Bearer platform");
		expect(header(1)).toBe("Bearer device");
	});

	test("lets a single action override the device token", async () => {
		const device = switchDevice({ bearerToken: "device" });
		device.characteristics[0].get.bearerToken = "action";
		const { api } = launch({ devices: [device] });
		await serviceOf(registered(api)[0]).characteristics[0].getHandler();
		await serviceOf(registered(api)[0]).characteristics[0].setHandler("1");
		expect(header(0)).toBe("Bearer action");
		expect(header(1)).toBe("Bearer device");
	});

	test("fails requests when the token source is unreadable and says why", async () => {
		const { result, log } = await get({}, { bearerToken: "env:HHAA_PLATFORM_MISSING", username: "u", password: "p" });
		expect(result).toMatchObject({ status: -70402 });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("HHAA_PLATFORM_MISSING"));
	});

	test("fails only the action whose token override is unreadable", async () => {
		const device = switchDevice();
		device.characteristics[0].get.bearerToken = "env:HHAA_ACTION_PLATFORM_MISSING";
		const { api } = launch({ devices: [device] });
		const characteristic = serviceOf(registered(api)[0]).characteristics[0];
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
		await characteristic.setHandler("1");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	test("debug logging never contains tokens", async () => {
		responses["http://h/status"] = "RUN";
		const { api, log } = launch({
			defaults: { bearerToken: "super-secret-token", debug: true },
			devices: [switchDevice({ password: "super-secret-password" })],
		});
		const characteristic = serviceOf(registered(api)[0]).characteristics[0];
		await characteristic.getHandler();
		await characteristic.setHandler("1");
		expect(JSON.stringify(log.mock.calls)).not.toMatch(/super-secret/);
	});
});

describe("custom headers", () => {
	const open = (config) => {
		const { api, log } = launch(config);
		return { characteristic: serviceOf(registered(api)[0]).characteristics[0], log };
	};

	test("combines the headers of the defaults, the device and the action", async () => {
		const device = switchDevice({
			headers: [
				{ name: "X-Device", value: "d" },
				{ name: "x-shared", value: "device" },
			],
		});
		device.characteristics[0].set.headers = [{ name: "Content-Type", value: "application/json" }];
		const { characteristic } = open({
			defaults: {
				headers: [
					{ name: "X-Default", value: "p" },
					{ name: "X-Shared", value: "default" },
				],
			},
			devices: [device],
		});
		await characteristic.getHandler();
		await characteristic.setHandler("1");
		expect(initOf(0).headers).toEqual({ "X-Default": "p", "x-shared": "device", "X-Device": "d" });
		expect(initOf(1).headers).toEqual({
			"X-Default": "p",
			"x-shared": "device",
			"X-Device": "d",
			"Content-Type": "application/json",
		});
	});

	test("fails requests when a value cannot be read and says why", async () => {
		const { characteristic, log } = open({
			devices: [switchDevice({ headers: [{ name: "X-Key", value: "env:HHAA_PLATFORM_HEADER_MISSING" }] })],
		});
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("HHAA_PLATFORM_HEADER_MISSING"));
	});

	test("a device with a wrong header name is not added and the others are", () => {
		const { api, log } = launch({
			devices: [switchDevice({ name: "Bad", headers: [{ name: "bad name", value: "x" }] }), switchDevice()],
		});
		expect(registered(api)).toHaveLength(1);
		expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Device "Bad": .*header/i));
	});

	test("debug logging never contains header values", async () => {
		const { characteristic, log } = open({
			defaults: { debug: true },
			devices: [switchDevice({ headers: [{ name: "X-Api-Key", value: "super-secret-key" }] })],
		});
		await characteristic.getHandler();
		await characteristic.setHandler("1");
		expect(JSON.stringify(log.mock.calls)).not.toMatch(/super-secret/);
	});
});

describe("platform settings", () => {
	test("device settings win over defaults and coercion applies to both", async () => {
		jest.useFakeTimers();
		responses["http://h/status"] = "RUN";
		const { api } = launch({
			defaults: { forceRefreshDelay: "5", timeout: 1000 },
			devices: [switchDevice({ forceRefreshDelay: 0 }), { ...switchDevice(), name: "Polled" }],
		});
		const [, polled] = registered(api);
		await jest.advanceTimersByTimeAsync(0);
		// Only the device that inherits the default interval polls
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(serviceOf(polled).characteristics[0].updateValue).toHaveBeenCalledWith("1");
	});
});

describe("characteristic names with punctuation", () => {
	const heater = (characteristics, extra = {}) => ({
		name: "Aircon",
		service: "HeaterCooler",
		characteristics,
		...extra,
	});
	const get = (characteristic) => ({ characteristic, get: { url: `http://h/${characteristic}` } });
	const named = (accessory, displayName) =>
		serviceOf(accessory, "heater").characteristics.find((c) => c.displayName === displayName);
	const warnings = (log) => log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("WARNING"));

	test("a name with the hyphen of HomeKit and one without it name the same characteristic", async () => {
		responses["http://h/CurrentHeaterCoolerState"] = "2";
		responses["http://h/TargetHeater-CoolerState"] = "3";
		const { api, log } = launch({
			devices: [heater([get("CurrentHeaterCoolerState"), get("TargetHeater-CoolerState")])],
		});
		const [accessory] = registered(api);

		expect(warnings(log)).toEqual([]);
		expect(await named(accessory, "Current Heater-Cooler State").getHandler()).toBe(2);
		expect(await named(accessory, "Target Heater-Cooler State").getHandler()).toBe(3);
	});

	test("an optional characteristic is listed with or without the punctuation", () => {
		for (const listed of ["PM2.5Density", "PM25Density"]) {
			const { api, log } = launch({ devices: [heater([get("PM2.5Density")], { optionCharacteristic: [listed] })] });
			const [accessory] = registered(api);
			expect({ listed, bound: Boolean(named(accessory, "PM2.5 Density").getHandler), warnings: warnings(log) }).toEqual(
				{
					listed,
					bound: true,
					warnings: [],
				}
			);
		}
	});

	test("the values are kept under the name the configuration uses, so that a template finds them", async () => {
		responses["http://h/CurrentHeaterCoolerState"] = "1";
		const { api } = launch({
			devices: [
				heater([
					get("CurrentHeaterCoolerState"),
					{
						characteristic: "TargetHeaterCoolerState",
						set: { url: "http://h/set?now=${state.CurrentHeaterCoolerState}&to={value}" },
					},
				]),
			],
		});
		const [accessory] = registered(api);
		await named(accessory, "Current Heater-Cooler State").getHandler();
		await named(accessory, "Target Heater-Cooler State").setHandler(2);

		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
			"http://h/CurrentHeaterCoolerState",
			"http://h/set?now=1&to=2",
		]);
	});

	test("a characteristic the service does not have is still reported by the name that was written", () => {
		const { log } = launch({ devices: [heater([get("CurrentHeaterCoolerStatus")])] });
		expect(warnings(log)).toEqual([
			'[Aircon] WARNING: the service HeaterCooler has no characteristic "CurrentHeaterCoolerStatus" to bind, or it is not listed in optionCharacteristic',
		]);
	});
});

describe("an id that is a number", () => {
	const numeric = () => ({ name: "Pump", id: 12, service: "Switch" });

	test("names the accessory by the same identifier at registration and at the next start", () => {
		const first = launch({ devices: [numeric()] });
		const [accessory] = registered(first.api);
		expect(accessory.UUID).toBe("uuid:HttpAdvancedPlatform:12");

		// The second start finds the accessory in the cache and keeps it
		const second = launch({ devices: [numeric()] }, { cached: [accessory] });
		expect(second.api.unregisterPlatformAccessories).not.toHaveBeenCalled();
		expect(second.api.registerPlatformAccessories).not.toHaveBeenCalled();
		expect(second.api.updatePlatformAccessories).toHaveBeenCalledWith([accessory]);
	});

	test("a device that fails to load keeps the accessory that its id names", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:12");
		const { api } = launch({ devices: [{ ...numeric(), forceRefreshDelay: "often" }] }, { cached: [cached] });
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});
});

describe("an answer that is not a number", () => {
	const lamp = (extra = {}) => ({
		name: "Lamp",
		service: "Lightbulb",
		optionCharacteristic: ["Brightness"],
		characteristics: [{ characteristic: "Brightness", get: { url: "http://h/level" } }],
		...extra,
	});
	const brightness = (api) =>
		serviceOf(registered(api)[0], "light").characteristics.find((c) => c.displayName === "Brightness");

	test("fails a read with No Response and leaves the characteristic as it was", async () => {
		responses["http://h/level"] = "40";
		const { api, log } = launch({ devices: [lamp()] });
		const characteristic = brightness(api);
		expect(await characteristic.getHandler()).toBe(40);

		responses["http://h/level"] = "offline";
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(characteristic.updateValue).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith("[Lamp] GetState function failed: %s", expect.stringContaining("not a number"));
	});

	test("an empty answer is not a number either", async () => {
		responses["http://h/level"] = "";
		const { api } = launch({ devices: [lamp()] });
		await expect(brightness(api).getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("fails a polled read, and the next good answer recovers it", async () => {
		jest.useFakeTimers();
		responses["http://h/level"] = "40";
		const { api, log } = launch({ devices: [lamp({ forceRefreshDelay: 5 })] });
		const characteristic = brightness(api);
		await jest.advanceTimersByTimeAsync(0);
		expect(await characteristic.getHandler()).toBe(40);

		responses["http://h/level"] = "n/a";
		await jest.advanceTimersByTimeAsync(5000);
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith(
			"[Lamp] Poller for %s errored: %s",
			"Brightness",
			expect.stringContaining("not a number")
		);

		responses["http://h/level"] = "55";
		await jest.advanceTimersByTimeAsync(5000);
		expect(await characteristic.getHandler()).toBe(55);
	});

	test("resultOnError still replaces it only when the request fails", async () => {
		responses["http://h/level"] = new Error("down");
		const device = lamp();
		device.characteristics[0].get.resultOnError = "0";
		const { api } = launch({ devices: [device] });
		expect(await brightness(api).getHandler()).toBe(0);
	});

	test("the status of the device shows the failure without the answer", async () => {
		const fs = require("fs");
		const os = require("os");
		const path = require("path");
		const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "platform-nan-"));
		try {
			responses["http://h/level"] = "offline";
			const { api, platform } = launch({ devices: [lamp()] }, { storagePath });
			await expect(brightness(api).getHandler()).rejects.toBeDefined();
			platform.status.flush();
			const written = fs.readFileSync(
				path.join(storagePath, "homebridge-http-advanced-accessory", "status.json"),
				"utf8"
			);
			const entry = JSON.parse(written).devices[0].characteristics[0];
			expect(entry).toMatchObject({ state: "failing" });
			expect(entry.lastError).toContain("not a number");
			expect(written).not.toContain("offline");
		} finally {
			fs.rmSync(storagePath, { recursive: true, force: true });
		}
	});
});

describe("addresses in the log", () => {
	const secret = "http://admin:hunter2@h/api/KEY123/status?token=abc";

	test("the debug log shows only the scheme and the host", async () => {
		responses[secret] = "1";
		const device = switchDevice({
			debug: true,
			characteristics: [{ characteristic: "On", get: { url: secret } }],
		});
		const { api, log } = launch({ devices: [device] });
		await serviceOf(registered(api)[0]).characteristics[0].getHandler();
		const written = JSON.stringify(log.mock.calls);
		expect(written).toContain("http://h");
		for (const hidden of ["hunter2", "admin", "KEY123", "token", "abc"]) expect(written).not.toContain(hidden);
	});

	test("an error that repeats the address does not log it", async () => {
		fetchMock.mockImplementation(async (url) => {
			throw Object.assign(new TypeError("fetch failed"), {
				cause: new TypeError(`Request cannot be constructed from a URL that includes credentials: ${url}`),
			});
		});
		const device = switchDevice({ characteristics: [{ characteristic: "On", get: { url: secret } }] });
		const { api, log } = launch({ devices: [device] });
		await expect(serviceOf(registered(api)[0]).characteristics[0].getHandler()).rejects.toBeDefined();
		const written = JSON.stringify(log.mock.calls);
		expect(written).toContain("http://h");
		for (const hidden of ["hunter2", "admin", "KEY123", "token", "abc"]) expect(written).not.toContain(hidden);
	});
});

describe("a mistake in a set address or body", () => {
	const broken = (url, body) => ({
		name: "Pump",
		service: "Switch",
		characteristics: [{ characteristic: "On", set: { url, ...(body ? { body, httpMethod: "POST" } : {}) } }],
	});

	test("does not put the address in the log or in the status", () => {
		const fs = require("fs");
		const os = require("os");
		const path = require("path");
		const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "platform-template-"));
		try {
			const { log, platform } = launch(
				{ devices: [broken("http://device/set?apikey=SECRET&t=${Date.now()}")] },
				{ storagePath }
			);
			platform.status.flush();
			const written =
				JSON.stringify(log.mock.calls) +
				JSON.stringify(log.error.mock.calls) +
				fs.readFileSync(path.join(storagePath, "homebridge-http-advanced-accessory", "status.json"), "utf8");
			expect(written).toContain("On set");
			expect(written).toContain("in the url");
			expect(written).toContain("position");
			expect(written).not.toContain("SECRET");
			expect(written).not.toContain("apikey");
		} finally {
			fs.rmSync(storagePath, { recursive: true, force: true });
		}
	});

	test("does not put the body in the log", () => {
		const { log } = launch({ devices: [broken("http://device/set", '{"password":"SECRET","t":${Date.now()}}')] });
		const written = JSON.stringify(log.error.mock.calls);
		expect(written).toContain("in the body");
		expect(written).not.toContain("SECRET");
		expect(written).not.toContain("password");
	});
});

describe("a bearer token with a line break", () => {
	const fs = require("fs");
	const os = require("os");
	const path = require("path");
	let dir;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "platform-token-"));
		fs.writeFileSync(path.join(dir, "token"), "TOKEN-LINE-ONE\nTOKEN-LINE-TWO\n");
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	test("keeps the device from loading, and the log has no token", () => {
		const { api, log } = launch({
			devices: [switchDevice({ bearerToken: "file:" + path.join(dir, "token") })],
		});
		expect(registered(api)).toHaveLength(0);
		const written = JSON.stringify(log.error.mock.calls);
		expect(written).toContain("the bearer token contains a line break");
		expect(written).not.toContain("TOKEN-LINE");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("also when only one action has it", () => {
		const device = switchDevice();
		device.characteristics[0].get.bearerToken = "file:" + path.join(dir, "token");
		const { api, log } = launch({ devices: [device] });
		expect(registered(api)).toHaveLength(0);
		expect(JSON.stringify(log.error.mock.calls)).not.toContain("TOKEN-LINE");
	});

	test("a failing request does not repeat a header value from the error of fetch", async () => {
		fetchMock.mockImplementation(async (url, init) => {
			throw Object.assign(new TypeError("fetch failed"), {
				cause: new TypeError(`Headers.append: "${init.headers.Authorization}" is an invalid header value.`),
			});
		});
		const { api, log } = launch({ devices: [switchDevice({ bearerToken: "TOKEN-ABCDEF" })] });
		await expect(serviceOf(registered(api)[0]).characteristics[0].getHandler()).rejects.toBeDefined();
		const written = JSON.stringify(log.mock.calls);
		expect(written).toContain("is an invalid header value");
		expect(written).not.toContain("TOKEN-ABCDEF");
	});
});

describe("a delayed set that fails", () => {
	const heater = () => ({
		name: "Heater",
		service: "Switch",
		setterDelay: 1000,
		characteristics: [{ characteristic: "On", set: { url: "http://h/set?v={value}" } }],
	});
	const on = (api) => serviceOf(registered(api)[0]).characteristics[0];

	test("puts the last known value back, and tells why in the log", async () => {
		jest.useFakeTimers();
		const { api, log } = launch({ devices: [heater()] });
		const characteristic = on(api);

		await characteristic.setHandler(true);
		await jest.advanceTimersByTimeAsync(1000);
		expect(characteristic.updateValue).not.toHaveBeenCalled();

		responses["http://h/set?v=false"] = new Error("EHOSTUNREACH");
		await characteristic.setHandler(false);
		await jest.advanceTimersByTimeAsync(1000);
		expect(characteristic.updateValue).toHaveBeenCalledTimes(1);
		expect(characteristic.updateValue).toHaveBeenLastCalledWith(true);
		expect(log).toHaveBeenCalledWith("[Heater] SetState function failed: %s", "EHOSTUNREACH");
	});

	test("shows No Response for a state when nothing was confirmed, and not the start value", async () => {
		jest.useFakeTimers();
		responses["http://h/set?v=true"] = { status: 500, body: "" };
		const { api } = launch({ devices: [heater()] });
		const characteristic = on(api);
		await characteristic.setHandler(true);
		characteristic.value = true;
		await jest.advanceTimersByTimeAsync(1000);
		expect(characteristic.updateValue).toHaveBeenCalledTimes(1);
		expect(characteristic.updateValue.mock.calls[0][0]).toMatchObject({ status: -70402 });
		await expect(characteristic.getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("goes back to the value from before the first set for a value that is not a state", async () => {
		jest.useFakeTimers();
		responses["http://h/set?v=60"] = { status: 500, body: "" };
		const { api } = launch({
			devices: [
				{
					name: "Lamp",
					service: "Lightbulb",
					setterDelay: 1000,
					optionCharacteristic: ["Brightness"],
					characteristics: [{ characteristic: "Brightness", set: { url: "http://h/set?v={value}" } }],
				},
			],
		});
		const brightness = serviceOf(registered(api)[0], "light").characteristics.find(
			(c) => c.displayName === "Brightness"
		);
		brightness.value = 20;
		await brightness.setHandler(60);
		brightness.value = 60;
		await jest.advanceTimersByTimeAsync(1000);
		expect(brightness.updateValue).toHaveBeenLastCalledWith(20);
	});

	test("does not touch the value when a newer set is waiting", async () => {
		jest.useFakeTimers();
		let release;
		fetchMock.mockImplementation(
			(url) =>
				new Promise((resolve, reject) => {
					if (url.endsWith("false")) release = () => reject(new Error("down"));
					else resolve({ status: 200, text: async () => "" });
				})
		);
		const { api } = launch({ devices: [heater()] });
		const characteristic = on(api);
		await characteristic.setHandler(false);
		await jest.advanceTimersByTimeAsync(1000);
		// the request for "false" is on its way when the user turns it on again
		await characteristic.setHandler(true);
		release();
		await jest.advanceTimersByTimeAsync(0);
		expect(characteristic.updateValue).not.toHaveBeenCalled();
		await jest.advanceTimersByTimeAsync(1000);
		expect(characteristic.updateValue).not.toHaveBeenCalled();
	});

	test("a set that works needs no correction", async () => {
		jest.useFakeTimers();
		const { api } = launch({ devices: [heater()] });
		await on(api).setHandler(true);
		await jest.advanceTimersByTimeAsync(1000);
		expect(on(api).updateValue).not.toHaveBeenCalled();
	});
});

describe('a name that is a number ("name": 12)', () => {
	test("keeps the accessory at the next start, also when the device does not load", () => {
		const first = launch({ devices: [{ name: 12, service: "Switch" }] });
		const [accessory] = registered(first.api);
		expect(accessory.UUID).toBe("uuid:HttpAdvancedPlatform:12");

		const second = launch({ devices: [{ name: 12, service: "Switch" }] }, { cached: [accessory] });
		expect(second.api.unregisterPlatformAccessories).not.toHaveBeenCalled();

		const broken = launch({ devices: [{ name: 12, service: "Nonsense" }] }, { cached: [accessory] });
		expect(broken.api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});
});

describe("an answer that is not a yes/no value", () => {
	const motion = (extra = {}) => ({
		name: "Hall",
		service: "Switch",
		characteristics: [{ characteristic: "On", get: { url: "http://h/state" } }],
		...extra,
	});
	const on = (api) => serviceOf(registered(api)[0]).characteristics[0];

	test.each([["unavailable"], [""], ["True"], ["on"], ["2"], [" 1"]])("fails a read for %p", async (answer) => {
		responses["http://h/state"] = answer;
		const { api, log } = launch({ devices: [motion()] });
		await expect(on(api).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(on(api).updateValue).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith("[Hall] GetState function failed: %s", expect.stringContaining("yes/no"));
	});

	test.each([["1"], ["0"], ["true"], ["false"]])("accepts %p as it was", async (answer) => {
		responses["http://h/state"] = answer;
		const { api } = launch({ devices: [motion()] });
		expect(await on(api).getHandler()).toBe(answer);
	});

	test("accepts true and false from a JSON answer", async () => {
		responses["http://h/state"] = '{"motion":false}';
		const device = motion();
		device.characteristics[0].get.mappers = [{ type: "jpath", jpath: "$.motion" }];
		const { api } = launch({ devices: [device] });
		expect(await on(api).getHandler()).toBe(false);
	});

	test("a polled value fails the same way and recovers", async () => {
		jest.useFakeTimers();
		responses["http://h/state"] = "1";
		const { api } = launch({ devices: [motion({ forceRefreshDelay: 5 })] });
		await jest.advanceTimersByTimeAsync(0);
		expect(await on(api).getHandler()).toBe("1");

		responses["http://h/state"] = "unavailable";
		await jest.advanceTimersByTimeAsync(5000);
		await expect(on(api).getHandler()).rejects.toMatchObject({ status: -70402 });

		responses["http://h/state"] = "0";
		await jest.advanceTimersByTimeAsync(5000);
		expect(await on(api).getHandler()).toBe("0");
	});
});

describe("the last value that was set", () => {
	const heater = (extra = {}) => ({
		name: "Heater",
		service: "Switch",
		characteristics: [{ characteristic: "On", set: { url: "http://h/set?v={value}" } }],
		...extra,
	});
	const on = (api) => serviceOf(registered(api)[0]).characteristics[0];
	// What Homebridge does at a restart: the accessory comes back from its cache, with the same `context`
	const restart = (accessory, config) => launch(config, { cached: [accessory] });
	const onOf = (accessory) => serviceOf(accessory).characteristics[0];

	test("is saved in the context of the accessory, once for a burst of sets", async () => {
		jest.useFakeTimers();
		const { api } = launch({ devices: [heater()] });
		const [accessory] = registered(api);
		await on(api).setHandler(true);
		await on(api).setHandler(false);
		await on(api).setHandler(true);
		await jest.advanceTimersByTimeAsync(0);
		expect(accessory.context.lastValues).toEqual({ On: true });
		expect(api.updatePlatformAccessories).not.toHaveBeenCalled();

		await jest.advanceTimersByTimeAsync(2000);
		expect(api.updatePlatformAccessories).toHaveBeenCalledTimes(1);
		expect(api.updatePlatformAccessories).toHaveBeenCalledWith([accessory]);
	});

	test("is back after a restart, and templates see it", async () => {
		jest.useFakeTimers();
		const first = launch({ devices: [heater()] });
		const [accessory] = registered(first.api);
		await on(first.api).setHandler(true);
		await jest.advanceTimersByTimeAsync(2000);

		fetchMock.mockClear();
		const second = restart(accessory, { devices: [heater()] });
		const restored = onOf(accessory);
		expect(await restored.getHandler()).toBe(true);
		expect(restored.updateValue).toHaveBeenCalledWith(true);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(second.platform.controllers[0].device.state.On).toBe(true);
	});

	test("a value that is set with a delay is saved when the request worked, not before", async () => {
		jest.useFakeTimers();
		const { api } = launch({ devices: [heater({ setterDelay: 1000 })] });
		const [accessory] = registered(api);
		await on(api).setHandler(true);
		expect(accessory.context.lastValues).toBeUndefined();
		await jest.advanceTimersByTimeAsync(1000);
		expect(accessory.context.lastValues).toEqual({ On: true });
	});

	test("a failed set is not saved", async () => {
		responses["http://h/set?v=true"] = new Error("down");
		const { api } = launch({ devices: [heater()] });
		const [accessory] = registered(api);
		await expect(on(api).setHandler(true)).rejects.toBeDefined();
		expect(accessory.context.lastValues).toBeUndefined();
	});

	test("a state that was never set shows No Response, and not off", async () => {
		const { api } = launch({ devices: [heater()] });
		await expect(on(api).getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("a state that was set in this run is answered", async () => {
		const { api } = launch({ devices: [heater()] });
		await on(api).setHandler(true);
		on(api).value = true; // HAP-NodeJS stores the value that the handler accepted
		expect(await on(api).getHandler()).toBe(true);
	});

	test("a value that is not a state keeps the start value of HomeKit", async () => {
		const { api } = launch({
			devices: [
				{
					name: "Lamp",
					service: "Lightbulb",
					optionCharacteristic: ["Brightness"],
					characteristics: [{ characteristic: "Brightness", set: { url: "http://h/set?v={value}" } }],
				},
			],
		});
		const brightness = serviceOf(registered(api)[0], "light").characteristics.find(
			(c) => c.displayName === "Brightness"
		);
		brightness.value = 0;
		expect(await brightness.getHandler()).toBe(0);
	});

	test("a characteristic with a get action is not saved, it is read", async () => {
		responses["http://h/state"] = "1";
		const device = heater();
		device.characteristics[0].get = { url: "http://h/state" };
		const { api } = launch({ devices: [device] });
		const [accessory] = registered(api);
		await on(api).setHandler(true);
		expect(accessory.context.lastValues).toBeUndefined();
	});

	test("the values of characteristics that are not set-only any more are forgotten", () => {
		const cached = new FakeAccessory("Heater", "uuid:HttpAdvancedPlatform:Heater");
		cached.context.lastValues = { On: true, Gone: true };
		launch({ devices: [heater()] }, { cached: [cached] });
		expect(cached.context.lastValues).toEqual({ On: true });
	});

	test("a disabled device keeps them", () => {
		const cached = new FakeAccessory("Heater", "uuid:HttpAdvancedPlatform:Heater");
		cached.context.lastValues = { On: true };
		launch({ devices: [heater({ enabled: false })] }, { cached: [cached] });
		expect(cached.context.lastValues).toEqual({ On: true });
	});

	test("a saved value that the characteristic refuses is not taken as known", async () => {
		const cached = new FakeAccessory("Heater", "uuid:HttpAdvancedPlatform:Heater");
		cached.context.lastValues = { On: "banana" };
		const api = makeApi();
		const Original = api.hap.Service.Switch;
		api.hap.Service.Switch = class extends Original {
			constructor(name) {
				super(name);
				this.characteristics[0].updateValue = () => {
					throw new Error("refused");
				};
			}
		};
		const log = Object.assign(jest.fn(), { error: jest.fn() });
		const platform = new HttpAdvancedPlatform(log, { platform: "HttpAdvancedPlatform", devices: [heater()] }, api);
		platform.configureAccessory(cached);
		api.emit("didFinishLaunching");
		expect(log.error).not.toHaveBeenCalled();
		await expect(serviceOf(cached).characteristics[0].getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("the values of an additional service are kept apart from those of the main service", async () => {
		jest.useFakeTimers();
		const device = heater({
			additionalServices: [
				{
					id: "second",
					service: "Switch",
					characteristics: [{ characteristic: "On", set: { url: "http://h/second?v={value}" } }],
				},
			],
		});
		const first = launch({ devices: [device] });
		const [accessory] = registered(first.api);
		const [main, second] = accessory.services.filter((service) => service.UUID === "switch");
		await main.characteristics[0].setHandler(true);
		await second.characteristics[0].setHandler(false);
		expect(accessory.context.lastValues).toEqual({ On: true, "second.On": false });
		await jest.advanceTimersByTimeAsync(2000);

		restart(accessory, { devices: [device] });
		const [again, secondAgain] = accessory.services.filter((service) => service.UUID === "switch");
		expect(await again.characteristics[0].getHandler()).toBe(true);
		expect(await secondAgain.characteristics[0].getHandler()).toBe(false);
	});

	test("is written to the cache when the device stops before the delay is over", async () => {
		jest.useFakeTimers();
		const { api, platform } = launch({ devices: [heater()] });
		await on(api).setHandler(true);
		platform.controllers[0].stop();
		expect(api.updatePlatformAccessories).toHaveBeenCalledTimes(1);
		await jest.advanceTimersByTimeAsync(5000);
		expect(api.updatePlatformAccessories).toHaveBeenCalledTimes(1);
	});
});

describe("a number outside the range", () => {
	const sensor = (props, extra = {}) => ({
		name: "Door",
		service: "Lightbulb",
		optionCharacteristic: ["Brightness"],
		characteristics: [{ characteristic: "Brightness", props, get: { url: "http://h/level" } }],
		...extra,
	});
	const brightness = (api) =>
		serviceOf(registered(api)[0], "light").characteristics.find((c) => c.displayName === "Brightness");

	test.each([["-1"], ["2"], ["1000"]])("is a failed read: %s", async (answer) => {
		responses["http://h/level"] = answer;
		const { api, log } = launch({ devices: [sensor({ minValue: 0, maxValue: 1 })] });
		await expect(brightness(api).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(brightness(api).updateValue).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(
			"[Door] GetState function failed: %s",
			expect.stringContaining("outside the range")
		);
	});

	test.each([
		["0", 0],
		["1", 1],
	])("%s is inside", async (answer, expected) => {
		responses["http://h/level"] = answer;
		const { api } = launch({ devices: [sensor({ minValue: 0, maxValue: 1 })] });
		expect(await brightness(api).getHandler()).toBe(expected);
	});

	test("the range of the number format applies when there are no limits", async () => {
		responses["http://h/level"] = "3000000000";
		const { api } = launch({ devices: [sensor({})] });
		await expect(brightness(api).getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("a polled answer outside the range fails the poll and recovers", async () => {
		jest.useFakeTimers();
		responses["http://h/level"] = "-1";
		const { api, log } = launch({ devices: [sensor({ minValue: 0, maxValue: 100 }, { forceRefreshDelay: 5 })] });
		await jest.advanceTimersByTimeAsync(0);
		await expect(brightness(api).getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(log).toHaveBeenCalledWith(
			"[Door] Poller for %s errored: %s",
			"Brightness",
			expect.stringContaining("outside")
		);
		responses["http://h/level"] = "50";
		await jest.advanceTimersByTimeAsync(5000);
		expect(await brightness(api).getHandler()).toBe(50);
	});
});

describe("a characteristic that cannot be built", () => {
	test("a minimum above the maximum is reported at the start and the services stay", () => {
		const cached = new FakeAccessory("Lamp", "uuid:HttpAdvancedPlatform:Lamp");
		cached.addService(SwitchService, "Old");
		cached.addService(HumidityService, "Humidity");
		const before = [...cached.services];

		const { api, log } = launch(
			{
				devices: [
					{
						name: "Lamp",
						service: "Lightbulb",
						optionCharacteristic: ["Brightness"],
						characteristics: [{ characteristic: "Brightness", props: { minValue: 80, maxValue: 20 } }],
					},
				],
			},
			{ cached: [cached] }
		);
		expect(log.error).toHaveBeenCalledWith(expect.stringContaining('"minValue" (80) is higher than "maxValue" (20)'));
		expect(cached.services).toEqual(before);
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});

	test("a build that fails halfway puts the old services back", () => {
		const cached = new FakeAccessory("Lamp", "uuid:HttpAdvancedPlatform:Lamp");
		cached.addService(SwitchService, "Old");
		cached.addService(HumidityService, "Humidity");
		const before = [...cached.services];

		const api = makeApi();
		const Original = api.hap.Service.Lightbulb;
		api.hap.Service.Lightbulb = class extends Original {
			constructor(name) {
				super(name);
				this.optionalCharacteristics[0].setProps = () => {
					throw new Error("props that HAP-NodeJS refuses");
				};
			}
		};
		const log = Object.assign(jest.fn(), { error: jest.fn() });
		const platform = new HttpAdvancedPlatform(
			log,
			{
				platform: "HttpAdvancedPlatform",
				devices: [
					{
						name: "Lamp",
						service: "Lightbulb",
						optionCharacteristic: ["Brightness"],
						characteristics: [{ characteristic: "Brightness", props: { minValue: 5 } }],
					},
				],
			},
			api
		);
		platform.configureAccessory(cached);
		api.emit("didFinishLaunching");

		expect(log.error).toHaveBeenCalledWith(expect.stringContaining("props that HAP-NodeJS refuses"));
		expect(cached.services.filter((service) => service.UUID !== "information")).toEqual(before);
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});
});

describe("a device with an id and no name", () => {
	test("keeps its cached accessory", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:pump-1");
		const { api, log } = launch({ devices: [{ id: "pump-1", name: "", service: "Switch" }] }, { cached: [cached] });
		expect(log.error).toHaveBeenCalled();
		expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
	});

	test("a device with neither is not matched with any accessory", () => {
		const cached = new FakeAccessory("Pump", "uuid:HttpAdvancedPlatform:Pump");
		const { api } = launch({ devices: [{ name: "", service: "Switch" }] }, { cached: [cached] });
		expect(api.unregisterPlatformAccessories).toHaveBeenCalled();
	});
});
