const fs = require("fs");
const os = require("os");
const path = require("path");
const handlers = require("../src/ui-handlers.js");
const legacy = require("./fixtures/config-1x.json");

const platform = (devices, extra = {}) => [
	{ platform: "HttpAdvancedPlatform", name: "HTTP Advanced", devices, ...extra },
];

const sensor = (extra = {}) => ({
	name: "Air",
	service: "CarbonDioxideSensor",
	optionCharacteristic: ["CarbonDioxideLevel"],
	characteristics: [
		{
			characteristic: "CarbonDioxideLevel",
			get: {
				url: "http://air.local/api",
				mappers: [{ type: "jpath", jpath: "$.data.co2" }, { type: "number" }],
			},
		},
		{ characteristic: "CarbonDioxideDetected", get: { url: "http://air.local/api" } },
	],
	...extra,
});

/** A fetch that answers with a fixed response and remembers what it was asked. */
function fakeFetch(body, status = 200) {
	const calls = [];
	const fetch = async (url, init) => {
		calls.push({ url, init });
		return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
	};
	fetch.calls = calls;
	return fetch;
}

describe("validate", () => {
	test("reports nothing for a valid configuration", () => {
		const result = handlers.validate({ config: platform([sensor()]) });
		expect(result.platform).toEqual([]);
		expect(result.devices).toEqual([{ index: 0, name: "Air", errors: [], warnings: [], characteristics: 2 }]);
	});

	test("has nothing to report while the plugin is not configured", () => {
		expect(handlers.validate({ config: [] })).toEqual({ platform: [], devices: [] });
		expect(handlers.validate({})).toEqual({ platform: [], devices: [] });
	});

	test("explains what is wrong with a device, in the words of the log", () => {
		const result = handlers.validate({
			config: platform([{ name: "Broken", timeout: "soon" }, sensor({ service: "" })]),
		});
		expect(result.devices[0].errors.join()).toMatch(/timeout/);
		expect(result.devices[1].errors.join()).toMatch(/no "service"/);
	});

	test("uses the defaults of the platform, as the platform does", () => {
		const device = sensor({ characteristics: [{ characteristic: "On", set: { url: "http://x/${state.a + 1}" } }] });
		const without = handlers.validate({ config: platform([device]) });
		expect(without.devices[0].errors).toEqual([]);

		const script = sensor({
			characteristics: [{ characteristic: "On", get: { url: "http://x", mappers: [{ type: "script", script: "1" }] } }],
		});
		expect(handlers.validate({ config: platform([script]) }).devices[0].errors.join()).toMatch(/allowUnsafeEval/);
		expect(
			handlers.validate({ config: platform([script], { defaults: { allowUnsafeEval: true } }) }).devices[0].errors
		).toEqual([]);
	});

	test("reports two devices with the same identifier", () => {
		const result = handlers.validate({ config: platform([sensor(), sensor({ service: "HumiditySensor" })]) });
		expect(result.devices[0].errors).toEqual([]);
		expect(result.devices[1].errors.join()).toMatch(/same identifier as "Air"/);

		const withIds = handlers.validate({ config: platform([sensor({ id: "a" }), sensor({ id: "b" })]) });
		expect(withIds.devices.map((device) => device.errors)).toEqual([[], []]);
	});

	test("reports a problem with the platform settings and a device that is not an object", () => {
		const result = handlers.validate({ config: platform([null, sensor()], { colour: "red" }) });
		expect(result.platform.join()).toMatch(/colour/);
		expect(result.devices[0].errors).toEqual(["is not an object"]);
	});

	test("warns about a token that cannot be read, without showing it", () => {
		const result = handlers.validate({ config: platform([sensor({ bearerToken: "env:HTTP_ADVANCED_TEST_UNSET" })]) });
		expect(result.devices[0].warnings.join()).toMatch(/HTTP_ADVANCED_TEST_UNSET/);
	});

	test("accepts a single platform block as well as a list", () => {
		expect(handlers.validate({ config: platform([sensor()])[0] }).devices).toHaveLength(1);
	});
});

