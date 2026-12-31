const { missingMainStates, isMainState, MAIN_STATES } = require("../src/main-states.js");
const { normalizeDevice } = require("../src/device-config.js");
const HttpAdvancedPlatform = require("../src/platform.js");

const get = { url: "http://h/state" };

describe("the main state of a service", () => {
	test("is known for sensors, locks, doors and alarms", () => {
		expect(Object.keys(MAIN_STATES).sort()).toEqual(
			[
				"CarbonDioxideSensor",
				"CarbonMonoxideSensor",
				"ContactSensor",
				"Door",
				"GarageDoorOpener",
				"LeakSensor",
				"LockMechanism",
				"MotionSensor",
				"OccupancySensor",
				"SecuritySystem",
				"SmokeSensor",
			].sort()
		);
	});

	test.each([
		["SmokeSensor", "SmokeDetected"],
		["CarbonMonoxideSensor", "CarbonMonoxideDetected"],
		["CarbonDioxideSensor", "CarbonDioxideDetected"],
		["LeakSensor", "LeakDetected"],
		["ContactSensor", "ContactSensorState"],
		["MotionSensor", "MotionDetected"],
		["OccupancySensor", "OccupancyDetected"],
		["LockMechanism", "LockCurrentState"],
		["GarageDoorOpener", "CurrentDoorState"],
		["Door", "CurrentPosition"],
		["SecuritySystem", "SecuritySystemCurrentState"],
	])("%s needs %s", (service, name) => {
		expect(isMainState(service, name)).toBe(true);
		expect(isMainState(service, name.replace(/([a-z])([A-Z])/g, "$1 $2"))).toBe(true);
		expect(missingMainStates(service, [])).toEqual([name]);
		expect(missingMainStates(service, [{ name, get }])).toEqual([]);
		expect(missingMainStates(service, [{ name, set: get }])).toEqual([]);
	});

	test("an entry without a get and a set action is as good as no entry", () => {
		expect(missingMainStates("ContactSensor", [{ name: "ContactSensorState", props: {} }])).toEqual([
			"ContactSensorState",
		]);
	});

	test("is not asked for other services or other characteristics", () => {
		expect(missingMainStates("HeaterCooler", [])).toEqual([]);
		expect(missingMainStates("Thermostat", [{ name: "TargetTemperature", get }])).toEqual([]);
		expect(isMainState("Thermostat", "TemperatureDisplayUnits")).toBe(false);
		expect(isMainState("LockMechanism", "LockTargetState")).toBe(false);
		expect(isMainState("SecuritySystem", "SecuritySystemTargetState")).toBe(false);
		expect(isMainState("CarbonDioxideSensor", "CarbonDioxideLevel")).toBe(false);
	});
});

describe("the warning at the start", () => {
	const check = (device) => {
		const warnings = [];
		normalizeDevice({ name: "Air", ...device }, {}, { warn: (message) => warnings.push(message) });
		return warnings;
	};

	test("names the characteristic that is missing", () => {
		const warnings = check({
			service: "CarbonDioxideSensor",
			characteristics: [{ characteristic: "CarbonDioxideLevel", get }],
		});
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('Device "Air"');
		expect(warnings[0]).toContain('"CarbonDioxideDetected"');
		expect(warnings[0]).toContain("No Response");
	});

	test("also for an additional service, which it names", () => {
		const warnings = check({
			service: "Switch",
			additionalServices: [{ id: "door", service: "ContactSensor", characteristics: [] }],
		});
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('service "door"');
		expect(warnings[0]).toContain('"ContactSensorState"');
	});

	test("says nothing when the state is set up, or for a service without a main state", () => {
		expect(
			check({ service: "ContactSensor", characteristics: [{ characteristic: "ContactSensorState", get }] })
		).toEqual([]);
		expect(check({ service: "Thermostat", characteristics: [{ characteristic: "TargetTemperature", get }] })).toEqual(
			[]
		);
		expect(check({ service: "Switch", characteristics: [] })).toEqual([]);
	});
});

