const { normalizeDevice } = require("../src/device-config.js");
const { migrateConfig } = require("../src/migrate.js");
const sampleConfig = require("./fixtures/config-1x.json");

const base = { name: "Light", service: "Lightbulb" };
const chain = (mappers = [], input) => mappers.reduce((value, mapper) => mapper.map(value), input);

describe("validation", () => {
	test("requires a name and a service", () => {
		expect(() => normalizeDevice({ service: "Switch" })).toThrow('no "name"');
		expect(() => normalizeDevice({ name: "A" })).toThrow('Device "A" has no "service"');
	});

	test("requires a characteristic name", () => {
		expect(() => normalizeDevice({ ...base, characteristics: [{ get: { url: "u" } }] })).toThrow(
			'no "characteristic" name'
		);
	});

	test("rejects a characteristic that is listed twice", () => {
		expect(() =>
			normalizeDevice({ ...base, characteristics: [{ characteristic: "On" }, { characteristic: "On" }] })
		).toThrow('"On" is listed twice');
	});

	test("rejects an action without a url", () => {
		expect(() => normalizeDevice({ ...base, characteristics: [{ characteristic: "On", get: {} }] })).toThrow(
			"On get has no url"
		);
	});

	test("accepts a device without characteristics", () => {
		expect(normalizeDevice(base).characteristics).toEqual([]);
	});
});

describe("accessory information", () => {
	test("defaults to the generic values", () => {
		expect(normalizeDevice(base).information).toEqual({
			manufacturer: "Custom Manufacturer",
			model: "HTTP Accessory Model",
			serialNumber: "HTTP Accessory Serial Number",
		});
	});

	test("takes the device values, trimmed, over the defaults", () => {
		const device = normalizeDevice(
			{ ...base, model: " M2 ", serialNumber: 12345 },
			{ manufacturer: "Acme", model: "M1" }
		);
		expect(device.information).toEqual({
			manufacturer: "Acme",
			model: "M2",
			serialNumber: "12345",
		});
	});

	test.each(["", "   ", null, true, {}, [], NaN])("falls back to the default for %p", (value) => {
		expect(normalizeDevice({ ...base, manufacturer: value }).information.manufacturer).toBe("Custom Manufacturer");
	});
});