describe("testGet", () => {
	const air = { data: { co2: "812.4", temperature: 21.5 } };

	test("shows the status, the response and the result of every mapper", async () => {
		const fetch = fakeFetch(air);
		const result = await handlers.createTestGet({ fetch })({ device: sensor(), characteristic: "CarbonDioxideLevel" });

		expect(result).toMatchObject({ ok: true, status: 200, value: "812.4", valueType: "number", format: "json" });
		expect(result.steps).toEqual([
			{ type: "jpath", input: JSON.stringify(air), output: "812.4" },
			{ type: "number", input: "812.4", output: "812.4" },
		]);
		expect(result.body).toBe(JSON.stringify(air));
		expect(result.suggestions).toEqual([
			{ type: "jpath", path: "$.data.co2", sample: "812.4" },
			{ type: "jpath", path: "$.data.temperature", sample: "21.5" },
		]);
		expect(fetch.calls).toHaveLength(1);
	});

	test("sends the request the way the plugin does: method, body, authentication and headers", async () => {
		const fetch = fakeFetch(air);
		const device = sensor({
			bearerToken: "secret-token",
			headers: [{ name: "X-Api-Key", value: "key-1" }],
		});
		device.characteristics[0].get.httpMethod = "POST";
		device.characteristics[0].get.body = '{"q":1}';
		await handlers.createTestGet({ fetch })({ device, characteristic: "CarbonDioxideLevel" });

		const { url, init } = fetch.calls[0];
		expect(url).toBe("http://air.local/api");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({ Authorization: "Bearer secret-token", "X-Api-Key": "key-1" });
		expect(String(init.body)).toBe('{"q":1}');
	});

	test("uses the defaults of the platform", async () => {
		const fetch = fakeFetch(air);
		await handlers.createTestGet({ fetch })({
			device: sensor(),
			defaults: { bearerToken: "from-defaults" },
			characteristic: "CarbonDioxideLevel",
		});
		expect(fetch.calls[0].init.headers.Authorization).toBe("Bearer from-defaults");
	});

	test("never returns a credential", async () => {
		const device = sensor({ bearerToken: "secret-token", password: "hunter2" });
		const result = await handlers.createTestGet({ fetch: fakeFetch(air) })({
			device,
			characteristic: "CarbonDioxideLevel",
		});
		expect(JSON.stringify(result)).not.toMatch(/secret-token|hunter2/);
	});

	test("reports an HTTP error with its status, and does not map the body", async () => {
		const result = await handlers.createTestGet({ fetch: fakeFetch("nope", 401) })({
			device: sensor(),
			characteristic: "CarbonDioxideLevel",
		});
		expect(result).toMatchObject({ ok: false, status: 401, error: "HTTP 401 Unauthorized", steps: [] });
	});

	test("reports a network error without the URL", async () => {
		const fetch = async () => {
			throw new Error("connect ECONNREFUSED");
		};
		const result = await handlers.createTestGet({ fetch })({ device: sensor(), characteristic: "CarbonDioxideLevel" });
		expect(result).toMatchObject({ ok: false, error: "connect ECONNREFUSED" });
		expect(JSON.stringify(result)).not.toContain("air.local");
	});

	test("follows the fallback of an inconclusive result", async () => {
		const device = sensor();
		device.characteristics[0].get = {
			url: "http://air.local/primary",
			mappers: [{ type: "number" }],
			inconclusive: { url: "http://air.local/backup", mappers: [{ type: "jpath", jpath: "$.v" }, { type: "number" }] },
		};
		const fetch = async (url) => ({
			status: 200,
			text: async () => (url.endsWith("primary") ? "offline" : '{"v": 7}'),
		});
		const result = await handlers.createTestGet({ fetch })({ device, characteristic: "CarbonDioxideLevel" });

		expect(result).toMatchObject({ ok: true, inconclusive: true, value: "7" });
		expect(result.fallback).toMatchObject({ ok: true, value: "7" });
	});

	test("fails when the result is inconclusive and there is no fallback", async () => {
		const result = await handlers.createTestGet({ fetch: fakeFetch("offline") })({
			device: sensor(),
			characteristic: "CarbonDioxideLevel",
		});
		expect(result).toMatchObject({
			ok: false,
			inconclusive: true,
			error: "Inconclusive response and no fallback action",
		});
	});

	test("shows resultOnError when the request fails", async () => {
		const device = sensor();
		device.characteristics[0].get.resultOnError = "0";
		const result = await handlers.createTestGet({ fetch: fakeFetch("x", 503) })({
			device,
			characteristic: "CarbonDioxideLevel",
		});
		expect(result).toMatchObject({
			ok: true,
			usedResultOnError: true,
			value: "0",
			error: "HTTP 503 Service Unavailable",
		});
	});

	test("reads a characteristic of an additional service", async () => {
		const device = sensor({
			additionalServices: [
				{
					id: "temp",
					service: "TemperatureSensor",
					characteristics: [
						{
							characteristic: "CurrentTemperature",
							get: { url: "http://air.local/api", mappers: [{ type: "jpath", jpath: "$.data.temperature" }] },
						},
					],
				},
			],
		});
		const result = await handlers.createTestGet({ fetch: fakeFetch(air) })({
			device,
			service: "temp",
			characteristic: "CurrentTemperature",
		});
		expect(result).toMatchObject({ ok: true, value: "21.5" });
	});

	test("is off when the Homebridge UI has no login, and sends nothing", async () => {
		const fetch = fakeFetch(air);
		const payload = { device: sensor(), characteristic: "CarbonDioxideLevel" };

		expect(await handlers.createTestGet({ fetch, authDisabled: true })(payload)).toMatchObject({
			ok: false,
			disabled: true,
		});
		expect(await handlers.createTestGet({ fetch })({ ...payload, uiAuth: "none" })).toMatchObject({ disabled: true });
		expect(fetch.calls).toHaveLength(0);
	});

	test("only sends http and https requests", async () => {
		const fetch = fakeFetch(air);
		const device = sensor();
		device.characteristics[0].get.url = "file:///etc/passwd";
		const result = await handlers.createTestGet({ fetch })({ device, characteristic: "CarbonDioxideLevel" });
		expect(result).toMatchObject({ ok: false, error: "Only http and https URLs can be tested" });
		expect(fetch.calls).toHaveLength(0);
	});

	test("explains a device or a characteristic that cannot be tested", async () => {
		const testGet = handlers.createTestGet({ fetch: fakeFetch(air) });
		expect((await testGet({})).error).toMatch(/no device/);
		expect((await testGet({ device: sensor({ service: "" }), characteristic: "X" })).error).toMatch(/service/);
		expect((await testGet({ device: sensor(), characteristic: "Missing" })).error).toMatch(/no get action/);
	});

	test("cuts a long response", async () => {
		const result = await handlers.createTestGet({ fetch: fakeFetch("x".repeat(10000)) })({
			device: sensor({ characteristics: [{ characteristic: "On", get: { url: "http://x" } }] }),
			characteristic: "On",
		});
		expect(result.body).toHaveLength(4000);
		expect(result.truncated).toBe(true);
	});
});

