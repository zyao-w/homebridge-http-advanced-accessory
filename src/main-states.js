const { currentServiceName } = require("./service-aliases.js");

/**
 * The characteristic that tells what a service of a sensor, a lock, a door or an alarm is doing right now. HomeKit
 * needs it, and its start value ("no smoke", "closed", "locked", "disarmed") is the safe state: when nothing sets
 * or reads it, the Home app would show that state whatever happens. It is not made up for any other characteristic,
 * a thermostat without TemperatureDisplayUnits keeps working.
 */
const MAIN_STATES = {
	SmokeSensor: ["SmokeDetected"],
	CarbonMonoxideSensor: ["CarbonMonoxideDetected"],
	CarbonDioxideSensor: ["CarbonDioxideDetected"],
	LeakSensor: ["LeakDetected"],
	ContactSensor: ["ContactSensorState"],
	MotionSensor: ["MotionDetected"],
	OccupancySensor: ["OccupancyDetected"],
	LockMechanism: ["LockCurrentState"],
	GarageDoorOpener: ["CurrentDoorState"],
	Door: ["CurrentPosition"],
	SecuritySystem: ["SecuritySystemCurrentState"],
};

// The names are compared by their letters and digits, like the characteristics of a service are matched elsewhere
const plain = (name) => String(name).replace(/[^A-Za-z0-9]/g, "");

/** The main states of a service, by the name written in the configuration. */
function mainStatesOf(service) {
	const name = currentServiceName(service);
	return Object.prototype.hasOwnProperty.call(MAIN_STATES, name) ? MAIN_STATES[name] : [];
}

/** True when the characteristic is a main state of the service. */
function isMainState(service, characteristic) {
	return mainStatesOf(service).includes(plain(characteristic));
}

/**
 * The main states of a service that the configured characteristics do not set up: there is no entry for them, or the
 * entry has neither a `get` nor a `set` action.
 * @param {string} service
 * @param {Array<{name: string, get?: Object, set?: Object}>} entries The characteristics of the service
 * @returns {string[]}
 */
function missingMainStates(service, entries) {
	const usable = new Set(entries.filter((entry) => entry.get || entry.set).map((entry) => plain(entry.name)));
	return mainStatesOf(service).filter((name) => !usable.has(name));
}

module.exports = { MAIN_STATES, isMainState, missingMainStates };