describe("additional services", () => {
	const battery = (extra = {}) => ({
		id: "battery",
		service: "BatteryService",
		optionCharacteristic: ["BatteryLevel"],
		characteristics: [{ characteristic: "BatteryLevel", get: { url: "http://h/battery" } }],
		...extra,
	});
	const device = (...services) => normalizeDevice({ ...base, additionalServices: services });

	test("a device has none by default", () => {
		expect(normalizeDevice(base).additionalServices).toEqual([]);
	});

	test("normalizes the services with their own characteristics and state", () => {
		const normalized = device(battery(), { id: "rh", name: "Humidity", service: "HumiditySensor" });
		expect(normalized.additionalServices).toHaveLength(2);

		const [first, second] = normalized.additionalServices;
		expect(first).toMatchObject({
			id: "battery",
			name: "Light battery",
			service: "BatteryService",
			optionCharacteristic: ["BatteryLevel"],
			state: {},
		});
		expect(first.characteristics.map((c) => c.name)).toEqual(["BatteryLevel"]);
		expect(second).toMatchObject({ id: "rh", name: "Humidity", optionCharacteristic: [], characteristics: [] });
		// The values of a service are kept in the state of the device under its id
		expect(normalized.state.battery).toBe(first.state);
		expect(normalized.state.rh).toBe(second.state);
	});

	test("lets expressions read the state of a service", () => {
		const normalized = device(battery());
		const entry = {
			characteristic: "On",
			get: { url: "u", mappers: [{ type: "expression", expression: "state.battery.BatteryLevel + value" }] },
		};
		const withExpression = normalizeDevice({ ...base, characteristics: [entry], additionalServices: [battery()] });
		withExpression.additionalServices[0].state.BatteryLevel = 40;
		expect(chain(withExpression.characteristics[0].get.mappers, 2)).toBe(42);
		expect(normalized.additionalServices[0].state).toEqual({});
	});

	test("two services may list the same characteristic", () => {
		const normalized = device(battery(), battery({ id: "spare" }));
		expect(normalized.additionalServices.map((s) => s.characteristics[0].name)).toEqual([
			"BatteryLevel",
			"BatteryLevel",
		]);
	});

	test("ignores the empty row of the form", () => {
		expect(device({}, battery(), {}).additionalServices.map((s) => s.id)).toEqual(["battery"]);
	});

	test.each([
		["no id", battery({ id: undefined }), /Device "Light" additional service 1 has no "id"/],
		["a blank id", battery({ id: "  " }), /additional service 1 has no "id"/],
		["no service", battery({ service: undefined }), /Device "Light" service "battery" has no "service"/],
		["a clashing id", battery({ id: "On" }), /service "On": the id clashes with a characteristic of the device/],
		["the prototype as id", battery({ id: "__proto__" }), /the id clashes/],
		[
			"a listed twice characteristic",
			battery({ characteristics: [{ characteristic: "A" }, { characteristic: "A" }] }),
			/Device "Light" service "battery": characteristic "A" is listed twice/,
		],
		[
			"an unnamed characteristic",
			battery({ characteristics: [{ get: { url: "u" } }] }),
			/Device "Light" service "battery": a characteristic entry has no "characteristic" name/,
		],
		[
			"an action without a url",
			battery({ characteristics: [{ characteristic: "A", get: {} }] }),
			/Device "Light" service "battery" A get has no url/,
		],
		[
			"a broken mapper",
			battery({ characteristics: [{ characteristic: "A", get: { url: "u", mappers: [{ type: "scale" }] } }] }),
			/Device "Light" service "battery" A get: a "scale" mapper needs a number for "inputMin"/,
		],
	])("refuses a service with %s", (_, service, message) => {
		expect(() =>
			normalizeDevice({ ...base, characteristics: [{ characteristic: "On" }], additionalServices: [service] })
		).toThrow(message);
	});

	test("refuses two services with the same id", () => {
		expect(() => device(battery(), battery())).toThrow('Device "Light": the service id "battery" is used twice');
	});

	test("the script and template rules apply inside a service", () => {
		const script = battery({
			characteristics: [{ characteristic: "A", get: { url: "u", mappers: [{ type: "script", script: "value" }] } }],
		});
		expect(() => device(script)).toThrow('needs "allowUnsafeEval": true');
		expect(() => normalizeDevice({ ...base, allowUnsafeEval: true, additionalServices: [script] })).not.toThrow();
	});
});