describe("previewSet", () => {
	const lamp = (extra = {}) => ({
		name: "Lamp",
		service: "Switch",
		characteristics: [
			{
				characteristic: "On",
				set: {
					url: "http://lamp.local/power?state={value}",
					mappers: [
						{
							type: "static",
							mapping: [
								{ from: "true", to: "on" },
								{ from: "false", to: "off" },
							],
						},
					],
				},
			},
		],
		...extra,
	});

	test("shows what would be sent, after the mappers", () => {
		expect(handlers.previewSet({ device: lamp(), characteristic: "On", value: "true" })).toEqual({
			ok: true,
			method: "GET",
			url: "http://lamp.local/power?state=on",
			body: "",
			value: "true",
			mappedValue: "on",
		});
	});

	test("renders the body and the expressions of the templates", () => {
		const device = lamp();
		device.characteristics[0].set = {
			url: "http://lamp.local/level",
			httpMethod: "POST",
			body: '{"level": ${value * 2}}',
		};
		const result = handlers.previewSet({ device, characteristic: "On", value: "21" });
		expect(result).toMatchObject({ ok: true, method: "POST", body: '{"level": 42}' });
	});

	test("explains a value that the mappers cannot convert", () => {
		const device = lamp();
		device.characteristics[0].set.mappers = [{ type: "number" }];
		expect(handlers.previewSet({ device, characteristic: "On", value: "abc" }).error).toMatch(/could not convert/);
	});

	test("explains a characteristic without a set action", () => {
		expect(handlers.previewSet({ device: lamp(), characteristic: "Brightness", value: "1" }).error).toMatch(
			/no set action/
		);
	});

	test("makes no request", () => {
		const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(() => {
			throw new Error("must not be called");
		});
		try {
			expect(handlers.previewSet({ device: lamp(), characteristic: "On", value: "true" }).ok).toBe(true);
			expect(fetch).not.toHaveBeenCalled();
		} finally {
			fetch.mockRestore();
		}
	});
});