describe("the characteristic", () => {
	class Characteristic {
		constructor(displayName, format = "uint8") {
			this.displayName = displayName;
			this.props = { format };
			this.value = 0;
			this.updateValue = jest.fn();
		}
		onGet(handler) {
			this.getHandler = handler;
			return this;
		}
		onSet(handler) {
			this.setHandler = handler;
			return this;
		}
		setProps() {}
	}
	const makeService = (UUID, required, optional = []) =>
		class {
			static UUID = UUID;
			constructor(name) {
				this.UUID = UUID;
				this.displayName = name;
				this.characteristics = required.map((entry) => new Characteristic(...entry));
				this.optionalCharacteristics = optional.map((entry) => new Characteristic(...entry));
			}
			addCharacteristic(characteristic) {
				if (!this.characteristics.includes(characteristic)) this.characteristics.push(characteristic);
				return characteristic;
			}
			setCharacteristic() {
				return this;
			}
		};

	const launch = (devices) => {
		const listeners = {};
		const Information = makeService("information", []);
		const api = {
			hap: {
				Service: {
					AccessoryInformation: Information,
					CarbonDioxideSensor: makeService("co2", [["Carbon Dioxide Detected"]], [["Carbon Dioxide Level", "float"]]),
					Thermostat: makeService("thermostat", [["Target Temperature", "float"], ["Temperature Display Units"]]),
				},
				Characteristic: { Manufacturer: "m", Model: "mo", SerialNumber: "s" },
				uuid: { generate: (seed) => seed },
				HapStatusError: class extends Error {
					constructor(status) {
						super("HAP " + status);
						this.status = status;
					}
				},
				HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
			},
			platformAccessory: class {
				constructor(displayName, UUID) {
					this.displayName = displayName;
					this.UUID = UUID;
					this.services = [];
					this.context = {};
				}
				getService(Type) {
					return this.services.find((service) => service instanceof Type);
				}
				addService(Type, name) {
					const service = new Type(name);
					this.services.push(service);
					return service;
				}
				removeService(service) {
					this.services = this.services.filter((existing) => existing !== service);
				}
			},
			on: (event, handler) => {
				listeners[event] = handler;
			},
			registerPlatformAccessories: jest.fn(),
			updatePlatformAccessories: jest.fn(),
			unregisterPlatformAccessories: jest.fn(),
		};
		const log = Object.assign(jest.fn(), { error: jest.fn() });
		new HttpAdvancedPlatform(log, { platform: "HttpAdvancedPlatform", devices }, api);
		listeners.didFinishLaunching();
		return { log, accessory: api.registerPlatformAccessories.mock.calls[0][2][0] };
	};
	const find = (accessory, name) =>
		accessory.services.flatMap((service) => service.characteristics).find((c) => c.displayName === name);

	test("without an entry answers No Response, and the log warns about it", async () => {
		global.fetch = jest.fn(async () => ({ status: 200, text: async () => "1" }));
		const { log, accessory } = launch([
			{
				name: "Air",
				service: "CarbonDioxideSensor",
				characteristics: [{ characteristic: "CarbonDioxideLevel", get }],
				optionCharacteristic: ["CarbonDioxideLevel"],
			},
		]);
		await expect(find(accessory, "Carbon Dioxide Detected").getHandler()).rejects.toMatchObject({ status: -70402 });
		expect(await find(accessory, "Carbon Dioxide Level").getHandler()).toBe(1);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining('WARNING: Device "Air": the service CarbonDioxideSensor has no "CarbonDioxideDetected"')
		);
	});

	test("with an entry that has neither get nor set answers No Response", async () => {
		const { accessory } = launch([
			{
				name: "Air",
				service: "CarbonDioxideSensor",
				characteristics: [{ characteristic: "CarbonDioxideDetected", props: {} }],
			},
		]);
		await expect(find(accessory, "Carbon Dioxide Detected").getHandler()).rejects.toMatchObject({ status: -70402 });
	});

	test("with a get action is read", async () => {
		global.fetch = jest.fn(async () => ({ status: 200, text: async () => "1" }));
		const { log, accessory } = launch([
			{
				name: "Air",
				service: "CarbonDioxideSensor",
				characteristics: [{ characteristic: "CarbonDioxideDetected", get }],
			},
		]);
		expect(await find(accessory, "Carbon Dioxide Detected").getHandler()).toBe(1);
		expect(log).not.toHaveBeenCalledWith(expect.stringContaining("No Response"));
	});

	test("of a service without a main state keeps working without an entry", async () => {
		const { log, accessory } = launch([
			{
				name: "Heat",
				service: "Thermostat",
				characteristics: [{ characteristic: "TargetTemperature", get: { url: "http://h/t" } }],
			},
		]);
		global.fetch = jest.fn(async () => ({ status: 200, text: async () => "20" }));
		expect(await find(accessory, "Temperature Display Units").getHandler()).toBe(0);
		expect(log).not.toHaveBeenCalledWith(expect.stringContaining("No Response"));
	});
});