describe("settings", () => {
	test("device settings win over platform defaults", () => {
		const device = normalizeDevice(
			{ ...base, timeout: 1000, username: "device" },
			{ timeout: 5000, retries: 2, username: "default", password: "p" }
		);
		expect(device.http).toMatchObject({ timeout: 1000, retries: 2 });
		expect(device.auth).toMatchObject({ username: "device", password: "p" });
	});

	test("applies defaults", () => {
		const device = normalizeDevice(base);
		expect(device).toMatchObject({ forceRefreshDelay: 0, setterDelay: 0, optionCharacteristic: [], authError: null });
		expect(device.auth).toEqual({ username: "", password: "", bearerToken: "", immediately: true });
	});

	test("failureThreshold is at least 1, comes from the device or the defaults and is a whole number", () => {
		expect(normalizeDevice(base).failureThreshold).toBe(1);
		expect(normalizeDevice({ ...base, failureThreshold: 3 }, { failureThreshold: 2 }).failureThreshold).toBe(3);
		expect(normalizeDevice(base, { failureThreshold: 2 }).failureThreshold).toBe(2);
		expect(normalizeDevice({ ...base, failureThreshold: "4" }).failureThreshold).toBe(4);
		expect(normalizeDevice({ ...base, failureThreshold: 0 }).failureThreshold).toBe(1);
		expect(normalizeDevice({ ...base, failureThreshold: 2.9 }).failureThreshold).toBe(2);
	});

	test("resetAfter and resetValue are kept on the characteristic only when resetAfter is positive", () => {
		const entry = (extra) => ({ characteristic: "On", ...extra });
		const [reset, plain, zero] = normalizeDevice({
			...base,
			characteristics: [
				entry({ resetAfter: 1500, resetValue: "0" }),
				entry({ characteristic: "Brightness" }),
				entry({ characteristic: "Hue", resetAfter: 0, resetValue: "5" }),
			],
		}).characteristics;
		expect(reset.reset).toEqual({ after: 1500, value: "0" });
		expect(plain).not.toHaveProperty("reset");
		expect(zero).not.toHaveProperty("reset");
	});

	test("cacheTTL defaults to forceRefreshDelay and can be overridden", () => {
		expect(normalizeDevice({ ...base, forceRefreshDelay: 5 }).http.cacheTTL).toBe(5);
		expect(normalizeDevice({ ...base, forceRefreshDelay: 5, cacheTTL: 0 }).http.cacheTTL).toBe(0);
		expect(normalizeDevice(base, { forceRefreshDelay: 7 }).http.cacheTTL).toBe(7);
	});

	test("resolves the bearer token from the defaults", () => {
		expect(normalizeDevice(base, { bearerToken: " tok\n" }).auth.bearerToken).toBe("tok");
	});

	test("reports an unreadable bearer token instead of throwing", () => {
		const device = normalizeDevice({ ...base, bearerToken: "env:HHAA_DEVICE_MISSING" });
		expect(device.authError.message).toMatch("HHAA_DEVICE_MISSING");
		expect(device.auth.bearerToken).toBe("");
	});
});