describe("importLegacy", () => {
	test("converts a whole 1.x config.json", () => {
		const result = handlers.importLegacy({ config: legacy });
		expect(result.ok).toBe(true);
		expect(result.devices.map((device) => device.name)).toContain("Terrace Sensor");
		expect(result.migrated).toBe(result.devices.length);
		const validation = handlers.validate({ config: platform(result.devices) });
		expect(validation.devices.map((device) => device.errors)).toEqual(result.devices.map(() => []));
	});

	test("accepts pasted text, a list of accessories and a single accessory", () => {
		const accessory = legacy.accessories[0];
		expect(handlers.importLegacy({ config: JSON.stringify(legacy) }).ok).toBe(true);
		expect(handlers.importLegacy({ config: [accessory] }).devices).toHaveLength(1);
		expect(handlers.importLegacy({ config: accessory }).devices).toHaveLength(1);
	});

	test("explains text that is not JSON and a configuration without accessories", () => {
		expect(handlers.importLegacy({ config: "{oops" }).error).toMatch(/not valid JSON/);
		expect(handlers.importLegacy({ config: { accessories: [] } }).error).toMatch(/No HttpAdvancedAccessory/);
		expect(handlers.importLegacy({}).error).toMatch(/nothing to import/);
	});
});

describe("cachedStatus", () => {
	test("tells which cached accessories are configured, and which devices HomeKit has not seen yet", () => {
		const pump = handlers.hapUuid("HttpAdvancedPlatform:Pump");
		const result = handlers.cachedStatus({
			config: platform([{ name: "Pump" }, { name: "Fan" }]),
			cached: [
				{ UUID: pump, displayName: "Pump" },
				{ UUID: "00000000-0000-4000-8000-000000000000", displayName: "Gone" },
			],
		});
		expect(result.accessories).toEqual([
			{ uuid: pump, displayName: "Pump", configured: true, copies: 1 },
			{ uuid: "00000000-0000-4000-8000-000000000000", displayName: "Gone", configured: false, copies: 1 },
		]);
		expect(result.pending).toEqual(["Fan"]);
	});

	test("counts an accessory once when more than one bridge has it cached", () => {
		const co2 = handlers.hapUuid("HttpAdvancedPlatform:CO2 Sensor");
		const air = handlers.hapUuid("HttpAdvancedPlatform:Air Quality Sensor");
		const result = handlers.cachedStatus({
			config: platform([{ name: "CO2 Sensor" }, { name: "Air Quality Sensor" }]),
			// The main bridge from before the move to a child bridge, then the child bridge
			cached: [
				{ UUID: co2, displayName: "CO2 Sensor" },
				{ UUID: air, displayName: "Air Quality Sensor" },
				{ UUID: co2, displayName: "CO2 Sensor" },
				{ UUID: air, displayName: "Air Quality Sensor" },
			],
		});
		expect(result.accessories).toEqual([
			{ uuid: co2, displayName: "CO2 Sensor", configured: true, copies: 2 },
			{ uuid: air, displayName: "Air Quality Sensor", configured: true, copies: 2 },
		]);
		expect(result.pending).toEqual([]);
	});

	test("identifies a device by its id when it has one", () => {
		const result = handlers.cachedStatus({
			config: platform([{ name: "Renamed", id: "pump-1" }]),
			cached: [{ UUID: handlers.hapUuid("HttpAdvancedPlatform:pump-1"), displayName: "Pump" }],
		});
		expect(result.accessories[0].configured).toBe(true);
		expect(result.pending).toEqual([]);
	});

	test("copes with nothing configured and nothing cached", () => {
		expect(handlers.cachedStatus({})).toEqual({ accessories: [], pending: [] });
	});
});

