// A web address can carry a login (user:password@), a key in the path or a token in the query string. Only the scheme
// and the host are safe to write to the log. The address is cut with a pattern and not parsed, because a configured
// address may be a template such as `http://{{state.host}}/...` that a URL parser rejects.
const ADDRESS = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)/i;
const ADDRESS_IN_TEXT = /[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi;
const NOT_AN_ADDRESS = "(address hidden)";

/** Shortens an address to scheme and host (and port): `http://user:pw@host:8080/a?b=c` becomes `http://host:8080`. */
function redactUrl(url) {
	const match = typeof url === "string" ? ADDRESS.exec(url.trim()) : null;
	if (!match) {
		return NOT_AN_ADDRESS;
	}
	const host = match[2].slice(match[2].lastIndexOf("@") + 1);
	return match[1] + host;
}

/**
 * Hides the addresses in a message, such as the text of a network error. `knownUrl` is the address of the request;
 * it is hidden even where it is written without a scheme, as in "Failed to parse URL from 10.0.0.2/path?key=1".
 */
function redactText(text, knownUrl) {
	let result = String(text);
	if (typeof knownUrl === "string" && knownUrl.trim()) {
		result = result.split(knownUrl.trim()).join(redactUrl(knownUrl));
	}
	return result.replace(ADDRESS_IN_TEXT, (found) => {
		// Closing punctuation of the sentence is not part of the address
		const [, address, tail] = /^(.*?)([.,;:)\]}]*)$/.exec(found);
		return redactUrl(address) + tail;
	});
}

module.exports = { redactUrl, redactText };
