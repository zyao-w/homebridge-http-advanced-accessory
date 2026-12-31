const { redactUrl, redactText } = require("../src/redact.js");

describe("redactUrl", () => {
	test.each([
		["http://h/status", "http://h"],
		["https://user:pass@host.local:8443/a/b?token=x#frag", "https://host.local:8443"],
		["http://user:p@ss@host/path", "http://host"],
		["http://[::1]:8080/key/abc", "http://[::1]:8080"],
		["http://host?key=1", "http://host"],
		["http://{{state.host}}/set?v={value}", "http://{{state.host}}"],
		["HTTP://Host/Path", "HTTP://Host"],
	])("%s becomes %s", (input, expected) => {
		expect(redactUrl(input)).toBe(expected);
	});

	test.each([["10.0.0.2/path?key=1"], [""], [undefined], [null], [42]])("hides %p, which has no scheme", (input) => {
		expect(redactUrl(input)).toBe("(address hidden)");
	});
});

describe("redactText", () => {
	test("hides an address inside a message and keeps the rest", () => {
		expect(redactText("Failed to parse URL from http://u:p@10.0.0.2:80/k/1?t=2.")).toBe(
			"Failed to parse URL from http://10.0.0.2:80."
		);
		expect(redactText('bad "https://h/a?b=c", really (http://x/y).')).toBe('bad "https://h", really (http://x).');
	});

	test("hides the address of the request even without a scheme", () => {
		expect(redactText("Failed to parse URL from 10.0.0.2/path?key=1", "10.0.0.2/path?key=1")).toBe(
			"Failed to parse URL from (address hidden)"
		);
	});

	test("leaves a message without an address as it is", () => {
		expect(redactText("connect ECONNREFUSED 10.0.0.1:80")).toBe("connect ECONNREFUSED 10.0.0.1:80");
	});
});