describe("readStatus", () => {
	const { StatusReporter, statusFilePath } = require("../src/status.js");
	let storagePath;
	beforeEach(() => {
		storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "ui-status-"));
	});
	afterEach(() => fs.rmSync(storagePath, { recursive: true, force: true }));

	const uuidOf = (device) => handlers.hapUuid(`HttpAdvancedPlatform:${device.id || device.name}`);
	const write = (content) => {
		fs.mkdirSync(path.dirname(statusFilePath(storagePath)), { recursive: true });
		fs.writeFileSync(statusFilePath(storagePath), typeof content === "string" ? content : JSON.stringify(content));
	};
	const read = (devices, options = {}) =>
		handlers.readStatus(
			{ config: platform(devices), storagePath },
			{ isAlive: () => true, now: () => 5000, ...options }
		);

	test("matches the state in the file to the configured devices", () => {
		const status = new StatusReporter({ storagePath });
		const handle = status.device({ id: uuidOf({ name: "Air" }), name: "Air", enabled: true, polling: true });
		handle.ok("CarbonDioxideLevel", "812");
		status.device({ id: uuidOf({ name: "Lamp" }), name: "Lamp", enabled: false, polling: false });
		status.flush();

		const result = read([sensor(), { name: "New", service: "Switch" }, sensor({ name: "Lamp" })]);
		expect(result).toMatchObject({ available: true, running: true, now: 5000 });
		expect(result.devices[0]).toMatchObject({
			name: "Air",
			enabled: true,
			loaded: true,
			polling: true,
			characteristics: [{ key: "CarbonDioxideLevel", state: "ok", lastValue: "812" }],
		});
		// a device that was added after Homebridge started has no state yet
		expect(result.devices[1]).toBeNull();
		expect(result.devices[2]).toMatchObject({ name: "Lamp", enabled: false });
	});

	test("follows the identifier of a device, not its name", () => {
		const status = new StatusReporter({ storagePath });
		status.device({ id: uuidOf({ id: "air-1", name: "Air" }), name: "Air", enabled: true, polling: false });
		status.flush();
		expect(read([sensor({ id: "air-1", name: "Renamed" })]).devices[0]).toMatchObject({ name: "Air" });
	});

	test("says there is no state without a file, with an unreadable file and with another version", () => {
		expect(read([sensor()])).toEqual({ available: false, reason: "missing" });
		expect(handlers.readStatus({ config: platform([sensor()]) })).toEqual({ available: false, reason: "missing" });

		write("{not json");
		expect(read([sensor()])).toEqual({ available: false, reason: "unreadable" });

		write({ version: 99, devices: [] });
		expect(read([sensor()])).toEqual({ available: false, reason: "unsupported" });
		write({ version: 1 });
		expect(read([sensor()])).toEqual({ available: false, reason: "unsupported" });
	});

	test("tells whether the plugin still runs: by its process, and by a stop that it announced", () => {
		write({ version: 1, pid: 4242, startedAt: 1, updatedAt: 2, stopped: false, devices: [] });
		expect(read([], { isAlive: (pid) => pid === 4242 }).running).toBe(true);
		expect(read([], { isAlive: () => false }).running).toBe(false);

		write({ version: 1, pid: 4242, startedAt: 1, updatedAt: 2, stopped: true, devices: [] });
		expect(read([], { isAlive: () => true }).running).toBe(false);
	});

	test("checks a process by its number", () => {
		write({ version: 1, pid: process.pid, devices: [] });
		expect(handlers.readStatus({ config: [], storagePath }).running).toBe(true);
		write({ version: 1, pid: 2 ** 22 + 12345, devices: [] });
		expect(handlers.readStatus({ config: [], storagePath }).running).toBe(false);
		write({ version: 1, pid: "x", devices: [] });
		expect(handlers.readStatus({ config: [], storagePath }).running).toBe(false);
	});

	test("hands the page only what it shows, with the types it expects", () => {
		write({
			version: 1,
			pid: 1,
			devices: [
				{
					id: uuidOf({ name: "Air" }),
					name: "Air",
					secret: "leaks",
					characteristics: [
						{ key: "A", state: "weird", lastValue: 5, lastError: { nested: true }, extra: "x", lastSuccessAt: "soon" },
						{ state: "ok" },
						null,
					],
				},
			],
		});
		const [air] = read([sensor()]).devices;
		expect(air).toEqual({
			name: "Air",
			enabled: true,
			loaded: true,
			polling: false,
			error: undefined,
			characteristics: [
				{
					key: "A",
					state: "idle",
					lastValue: undefined,
					lastValueAt: undefined,
					lastSuccessAt: undefined,
					failingSince: undefined,
					lastError: undefined,
				},
			],
		});
	});
});