describe("actions", () => {
	const device = (entry, options) => normalizeDevice({ ...base, characteristics: [entry] }, {}, options);

	test("applies action defaults and keeps props", () => {
		const { characteristics } = device({
			characteristic: "Brightness",
			get: { url: "http://h/s" },
			props: { minValue: 5 },
		});
		expect(characteristics[0]).toEqual({
			name: "Brightness",
			props: { minValue: 5 },
			get: { url: "http://h/s", httpMethod: "GET", body: "", resultOnError: undefined },
		});
	});

	test("builds flat mappers, including a static mapping given as pairs", () => {
		const { characteristics } = device({
			characteristic: "On",
			get: {
				url: "u",
				mappers: [
					{ type: "regex", regexp: "mode=(\\d)" },
					{ type: "static", mapping: [{ from: "3", to: "on" }] },
				],
			},
		});
		expect(chain(characteristics[0].get.mappers, "pow=1,mode=3")).toBe("on");
		expect(chain(characteristics[0].get.mappers, "pow=1,mode=9")).toBe("9");
	});

	test("a static mapping can map to falsy values", () => {
		const { characteristics } = device({
			characteristic: "On",
			get: { url: "u", mappers: [{ type: "static", mapping: [{ from: "OFF", to: 0 }] }] },
		});
		expect(chain(characteristics[0].get.mappers, "OFF")).toBe(0);
	});

	test("an expression mapper evaluates against the value", () => {
		const { characteristics } = device({
			characteristic: "On",
			get: { url: "u", mappers: [{ type: "expression", expression: 'value == 1 ? "on" : "off"' }] },
		});
		expect(chain(characteristics[0].get.mappers, 1)).toBe("on");
		expect(chain(characteristics[0].get.mappers, 0)).toBe("off");
	});

	test("an expression mapper sees the device state by characteristic name", () => {
		const normalized = normalizeDevice({
			...base,
			characteristics: [
				{
					characteristic: "On",
					get: { url: "u", mappers: [{ type: "expression", expression: "state.Target + value" }] },
				},
			],
		});
		normalized.state.Target = 10;
		expect(chain(normalized.characteristics[0].get.mappers, 5)).toBe(15);
	});

	test("an expression the language does not offer is refused when the device loads", () => {
		const entry = (expression) => ({
			characteristic: "On",
			get: { url: "u", mappers: [{ type: "expression", expression }] },
		});
		expect(() => device(entry("value.toFixed(1)"))).toThrow(/Only the built-in functions/);
		expect(() => device(entry("let a = 1"))).toThrow(/Unexpected "="/);
		expect(() => device(entry("process.exit()"))).toThrow(/Unknown name "process"/);
		// allowUnsafeEval does not widen the expression language; script mappers are for that
		expect(() =>
			normalizeDevice({ ...base, allowUnsafeEval: true, characteristics: [entry("value.toFixed(1)")] })
		).toThrow();
	});

	test("a script mapper needs allowUnsafeEval", () => {
		const entry = { characteristic: "On", get: { url: "u", mappers: [{ type: "script", script: "value * 2" }] } };
		expect(() => device(entry)).toThrow('needs "allowUnsafeEval": true');
		expect(() => normalizeDevice({ ...base, allowUnsafeEval: false, characteristics: [entry] })).toThrow(
			"allowUnsafeEval"
		);
	});

	test("a script mapper runs JavaScript and sees the device state once allowed", () => {
		const entry = {
			characteristic: "On",
			get: {
				url: "u",
				mappers: [
					{
						type: "script",
						script: "let n = parseFloat(value); if (!Number.isFinite(n)) n = 0; self.state.Target + n",
					},
				],
			},
		};
		const normalized = normalizeDevice({ ...base, allowUnsafeEval: true, characteristics: [entry] });
		normalized.state.Target = 10;
		expect(normalized.allowUnsafeEval).toBe(true);
		expect(chain(normalized.characteristics[0].get.mappers, "5")).toBe(15);
		expect(chain(normalized.characteristics[0].get.mappers, "x")).toBe(10);
	});

	test("allowUnsafeEval can come from the platform defaults", () => {
		const entry = { characteristic: "On", get: { url: "u", mappers: [{ type: "script", script: "value" }] } };
		expect(() => normalizeDevice({ ...base, characteristics: [entry] }, { allowUnsafeEval: true })).not.toThrow();
	});

	test("the 1.x eval mapper type is no longer accepted", () => {
		const warn = jest.fn();
		const { characteristics } = device(
			{ characteristic: "On", get: { url: "u", mappers: [{ type: "eval", expression: "value" }] } },
			{ warn }
		);
		expect(characteristics[0].get.mappers).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('"eval"'));
	});

	test("skips unknown mapper types and reports them", () => {
		const warn = jest.fn();
		const { characteristics } = device(
			{ characteristic: "On", get: { url: "u", mappers: [{ type: "nope" }] } },
			{ warn }
		);
		expect(characteristics[0].get.mappers).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('"nope"'));
	});

	test("builds nested inconclusive actions", () => {
		const { characteristics } = device({
			characteristic: "On",
			get: { url: "a", inconclusive: { url: "b", inconclusive: { url: "c" } } },
		});
		expect(characteristics[0].get.inconclusive.inconclusive.url).toBe("c");
	});

	describe("bearerToken override", () => {
		test("is resolved per action", () => {
			process.env.HHAA_ACTION_TOKEN = " from-env ";
			try {
				const { characteristics } = device({
					characteristic: "On",
					get: { url: "u", bearerToken: "env:HHAA_ACTION_TOKEN" },
					set: { url: "u", bearerToken: "" },
				});
				expect(characteristics[0].get.auth).toEqual({ bearerToken: "from-env" });
				// An empty override switches the token off for this action
				expect(characteristics[0].set.auth).toEqual({ bearerToken: "" });
			} finally {
				delete process.env.HHAA_ACTION_TOKEN;
			}
		});

		test("is absent without an override", () => {
			expect(device({ characteristic: "On", get: { url: "u" } }).characteristics[0].get).not.toHaveProperty("auth");
		});

		test("reports an unreadable source on the action", () => {
			const { characteristics } = device({
				characteristic: "On",
				get: { url: "u", bearerToken: "env:HHAA_ACTION_MISSING" },
			});
			expect(characteristics[0].get.auth.error.message).toMatch("HHAA_ACTION_MISSING");
		});
	});

	describe("headers", () => {
		test("are resolved per action and absent without any", () => {
			process.env.HHAA_ACTION_HEADER = "from-env";
			try {
				const { characteristics } = device({
					characteristic: "On",
					get: { url: "u", headers: [{ name: "X-Key", value: "env:HHAA_ACTION_HEADER" }] },
					set: { url: "u", headers: [{}] },
				});
				expect(characteristics[0].get.headers).toEqual({ "X-Key": "from-env" });
				expect(characteristics[0].set).not.toHaveProperty("headers");
			} finally {
				delete process.env.HHAA_ACTION_HEADER;
			}
		});

		test("report an unreadable source on the action", () => {
			const { characteristics } = device({
				characteristic: "On",
				get: { url: "u", headers: [{ name: "X-Key", value: "env:HHAA_ACTION_HEADER_MISSING" }] },
			});
			expect(characteristics[0].get.headersError.message).toMatch("HHAA_ACTION_HEADER_MISSING");
		});

		test("refuse a wrong name and say where it is", () => {
			expect(() =>
				device({ characteristic: "On", get: { url: "u", headers: [{ name: "bad name", value: "x" }] } })
			).toThrow(/a header needs a name/);
		});
	});
});