describe("importConfig", () => {
	const lamp = () => ({
		name: "Lamp",
		service: "Switch",
		characteristics: [{ characteristic: "On", get: { url: "http://lamp.local/state" } }],
	});
	const items = (result) => result.items.map((item) => [item.name, item.errors.length]);

	test("takes a single device, a list, a platform block and a whole config.json", () => {
		const block = { platform: "HttpAdvancedPlatform", name: "HTTP Advanced", devices: [lamp(), sensor()] };
		for (const input of [
			[lamp(), sensor()],
			{ devices: [lamp(), sensor()] },
			block,
			{ bridge: {}, accessories: [], platforms: [{ platform: "config" }, block] },
			JSON.stringify(block),
		]) {
			const result = handlers.importConfig({ config: input });
			expect(result).toMatchObject({ ok: true, kind: "json", warnings: [] });
			expect(items(result)).toEqual([
				["Lamp", 0],
				["Air", 0],
			]);
		}
		expect(items(handlers.importConfig({ config: lamp() }))).toEqual([["Lamp", 0]]);
	});

	test("checks every device the way the plugin does at startup", () => {
		const broken = { name: "Broken", service: "Switch", forceRefreshDelays: 5 };
		const result = handlers.importConfig({ config: [lamp(), broken, "text", null] });
		expect(items(result)).toEqual([
			["Lamp", 0],
			["Broken", 1],
			["", 1],
			["", 1],
		]);
		expect(result.items[1].errors[0]).toContain("forceRefreshDelays");
		expect(result.items[2].device).toBeNull();
	});

	test("uses the defaults of the platform it is added to when it checks a device", () => {
		const scripted = {
			name: "Scripted",
			service: "Switch",
			characteristics: [
				{ characteristic: "On", get: { url: "http://x", mappers: [{ type: "script", script: "value" }] } },
			],
		};
		expect(handlers.importConfig({ config: scripted }).items[0].errors).toHaveLength(1);
		expect(handlers.importConfig({ config: scripted, defaults: { allowUnsafeEval: true } }).items[0].errors).toEqual(
			[]
		);
	});

	test("takes out the secrets that an export hides, and says where", () => {
		const hidden = {
			...lamp(),
			bearerToken: "***",
			password: "***",
			headers: [
				{ name: "X-Api-Key", value: "***" },
				{ name: "X-Env", value: "env:KEY" },
			],
		};
		hidden.characteristics[0].get.bearerToken = "***";
		const result = handlers.importConfig({ config: hidden });
		const [item] = result.items;
		expect(item.device).not.toHaveProperty("bearerToken");
		expect(item.device).not.toHaveProperty("password");
		expect(item.device.characteristics[0].get).not.toHaveProperty("bearerToken");
		expect(item.device.headers).toEqual([{ name: "X-Api-Key" }, { name: "X-Env", value: "env:KEY" }]);
		expect(item.warnings).toEqual(
			expect.arrayContaining([
				"bearerToken was hidden in the export and has to be entered again",
				"password was hidden in the export and has to be entered again",
				"headers[0].value was hidden in the export and has to be entered again",
				"characteristics[0].get.bearerToken was hidden in the export and has to be entered again",
			])
		);
		expect(JSON.stringify(item.device)).not.toContain("***");
	});

	test("leaves a real value alone", () => {
		const result = handlers.importConfig({ config: { ...lamp(), bearerToken: "env:TOKEN", password: "hunter2" } });
		expect(result.items[0].device).toMatchObject({ bearerToken: "env:TOKEN", password: "hunter2" });
		expect(result.items[0].warnings).toEqual([]);
	});

	test("does not change what it was given", () => {
		const input = { ...lamp(), bearerToken: "***" };
		handlers.importConfig({ config: input });
		expect(input.bearerToken).toBe("***");
	});

	test("says that the defaults of a platform block are not imported", () => {
		const block = { platform: "HttpAdvancedPlatform", defaults: { timeout: 5000 }, devices: [lamp()] };
		expect(handlers.importConfig({ config: block }).defaultsIgnored).toBe(true);
		expect(handlers.importConfig({ config: { ...block, defaults: {} } }).defaultsIgnored).toBe(false);
		expect(handlers.importConfig({ config: [lamp()] }).defaultsIgnored).toBe(false);
	});

	test("still converts 1.x settings, with the checks of a device", () => {
		const result = handlers.importConfig({ config: legacy });
		expect(result).toMatchObject({ ok: true, kind: "1x" });
		expect(result.items.length).toBeGreaterThan(0);
		expect(result.items.map((item) => item.errors)).toEqual(result.items.map(() => []));
		expect(Array.isArray(result.warnings)).toBe(true);
	});

	test("takes the accessories of a config.json that has platforms of other plugins and an empty accessories list", () => {
		const result = handlers.importConfig({
			config: { accessories: [], platforms: [{ platform: "HttpAdvancedPlatform", devices: [lamp()] }] },
		});
		expect(result).toMatchObject({ ok: true, kind: "json" });
		expect(items(result)).toEqual([["Lamp", 0]]);
	});

	test("explains what it cannot use", () => {
		expect(handlers.importConfig({ config: "{oops" })).toMatchObject({
			ok: false,
			error: expect.stringContaining("not valid JSON"),
		});
		for (const input of ["[]", "{}", "5", "null", { platforms: [{ platform: "config" }] }, { devices: [] }]) {
			expect(handlers.importConfig({ config: input })).toEqual({
				ok: false,
				error: "There is no device in it to import",
			});
		}
		expect(handlers.importConfig()).toEqual({ ok: false, error: "There is no device in it to import" });
		expect(handlers.importConfig({ config: { accessories: [{ accessory: "Other" }] } })).toMatchObject({ ok: false });
	});

	test("takes back what the manager exports", () => {
		const { exportDevices } = require("../homebridge-ui/public/config-model.js");
		const original = [
			{ ...lamp(), bearerToken: "secret-1" },
			{ ...sensor(), bearerToken: "env:KEY" },
		];
		const result = handlers.importConfig({ config: exportDevices(original) });
		expect(result.items.map((item) => item.errors)).toEqual([[], []]);
		// everything but the hidden secret comes back as it was
		expect(result.items[0].device).toEqual({ ...original[0], bearerToken: undefined });
		expect(result.items[0].device).not.toHaveProperty("bearerToken");
		expect(result.items[1].device).toEqual(original[1]);
	});
});

describe("hapUuid", () => {
	test("is the identifier that HAP-NodeJS makes for the same text", () => {
		// Values produced by uuid.generate() of hap-nodejs
		expect(handlers.hapUuid("HttpAdvancedPlatform:Pump")).toBe("22bf2c44-1477-4078-a75f-7c02987d55c7");
		expect(handlers.hapUuid("HttpAdvancedPlatform:a b")).toBe("2d58caa4-4ec4-4271-a9bc-6f5b746005a3");
	});
});

describe("isUiAuthDisabled", () => {
	const directories = [];
	afterAll(() => directories.forEach((directory) => fs.rmSync(directory, { recursive: true, force: true })));

	const write = (config) => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ui-auth-"));
		directories.push(directory);
		const file = path.join(directory, "config.json");
		fs.writeFileSync(file, JSON.stringify(config));
		return file;
	};

	test("is true when the Homebridge UI is set to no login", () => {
		expect(handlers.isUiAuthDisabled(write({ platforms: [{ platform: "config", auth: "none" }] }))).toBe(true);
	});

	test("is false with a login, with another platform that says none, and when the file cannot be read", () => {
		expect(handlers.isUiAuthDisabled(write({ platforms: [{ platform: "config", auth: "form" }] }))).toBe(false);
		expect(handlers.isUiAuthDisabled(write({ platforms: [{ platform: "Other", auth: "none" }] }))).toBe(false);
		expect(handlers.isUiAuthDisabled(write({}))).toBe(false);
		expect(handlers.isUiAuthDisabled(path.join(os.tmpdir(), "does-not-exist.json"))).toBe(false);
		expect(handlers.isUiAuthDisabled(undefined)).toBe(false);
	});
});