describe("device headers", () => {
	test("are none by default", () => {
		expect(normalizeDevice(base).http.headers).toEqual({});
	});

	test("are added to the headers of the defaults and replace them by name", () => {
		const device = normalizeDevice(
			{ ...base, headers: [{ name: "x-api-key", value: "device" }] },
			{
				headers: [
					{ name: "X-Api-Key", value: "default" },
					{ name: "Accept", value: "application/json" },
				],
			}
		);
		expect(device.http.headers).toEqual({ Accept: "application/json", "x-api-key": "device" });
	});

	test("fail the requests of the device when a value cannot be read", () => {
		const device = normalizeDevice({ ...base, headers: [{ name: "X-Key", value: "env:HHAA_DEVICE_HEADER_MISSING" }] });
		expect(device.authError.message).toMatch("HHAA_DEVICE_HEADER_MISSING");
	});

	test("refuse a wrong name and name the device", () => {
		expect(() => normalizeDevice({ ...base, headers: [{ name: "a:b", value: "x" }] })).toThrow(
			/^Device "[^"]*": a header needs a name/
		);
	});
});

describe("equivalence with the 1.x configuration", () => {
	const samples = [
		"ARMED",
		"NORMAL",
		"ALARM",
		"DISARMED",
		"pow=0,mode=3",
		"pow=1,mode=4",
		"0",
		"1",
		"2",
		"3",
		"<root><status>ALARM</status><generic>2</generic></root>",
		'{"power":"on","u":1}',
	];

	let silence;
	beforeAll(() => {
		silence = [jest.spyOn(console, "error").mockImplementation(), jest.spyOn(console, "warn").mockImplementation()];
	});
	afterAll(() => silence.forEach((spy) => spy.mockRestore()));

	const outcome = (mappers, input) => {
		try {
			return { value: chain(mappers, input) };
		} catch (error) {
			return { error: error.message };
		}
	};

	// The snapshot was recorded while the 1.x code still ran next to it and gave identical results
	test("every action of sample-config.json maps the same inputs to the same values", () => {
		const { config } = migrateConfig(sampleConfig);
		const devices = config.platforms[0].devices;
		expect(devices).toHaveLength(sampleConfig.accessories.length);

		const recorded = {};
		sampleConfig.accessories.forEach((accessory, index) => {
			const device = normalizeDevice(devices[index]);

			for (const key of Object.keys(accessory.urls)) {
				const [, kind, name] = /^(get|set)(.+)$/.exec(key);
				const action = device.characteristics.find((c) => c.name === name)[kind];
				recorded[`${accessory.name} ${key}`] = {
					url: action.url,
					outcomes: Object.fromEntries(samples.map((input) => [input, outcome(action.mappers, input)])),
				};
			}
		});
		expect(Object.keys(recorded).length).toBeGreaterThan(5);
		expect(recorded).toMatchSnapshot();
	});
});