describe("deviceSchema", () => {
	const { CHARACTERISTICS, SERVICES } = require("../src/hap-names.js");
	const form = (device) => handlers.deviceSchema({ device }).schema.properties;
	const names = (device) => form(device).characteristics.items.properties.characteristic.enum;
	const options = (device) => form(device).optionCharacteristic;
	const extraNames = (device) =>
		form(device).additionalServices.items.properties.characteristics.items.properties.characteristic.enum;
	const extraOptions = (device) => form(device).additionalServices.items.properties.optionCharacteristic;
	const own = (service) => [...SERVICES[service].required, ...SERVICES[service].optional].sort();

	test("offers every name while there is no device or its service is not known", () => {
		const { OPTIONAL_CHARACTERISTICS } = require("../src/schema.js");
		for (const device of [undefined, {}, { service: "" }, { service: "SomethingNew" }, { service: "constructor" }]) {
			expect(names(device)).toBe(CHARACTERISTICS);
			// As optional, those that can be optional on some service
			expect(options(device).items.enum).toBe(OPTIONAL_CHARACTERISTICS);
		}
		expect(handlers.deviceSchema().schema.properties.characteristics).toBeDefined();
		expect(handlers.deviceSchema(null).schema.properties.characteristics).toBeDefined();
	});

	test("offers the characteristics of the service of the device, and only the optional ones as optional", () => {
		expect(names({ service: "Lightbulb" })).toEqual(own("Lightbulb"));
		expect(names({ service: "Lightbulb" })).toEqual(expect.arrayContaining(["On", "Brightness", "Hue"]));
		expect(names({ service: "Lightbulb" })).not.toContain("CurrentTemperature");

		expect(options({ service: "Lightbulb" }).items.enum).toEqual(SERVICES.Lightbulb.optional);
		expect(options({ service: "Lightbulb" }).items.enum).toContain("Brightness");
		expect(options({ service: "Lightbulb" }).items.enum).not.toContain("On");
		expect(options({ service: "Lightbulb" })).not.toHaveProperty("maxItems");
	});

	test("lists each name once, in order", () => {
		for (const service of Object.keys(SERVICES)) {
			const list = names({ service });
			expect({ service, list }).toEqual({ service, list: [...new Set(list)].sort((a, b) => a.localeCompare(b, "en")) });
		}
	});

	test("offers nothing to add as optional when the service has no optional characteristics", () => {
		expect(SERVICES.Switch.optional).toEqual([]);
		const optional = options({ service: "Switch" });
		expect(optional.maxItems).toBe(0);
		// A form cannot offer a choice among nothing, so there is no empty list
		expect(optional.items.enum).toBeUndefined();
		expect(names({ service: "Switch" })).toEqual(["Name", "On"]);
	});

	test("understands a service by its old name", () => {
		expect(names({ service: "BatteryService" })).toEqual(names({ service: "Battery" }));
		expect(names({ service: "BatteryService" })).toContain("BatteryLevel");
	});

	test("keeps the names that the device already uses, so that nothing it has disappears from the form", () => {
		const device = {
			service: "Switch",
			optionCharacteristic: ["Custom option"],
			characteristics: [{ characteristic: "SomethingNew" }, { characteristic: "On" }, null, { characteristic: 3 }, {}],
		};
		expect(names(device)).toEqual(["Name", "On", "SomethingNew"]);
		expect(options(device).items.enum).toEqual(["Custom option"]);
		expect(options(device)).not.toHaveProperty("maxItems");
	});

	test("offers the characteristics of all additional services together", () => {
		const device = {
			service: "CarbonDioxideSensor",
			additionalServices: [
				{ id: "temp", service: "TemperatureSensor" },
				{ id: "battery", service: "BatteryService" },
			],
		};
		const list = extraNames(device);
		expect(list).toEqual(
			[...new Set([...own("TemperatureSensor"), ...own("Battery")])].sort((a, b) => a.localeCompare(b, "en"))
		);
		expect(list).toEqual(expect.arrayContaining(["CurrentTemperature", "BatteryLevel", "StatusLowBattery"]));
		expect(list).not.toContain("CurrentRelativeHumidity");
		expect(extraOptions(device).items.enum).toContain("BatteryLevel");
		// The characteristics of the device itself are those of its own service
		expect(names(device)).toEqual(own("CarbonDioxideSensor"));
	});

	test("offers every name for additional services while one of them has no known service yet", () => {
		const unknown = [{ id: "a", service: "TemperatureSensor" }, { id: "b" }];
		expect(extraNames({ service: "Switch", additionalServices: unknown })).toBe(CHARACTERISTICS);
		expect(extraNames({ service: "Switch", additionalServices: [] })).toBe(CHARACTERISTICS);
		expect(extraNames({ service: "Switch" })).toBe(CHARACTERISTICS);
		expect(names({ service: "Switch", additionalServices: unknown })).toEqual(["Name", "On"]);
	});

	test("keeps the names that the additional services already use", () => {
		const device = {
			service: "Switch",
			additionalServices: [
				{
					id: "a",
					service: "Battery",
					characteristics: [{ characteristic: "SomethingNew" }],
					optionCharacteristic: ["Custom option"],
				},
			],
		};
		expect(extraNames(device)).toContain("SomethingNew");
		expect(extraOptions(device).items.enum).toContain("Custom option");
	});

	test("is the same form as the one without lists, apart from the names", () => {
		const strip = (node) => {
			if (Array.isArray(node)) return node.map(strip);
			if (!node || typeof node !== "object") return node;
			return Object.fromEntries(
				Object.entries(node)
					.filter(([key]) => !["enum", "maxItems", "description"].includes(key))
					.map(([key, value]) => [key, strip(value)])
			);
		};
		expect(strip(handlers.deviceSchema({ device: { service: "Lightbulb" } }))).toEqual(
			strip(handlers.deviceSchema({ device: undefined }))
		);
	});

	test("is something that the Homebridge UI can send back and forth", () => {
		const schema = handlers.deviceSchema({ device: { service: "Lightbulb" } });
		expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
	});
});
