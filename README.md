<p align="center"><img src="https://raw.githubusercontent.com/zyao-w/homebridge-http-advanced-accessory/master/branding/icon.png" width="100" height="100" alt="HTTP Advanced Accessory icon"></p>

<h1 align="center">homebridge http advanced accessory</h1>

<p align="center">English | <a href="README.zh-TW.md">繁體中文</a></p>

<p align="center">
  <a href="https://github.com/zyao-w/homebridge-http-advanced-accessory/actions/workflows/ci.yml"><img src="https://github.com/zyao-w/homebridge-http-advanced-accessory/actions/workflows/ci.yml/badge.svg" alt="Tests" /></a>
  <a href="https://www.npmjs.com/package/homebridge-http-advanced-accessory-zyao"><img src="https://img.shields.io/npm/v/homebridge-http-advanced-accessory-zyao" alt="npm version" /></a>
  <a href="https://github.com/zyao-w/homebridge-http-advanced-accessory/blob/master/LICENSE"><img src="https://img.shields.io/npm/l/homebridge-http-advanced-accessory-zyao" alt="License" /></a>
  <a href="https://www.npmjs.com/package/homebridge-http-advanced-accessory-zyao"><img src="https://img.shields.io/npm/d18m/homebridge-http-advanced-accessory-zyao.svg" alt="npm downloads" /></a>
  <a href="https://github.com/zyao-w/homebridge-http-advanced-accessory/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/Node.js-22%20%7C%2024-339933?logo=nodedotjs&logoColor=white" alt="Tested on Node.js 22 and 24" /></a>
</p>

Homebridge plugin that turns virtually any device with an HTTP API into HomeKit accessories. Each device is described in the configuration: which HomeKit service it is, which URLs to call to _read_ and _change_ every characteristic, and how to turn the responses into the values HomeKit expects.

This is a modified fork of the original [homebridge-http-advanced-accessory](https://github.com/staromeste/homebridge-http-advanced-accessory), maintained independently. It adds Bearer Token authentication, request caching and de-duplication, timeouts and retries, and (from 2.0.0) a Dynamic Platform with a Homebridge UI form.

> **Upgrading from 1.x?** 2.0.0 is a breaking change: the `HttpAdvancedAccessory` accessory was replaced by the `HttpAdvancedPlatform` platform. See [MIGRATION.md](MIGRATION.md); `scripts/migrate-config.js` converts your configuration for you.

## Installation

1. Install Homebridge (Homebridge 1.8.5 or newer and Node.js 22 or newer are required): `npm install -g homebridge`
2. Install this plugin: `npm install -g homebridge-http-advanced-accessory-zyao`
3. Configure it in the Homebridge UI (plugin page > Settings), or add the platform block below to the top-level `platforms` list of `config.json`. `sample-config.json` in this repository is a complete example.

## Features

- Configurable HTTP endpoints for reading and writing every characteristic, with GET or POST (and PUT, PATCH, DELETE), parameters in the URL or in the body
- Bearer Token and HTTP Basic authentication; a token can come from an environment variable or a file
- Custom request headers (API keys, `Content-Type`, ...) for all devices, one device or a single action
- Chains of mappers (regular expression, XPath, JSONPath, static table, number, scale, expression, script) that turn a response into a HomeKit value, and a fallback action when a response is inconclusive
- URL and body templates that use the value being set and the current state of the other characteristics
- Interval polling, so HomeKit notifications work even when the device is changed by something else
- Optional Status Fault, so the Home app shows an accessory as faulty while its reads fail
- One shared request for characteristics that read the same URL, a short response cache, request timeouts, read retries and a cap on concurrent requests
- Accessories keep their identity in HomeKit when the configuration is edited
- A manager page and a setup wizard in the Homebridge UI, next to the standard form, with the live state of every device
- A device can be disabled without deleting it, and devices can be exported and imported as JSON

## Support

If you find this plugin useful, consider supporting its development.

<p>
  <a href="https://ko-fi.com/zyaow"><img src="https://raw.githubusercontent.com/zyao-w/homebridge-http-advanced-accessory/master/branding/kofi-link.svg" width="171" height="25" alt="Support me on Ko-fi" /></a>
  <br />
  <a href="https://paypal.me/zyaow"><img src="https://raw.githubusercontent.com/zyao-w/homebridge-http-advanced-accessory/master/branding/paypal-link.svg" width="185" height="25" alt="Support me via PayPal" /></a>
</p>

## Homebridge UI: manager and setup wizard

The settings of the plugin in the Homebridge UI open on a page of their own, above the standard form. **The standard form stays**: it is one button away (_Show standard form_), every setting can still be edited there, and a change in one place shows in the other. Once there are devices it starts hidden, so the page stays short; while no device is set up it is shown when the wizard is skipped. English and Traditional Chinese are available; the page follows the language of the Homebridge UI.

Nothing is written to `config.json` until you press **Save** in the settings window, as with the standard form. After saving, restart Homebridge for new or changed devices to take effect.

### Setup wizard

When no device is configured yet, the settings open the wizard. It can be skipped at any time (_Skip, use the standard form_) and it is available later from _Add device (wizard)_. The first version sets up:

- sensors that are only read: temperature, humidity, motion, contact, leak, smoke and occupancy
- a switch or a light, which can also be switched on and off, and a light can read and set its brightness

The steps are: what the device is, the connection (name, URL, method, authentication), reading a value, understanding the value, controlling it (switch and light), options (polling, Status Fault, `id`) and a summary. In _Read a value_ the plugin sends the request, shows what the device answers and lists the values it found (JSON as JSONPath, XML as XPath); clicking one fills in the path and shows what HomeKit would get. For anything else, _Something else_ adds a blank device and opens it for editing.

The wizard writes the same settings as the form, checked by the same validation that runs when Homebridge starts, so the summary tells you if the plugin would refuse the device.

### Manager

The page lists the devices as cards with their status (the errors and warnings that the log would show at startup) and can:

- add a device with the wizard or as a blank device, copy, delete (after a confirmation) and reorder devices
- _Disable_ a device and _Enable_ it again without deleting it, see `enabled` in [Device settings](#device-settings)
- edit one device with all its settings (characteristics, mappers, additional services, headers, authentication) or the platform _Defaults_ in a form of their own
- _Test read_ a `get` action and show the HTTP status, the response and the result of every mapper, following the fallback action; and _Preview set_, which shows the URL and body that a value would produce without sending anything
- export a device, or all of them, as JSON for an issue or another installation; passwords, tokens and header values are hidden, `env:` and `file:` references are kept
- import devices from JSON: one device, a list, a platform block or a whole `config.json` (as exported above), or the accessories of a 1.x `config.json` (the same conversion as `scripts/migrate-config.js`). Every device is checked as the plugin checks it at startup and you choose which to add; devices with errors are not selected at first. Nothing is replaced: a device whose name or `id` is taken is added under another name. The `defaults` of a platform block are not imported, and a password or token that an export hid has to be entered again
- show the live state of every device, see [Live status](#live-status)
- show the accessories that HomeKit has cached for the plugin, and which of them are no longer configured

A device can be renamed without becoming a new accessory only when it has an `id`; the page says so when you edit it.

### Live status

The settings page cannot ask the running plugin, so the plugin writes the state of its devices to `homebridge-http-advanced-accessory/status.json` in the storage directory of Homebridge (next to `config.json`), and the page reads it. Each card shows a badge: _Working_, _Failing for 3 min_, _Waiting for the first read_, _Not read yet_ (a device without polling is read when HomeKit asks), _Not loaded_ (the settings are wrong, the details say how), _Starts after a restart_ (a device added after Homebridge started) or _Unknown_ (the plugin does not seem to be running). The details of a card list every read with its last value, the last error and when it last worked. The page asks again every 10 seconds, and _Refresh status_ asks at once.

- Only values and error messages are kept, cut to 100 and 200 characters. Tokens, passwords, header values, URLs and responses are never written.
- Writes are kept few so that an SD card is spared: a change of state (working to failing and back) is written within 5 seconds, a new value at most every 5 minutes. A value shown for a working read is therefore the one of up to 5 minutes ago, and the page says how long ago.
- The plugin is taken for stopped when it said so while Homebridge shut down, or when the process that wrote the file is gone. If Homebridge and its UI run in different containers, the second check can be wrong, and the page then shows the state as unknown.
- A device that is disabled shows only the _Disabled_ badge.

A device with `"enabled": false` is not read at all, see [Device settings](#device-settings).

### Test requests and security

_Test read_ and the wizard send the request from the Homebridge host, with the authentication and headers of the device, exactly as the plugin does. A `bearerToken` or a header given as `env:` or `file:` is read on the server and never sent to the browser. The response is shown to you as the device sent it (cut after 4000 characters), so it can contain whatever the device returns.

When the Homebridge UI is set to **no login** (`"auth": "none"` for the `config` platform), anybody on the network can open its settings, so the plugin does not send test requests at all and the page says so. Everything else works. Only `http` and `https` URLs are tested.

## Configuration

A platform has an optional list of `defaults` that every device inherits, and a list of `devices`:

```json
{
  "platforms": [
    {
      "platform": "HttpAdvancedPlatform",
      "name": "HTTP Advanced",
      "defaults": { "forceRefreshDelay": 5, "timeout": 5000, "bearerToken": "env:MY_API_TOKEN" },
      "devices": [
        {
          "name": "Terrace Sensor",
          "service": "ContactSensor",
          "characteristics": [
            {
              "characteristic": "ContactSensorState",
              "get": {
                "url": "http://remoteserver/xml/zones/zonesStatus48IP.xml",
                "mappers": [
                  { "type": "xpath", "xpath": "//status[1]/text()" },
                  {
                    "type": "static",
                    "mapping": [
                      { "from": "ALARM", "to": "1" },
                      { "from": "NORMAL", "to": "0" }
                    ]
                  }
                ]
              }
            }
          ]
        }
      ]
    }
  ]
}
```

The `platform` block belongs in the top-level `platforms` list of `config.json`. Settings are validated when Homebridge starts; a device with a mistake is reported in the log with the name of the setting and is skipped, the other devices keep working. In the Homebridge UI form, the sections that are rarely edited (_Defaults_, _Set action_, _Characteristic properties_, _Fallback action_) start collapsed, and an HTTP method of _None_ means GET.

### Platform settings

| Setting    | Description                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform` | Always `HttpAdvancedPlatform`.                                                                                                                                                 |
| `name`     | Name of the platform in the Homebridge log.                                                                                                                                    |
| `defaults` | Any of the [device settings](#device-settings) except `name`, `id`, `service`, `optionCharacteristic` and `characteristics`; a device that sets the same setting overrides it. |
| `devices`  | The list of [devices](#device-settings).                                                                                                                                       |

### Device settings

| Setting                                 | Description                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                  | Name of the accessory in HomeKit. Required.                                                                                                                                                                                                                                     |
| `id`                                    | Optional stable identifier. By default the accessory is identified by its `name`, so renaming it creates a new accessory in HomeKit; with an `id` it can be renamed freely. Must be unique.                                                                                     |
| `enabled`                               | With `false`, the device is stopped without deleting it: no request is sent, and HomeKit shows the accessory as not responding while it keeps its room and automations. Defaults to `true`. Not available in `defaults`.                                                         |
| `service`                               | The HomeKit service, for example `Switch`, `Lightbulb` or `TemperatureSensor`. See [Supported services](#supported-services). Required.                                                                                                                                         |
| `optionCharacteristic`                  | List of optional characteristics of the service that you want to expose, for example `["Brightness"]`.                                                                                                                                                                          |
| `manufacturer`, `model`, `serialNumber` | Shown in the accessory information of HomeKit. They default to `Custom Manufacturer`, `HTTP Accessory Model` and `HTTP Accessory Serial Number`; an empty value is ignored. The serial number does not change the identity of the accessory. They can be set in `defaults` too. |
| `characteristics`                       | What to read and write, see [Characteristics](#characteristics).                                                                                                                                                                                                                |
| `additionalServices`                    | More services on the same accessory, see [Additional services](#additional-services).                                                                                                                                                                                           |
| `forceRefreshDelay`                     | Polling interval in seconds. Defaults to 0, which disables polling.                                                                                                                                                                                                             |
| `setterDelay`                           | Milliseconds to wait before sending a _set_ request; if more arrive meanwhile, only the last one is sent. HomeKit gets its answer at once; if the request then fails, the log says why and the characteristic goes back to its last known value, so the Home app shows what the device really does. Defaults to 0.                                                                                                                       |
| `username`, `password`                  | HTTP Basic credentials, see [Authentication](#authentication).                                                                                                                                                                                                                  |
| `bearerToken`                           | Bearer token, see [Authentication](#authentication).                                                                                                                                                                                                                            |
| `headers`                               | Extra request headers, see [Custom headers](#custom-headers). Headers of `defaults` and of the device are combined.                                                                                                                                                             |
| `statusFault`                           | With `true`, the Status Fault characteristic of a service shows a fault while one of its reads fails, see [Status Fault](#status-fault). Defaults to `false`.                                                                                                                   |
| `immediately`                           | With `false`, Basic credentials are only sent after the server answered `401`. Defaults to `true`.                                                                                                                                                                              |
| `timeout`                               | Milliseconds after which a request is aborted. Defaults to 10000; 0 disables it.                                                                                                                                                                                                |
| `retries`                               | Extra attempts for _read_ requests that fail with a network error or a timeout. HTTP error statuses are not retried and set requests never are. Defaults to 0.                                                                                                                  |
| `cacheTTL`                              | Seconds a successful read response is reused. Defaults to the value of `forceRefreshDelay`, so it is off unless polling is on. Any set request clears the cache.                                                                                                                |
| `maxConcurrent`                         | Maximum simultaneous HTTP requests of the device, for devices that cannot take many at once. `1` runs them one after the other. Defaults to 0, unlimited.                                                                                                                       |
| `allowUnsafeEval`                       | Allows `script` mappers and JavaScript in `${...}` templates, see [Expressions and scripts](#expressions-and-scripts). Defaults to `false`.                                                                                                                                     |
| `debug`                                 | Logs every request and the whole mapping process.                                                                                                                                                                                                                               |

Read requests with the same method, URL, body and credentials that are in flight at the same time are sent only once. With polling on, all characteristics that read the same request share one poll.

### Characteristics

`characteristics` is a list with one entry per HomeKit characteristic of the service:

```json
{
  "characteristic": "TargetTemperature",
  "get": { "url": "http://remoteserver/temperature" },
  "set": { "url": "http://remoteserver/setTemperature?stemp={value}" },
  "props": { "minValue": 16, "maxValue": 30, "minStep": 0.5 }
}
```

- `characteristic` is the name of the HomeKit characteristic. Names are matched by their letters and digits only, so `On`, `CurrentTemperature` and `Current Temperature` are the same, and so are `CurrentHeaterCoolerState` and `CurrentHeater-CoolerState`. The form of the Homebridge UI offers the names of HAP-NodeJS as fixed lists; a name that is not in them can still be written in the JSON config. In the editor of the settings page, the characteristics on offer are those of the service of the device. The full list is in [HAP-NodeJS](https://github.com/homebridge/HAP-NodeJS).
- `get` is the action that reads the value (see [Actions](#actions)). Without it the characteristic is not polled and answers with the last value that was set. That value is saved in the accessory cache of Homebridge (`accessory.context`, a few seconds after the set), so it is still there after a restart. A state with a few fixed values (on/off, a lock, an alarm) that has not been set yet answers with an error, so the Home app shows "No Response" and not an "off" that was made up; it shows the real state after the first set. A continuous value, such as a brightness, keeps the start value of HomeKit. Add a `get` action when the device can tell its state.
- `set` is the action that writes the value. Without it a value set from HomeKit is accepted, but nothing is sent.
- `props` overrides properties of the characteristic: `format`, `unit`, `minValue`, `maxValue`, `minStep`, `validValues`, `validValueRanges`, `perms` and `maxLen`.

**The current state of a sensor, lock, door or alarm must be set up.** HomeKit needs one characteristic that tells what the accessory is doing now, and its start value is the safe one ("no smoke", "closed", "locked", "disarmed"). When the configuration has no entry for it, or an entry with neither `get` nor `set`, the Home app would show that safe state whatever happens. So the log warns at the start (and the manager page lists the warning), and HomeKit gets an error for it, which the Home app shows as "No Response". The characteristics are:

- `SmokeSensor`: `SmokeDetected`
- `CarbonMonoxideSensor`: `CarbonMonoxideDetected`
- `CarbonDioxideSensor`: `CarbonDioxideDetected`
- `LeakSensor`: `LeakDetected`
- `ContactSensor`: `ContactSensorState`
- `MotionSensor`: `MotionDetected`
- `OccupancySensor`: `OccupancyDetected`
- `LockMechanism`: `LockCurrentState`
- `GarageDoorOpener`: `CurrentDoorState`
- `Door`: `CurrentPosition`
- `SecuritySystem`: `SecuritySystemCurrentState`

The optional characteristics next to it, such as `CarbonDioxideLevel`, do not replace it, and need `optionCharacteristic` to be exposed at all. Other characteristics, such as the `TemperatureDisplayUnits` of a thermostat, are not checked and keep working without an entry. This also applies to the services of `additionalServices`.

### Additional services

One accessory can carry more than one HomeKit service, for example a CO2 sensor that also reports temperature and humidity, or a sensor with a battery. The service of the device (`service` and `characteristics`) stays as it is; every further service is an entry of `additionalServices`:

| Setting                | Description                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `id`                   | Permanent identifier of the service on this accessory. Required and unique within the device.                            |
| `service`              | The HomeKit service, for example `HumiditySensor` or `Battery`. Required.                                         |
| `name`                 | Name of the service in HomeKit. Defaults to the name of the device followed by the `id`.                                 |
| `optionCharacteristic` | Optional characteristics of this service to expose, for example `["BatteryLevel"]`.                                      |
| `characteristics`      | What to read and write in this service, with the same settings as [the characteristics of the device](#characteristics). |

- The `id` is what HomeKit uses to recognise the service. Do not change or remove it afterwards: HomeKit would see another service and lose what you built on it (names, rooms, automations). Adding a service never affects the others, and none of this changes the identity of the accessory itself.
- The services share everything else with the device: authentication, polling interval, timeouts, retries, cache and `allowUnsafeEval`. Characteristics of different services that read the same URL share one request.
- The values of a service are in `state.<id>.<Characteristic>`, for example `state.battery.BatteryLevel`, while those of the device keep `state.<Characteristic>`. An `id` therefore may not be the name of a characteristic of the device.
- Two services can have a characteristic with the same name (two batteries, say) without sharing values. A failing read in one service does not affect the others.
- A service with an unknown type, a missing `id` or a repeated `id` keeps the whole device from loading, and the log says which. The accessory that HomeKit already has stays as it is.

A complete example is [a CO2 sensor with temperature, humidity and battery](#co2-sensor-with-temperature-humidity-and-battery).

### Status Fault

HomeKit cannot be told about an error at the moment it happens (see [Actions](#actions)). Many services, mainly the sensors, have the optional `StatusFault` characteristic, and a change of it is sent to HomeKit like any other value. With `"statusFault": true` the plugin adds it to every service that offers it:

- It is `0` (no fault) at the start and as long as the reads of the service work, and `1` (general fault) while the last poll of one of its characteristics failed. It goes back to `0` at the first successful poll.
- Without polling (`forceRefreshDelay` is 0) it follows the reads that HomeKit asks for.
- Each service has its own fault: a failing read in one service does not mark the others. A failure that `resultOnError` turns into a value is not a fault.
- A service that has no `StatusFault` (a `Switch`, for example) gets a warning in the log and is left alone. If you list `StatusFault` in `optionCharacteristic` and map it yourself, the plugin does not touch it.

How the Home app shows a fault depends on the type of accessory. The characteristic is also visible in the Homebridge UI and in other HomeKit apps.

## Actions

An action describes one HTTP request. The same settings are used for `get` and `set`:

| Setting         | Description                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`           | The URL to call. Required. In a _set_ action it can contain `{value}` and `${...}` expressions, see [Templates](#templates).                                                        |
| `httpMethod`    | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. Defaults to `GET`.                                                                                                                       |
| `body`          | The body of the request. In a _set_ action it is a template as well.                                                                                                                |
| `mappers`       | A chain of [mappers](#mappers). For a _get_ it turns the response into the value for HomeKit; for a _set_ it turns the value from HomeKit into what the device expects (`{value}`). |
| `resultOnError` | The value to use when the request fails (see below), instead of reporting an error to HomeKit. Useful for health checks, where "cannot connect" is a valid state.                   |
| `bearerToken`   | A token for this action only; it replaces the device token.                                                                                                                         |
| `headers`       | Headers for this request only, added to those of the device; see [Custom headers](#custom-headers).                                                                                 |
| `inconclusive`  | Another _get_ action to run when the mapper chain ends with the word `inconclusive`. It cannot have an `inconclusive` action of its own.                                            |

When a request fails and there is no `resultOnError`, HomeKit shows the accessory as not responding and the reason is written to the Homebridge log. A request fails when the device cannot be reached, when it times out, or when it answers with a status outside 2xx (`HTTP 401 Unauthorized`, `HTTP 503 Service Unavailable`, ...); the body of such an answer is not mapped.

With polling (`forceRefreshDelay`), the plugin remembers that the last poll of a characteristic failed (or ended in `inconclusive` without a fallback). The next time HomeKit reads the characteristic it gets the error, so the Home app shows "No Response"; the first successful poll clears it. HomeKit cannot be told about an error at the moment it happens, so the Home app may keep showing the last value until it reads again, for example when you open it or pull to refresh. Every failed poll is written to the Homebridge log, but a failure that keeps going is not repeated at every poll: the first failure is logged (`Poller for <characteristic> errored: ...`), then a reminder every five minutes (`still failing after 10m`), and the recovery once it works again (`recovered after 12m`).

### Templates

The URL and the body of a _set_ action are templates. `{value}` is replaced with the value after the mappers have run. Inside `${...}` you can write an [expression](#expressions-and-scripts) that sees two variables:

- `value`: the value HomeKit wants to set, before the mappers
- `state`: the last known values of the characteristics of the device, by characteristic name, for example `state.TargetTemperature`

For example, setting `Active` may also have to send the target temperature in Fahrenheit:

```json
{
  "characteristic": "Active",
  "set": {
    "url": "http://remoteserver/setActive?${value}&stemp=${state.TargetTemperature * 9 / 5 + 32}"
  }
}
```

A characteristic that was never read or set is `undefined` in `state`.

## Mappers

A mapper chain boils the response of a request down to the single value HomeKit expects. The mappers run in order and the result of a mapper is the input of the next one. Each mapper is an object with a `type` and its own settings.

### Static mapper

Looks the input up in a table. It is great for turning words such as `ARMED` into the numbers HomeKit uses. An input that is not in the table is returned as it is.

```json
{
  "type": "static",
  "mapping": [
    { "from": "STAY", "to": "0" },
    { "from": "AWAY", "to": "1" }
  ]
}
```

### Regular expression mapper

Runs a regular expression on the input and returns a capture group. If it does not match, the input is returned unchanged.

```json
{ "type": "regex", "regexp": "^The system is currently (ARMED|DISARMED), yo!$", "capture": "1" }
```

For `The system is currently ARMED, yo!` the result is `ARMED`.

### XPath mapper

Extracts data from an XML document. Select text nodes (`/text()`), not whole elements. `index` picks one result when the path selects several.

```json
{ "type": "xpath", "xpath": "//partition[3]/text()", "index": 0 }
```

For `<partitionsStatus><partition>ARMED</partition><partition>ARMED</partition><partition>ARMED_IMMEDIATE</partition></partitionsStatus>` the result is `ARMED_IMMEDIATE`.

### JSONPath mapper

Extracts data from a JSON document with [jsonpath-plus](https://www.npmjs.com/package/jsonpath-plus), see its documentation for the syntax. Filters such as `$..[?(@.n>1)]` run in its safe subset. Select values or arrays, not whole objects. `index` picks one result when the path selects several.

```json
{ "type": "jpath", "jpath": "$.partitionsStatus.partition[2]", "index": 0 }
```

### Number mapper

Turns the input into a number and rejects everything else. `round` is the number of decimal places, from 0 to 10; without it the number is not rounded.

```json
{ "type": "number", "round": 1 }
```

- `" 12.34 "` and `12.34` give `12.3`; `"1e3"` gives `1000`.
- Input that is not a number (`offline`, an empty answer, `null`, `12px`) is `inconclusive`: the `inconclusive` fallback of a _get_ runs, or the request fails, and no made-up value reaches HomeKit. It is what the [Unexpected responses](#unexpected-responses) expression does, without writing it.

### Scale mapper

Converts a number from one range to another, for example the `0` to `255` of a dimmer to the `0` to `100` of HomeKit's brightness. It works in both directions: use it in a _get_ action with the device range as input, and in a _set_ action with the HomeKit range as input.

```json
{ "type": "scale", "inputMin": 0, "inputMax": 255, "outputMin": 0, "outputMax": 100, "round": 0, "clamp": true }
```

- `inputMin`, `inputMax`, `outputMin` and `outputMax` are numbers (they may be negative, and a range may run backwards). `inputMin` must differ from `inputMax`.
- `round` is the number of decimal places, from 0 to 10. Without it the result is not rounded.
- `clamp` limits the input to its range first. Without it, a number outside the range extrapolates: with the example above, an input of `510` gives `200`.
- Input that is not a number (`offline`, an empty answer, `null`) is `inconclusive`. In a _get_ action the `inconclusive` fallback runs, or the request fails; a _set_ fails before anything is sent, and HomeKit shows an error.

### Expression mapper

Computes the value with an [expression](#expressions-and-scripts).

```json
{ "type": "expression", "expression": "value === \"OK\" ? 1 : 0" }
```

If the input is `OK` the result is `1`, for anything else `0`.

### Script mapper

Runs JavaScript. It needs `allowUnsafeEval`, see [Expressions and scripts](#expressions-and-scripts).

```json
{ "type": "script", "script": "const n = parseFloat(value); Number.isFinite(n) ? Math.round(n) : state.Target" }
```

The value of the last expression is the result. A script sees `value`, `state` and `self` (with `self.state`).

### Unexpected responses

A response with status 2xx that does not contain what the mappers expect is not an error by itself. Take care that it does not turn into a plausible value:

- A value that does not fit the characteristic is a failed read, and HomeKit shows "No Response". For a number format (`int`, `uint8`, `float`, ...) the value must be a number inside the range of the characteristic (`minValue` and `maxValue` of `props`, or else the range of the format), so a contact sensor that sends `-1` for "unknown" fails and does not show "closed". Widen the range with `props` when the value is right. It must also be a number: `offline`, an empty answer or `[]` fail. For a yes/no characteristic such as `On` or `Motion Detected` the value must be `true`, `false`, `1`, `0`, `"true"`, `"false"`, `"1"` or `"0"`, written exactly like this: HomeKit would read any other text, such as `unavailable`, `on` or `True`, as "no". Map such an answer with a `static` mapper.
- A mapper chain that ends with the word `inconclusive` means "no usable answer". The `inconclusive` action of a _get_ runs; without one the request fails, HomeKit shows the accessory as not responding and the log says `Inconclusive response and no fallback action`.
- The `jpath` mapper returns `inconclusive` when the response is not a JSON object. When the path does not exist it returns `[]` (an empty list, as text).
- Mappers after it receive that text. `toNumber(value)` turns both into 0, so a broken API can show as "0 ppm" or "air quality excellent". To turn them into an error, put a [`number` mapper](#number-mapper) after them, or end a numeric chain with an expression that returns `inconclusive` for anything that is not a number:

```json
{ "type": "expression", "expression": "isNaN(parseFloat(value)) ? \"inconclusive\" : parseFloat(value)" }
```

An answer with a status outside 2xx never gets that far: it is an error before the mappers run, see [Actions](#actions). If your device answers with such a status and the body is meaningful (for example `404` meaning "off"), map it with `resultOnError` instead.

## Expressions and scripts

`expression` mappers and `${...}` templates use a small expression language. It is parsed by the plugin, never handed to JavaScript's `eval`, so a configuration cannot run arbitrary code with it. It offers:

- Numbers, strings in `'...'` or `"..."`, `true`, `false`, `null`, `undefined`
- The variables `value` and `state` (`state.On`, `state["Current Temperature"]`); reading a property that does not exist gives `undefined`, `.length` works on strings and arrays
- Operators `+ - * / %`, comparisons `< > <= >= == != === !==`, `&& || ??`, `!`, unary `-` and `+`, `condition ? a : b` and parentheses
- `Math.abs`, `ceil`, `floor`, `round`, `trunc`, `sign`, `min`, `max`, `pow`, `sqrt`, `log`, `log10`, `exp`, and `Math.PI` and `Math.E`
- `parseInt`, `parseFloat`, `Number`, `String`, `Boolean`, `isNaN`, `isFinite`, and `toNumber(x, fallback)`, which is `parseFloat` that returns `fallback` (default 0) instead of `NaN`

Everything else (method calls such as `value.toFixed(1)`, assignments, statements, arrow functions, `JSON`, `Date`, ...) is rejected when Homebridge starts, with the position of the problem in the log. For those you need a **script** mapper, or JavaScript in a `${...}` template. Both run with the full privileges of Homebridge, so they must be enabled explicitly with `"allowUnsafeEval": true` (on the device or in `defaults`) and should only come from a configuration you trust. Without the setting a device that uses them is not loaded.

## Authentication

Two methods are supported:

1. **Bearer Token**: set `bearerToken` and the plugin sends `Authorization: Bearer <token>`.
2. **HTTP Basic**: set `username` and `password`. They are used when no `bearerToken` is set. If nothing is set, no `Authorization` header is sent.

If both are configured, the Bearer token wins. Basic credentials are sent with every request; with `"immediately": false` they are only sent after the server answers `401` (HTTP Digest authentication is not supported).

To keep a token out of `config.json`, `bearerToken` can reference an environment variable or a file:

| Value                   | Source                                                    |
| ----------------------- | --------------------------------------------------------- |
| `"abc123"`              | Literal token                                             |
| `"env:MY_TOKEN"`        | Environment variable `MY_TOKEN`                           |
| `"file:/path/to/token"` | Content of the file (whitespace and newlines are trimmed) |

Leading and trailing whitespace is always trimmed. If the environment variable or the file cannot be read, an error is logged and the requests fail; they do not fall back to Basic authentication. A token that contains a line break (a file with two lines) is a mistake in the configuration: the device is not loaded and the log says so, without the token. The `bearerToken` of an action overrides the one of the device.

### Custom headers

`headers` is a list of `{ "name": ..., "value": ... }` that is sent with the requests, for an API key, a `Content-Type` or anything else the device wants. It can be set in `defaults`, in a device, and in a single action:

```json
{
  "defaults": { "headers": [{ "name": "X-Api-Key", "value": "env:MY_API_KEY" }] },
  "devices": [
    {
      "name": "Lamp",
      "service": "Switch",
      "characteristics": [
        {
          "characteristic": "On",
          "get": { "url": "http://lamp/api/state" },
          "set": {
            "url": "http://lamp/api/state",
            "httpMethod": "POST",
            "body": "{\"on\": {value}}",
            "headers": [{ "name": "Content-Type", "value": "application/json" }]
          }
        }
      ]
    }
  ]
}
```

- The value is a literal text, `env:NAME` or `file:/path`, like a bearer token (trimmed). A value that cannot be read makes the requests fail with a message in the log; the request is never sent without the header.
- The headers of the platform defaults, of the device and of the action are combined. A header with the same name (letters can differ in case) replaces the one from the wider level.
- A POST body is sent without a `Content-Type` unless you add one, so add it for JSON (`application/json`) or forms (`application/x-www-form-urlencoded`).
- A header named `Authorization` replaces the one that `bearerToken` or Basic authentication would send, for APIs that want `Authorization: Token ...`.
- The name must be a valid header name, and the value cannot contain a line break; otherwise the device is not loaded. Values are never written to the log.

## Supported services

The form of the Homebridge UI offers these services, which Homebridge 1.8.5 and Homebridge 2.x both have:

```text
AccessCode
AccessControl
AccessoryMetrics
AccessoryRuntimeInformation
AirPurifier
AirQualitySensor
AssetUpdate
Assistant
AudioStreamManagement
Battery
CameraOperatingMode
CameraRecordingManagement
CameraRTPStreamManagement
CarbonDioxideSensor
CarbonMonoxideSensor
CloudRelay
ContactSensor
DataStreamTransportManagement
Diagnostics
Door
Doorbell
Fan
Fanv2
Faucet
FilterMaintenance
FirmwareUpdate
GarageDoorOpener
HeaterCooler
HumidifierDehumidifier
HumiditySensor
InputSource
IrrigationSystem
LeakSensor
Lightbulb
LightSensor
LockManagement
LockMechanism
Microphone
MotionSensor
NFCAccess
OccupancySensor
Outlet
Pairing
PowerManagement
ProtocolInformation
SecuritySystem
ServiceLabel
Siri
SiriEndpoint
Slats
SmartSpeaker
SmokeSensor
StatefulProgrammableSwitch
StatelessProgrammableSwitch
Switch
TapManagement
TargetControl
TargetControlManagement
Television
TelevisionSpeaker
TemperatureSensor
Thermostat
ThreadTransport
TransferTransportManagement
Tunnel
Valve
WiFiRouter
WiFiSatellite
WiFiTransport
Window
WindowCovering
```

Any other service that your HAP-NodeJS defines can be used by its name in the JSON config. HAP-NodeJS renamed a few services, and the old names keep working: `BatteryService` (now `Battery`), `CameraEventRecordingManagement` (now `CameraRecordingManagement`), `Relay` (now `CloudRelay`), `Slat` (now `Slats`), `TunneledBTLEAccessoryService` (now `Tunnel`).

## Configuration Examples

Each example is one entry of the `devices` list.

### Bearer token and JSONPath: CO2 sensor

A CO2 sensor in HomeKit needs `CarbonDioxideDetected`, the "normal" or "abnormal" state that the Home app shows and notifies about. `CarbonDioxideLevel` (ppm) is optional, so it is listed in `optionCharacteristic`. Both read the same URL, so the plugin sends one request. Without an entry for `CarbonDioxideDetected` with a `get` or `set` action, the log warns about it and HomeKit shows "No Response" for the sensor (see [Characteristics](#characteristics)).

```json
{
  "name": "CO2 Sensor",
  "service": "CarbonDioxideSensor",
  "optionCharacteristic": ["CarbonDioxideLevel"],
  "bearerToken": "YOUR_BEARER_TOKEN",
  "characteristics": [
    {
      "characteristic": "CarbonDioxideDetected",
      "get": {
        "url": "https://example.com/api/",
        "mappers": [
          { "type": "jpath", "jpath": "$.data.co2" },
          { "type": "expression", "expression": "isNaN(parseFloat(value)) ? \"inconclusive\" : value > 1200 ? 1 : 0" }
        ]
      }
    },
    {
      "characteristic": "CarbonDioxideLevel",
      "get": {
        "url": "https://example.com/api/",
        "mappers": [{ "type": "jpath", "jpath": "$.data.co2" }, { "type": "number" }]
      }
    }
  ]
}
```

### JSON API as AirQualitySensor: expression mappers

A `jpath` mapper picks a field out of the JSON response and `expression` mappers turn it into a number and then into the HomeKit air quality level. No script and no `allowUnsafeEval` are needed. The first expression returns `inconclusive` when the field is missing, is not a number, or the response is not JSON, so a broken API shows as not responding and not as "air quality excellent" (see [Unexpected responses](#unexpected-responses)).

```json
{
  "name": "Air Quality Sensor",
  "service": "AirQualitySensor",
  "optionCharacteristic": ["PM2.5Density", "VOCDensity"],
  "forceRefreshDelay": 30,
  "bearerToken": "env:AIR_API_TOKEN",
  "characteristics": [
    {
      "characteristic": "AirQuality",
      "get": {
        "url": "https://example.com/api/air/",
        "mappers": [
          { "type": "jpath", "jpath": "$.data.pm25" },
          {
            "type": "expression",
            "expression": "isNaN(parseFloat(value)) ? \"inconclusive\" : value <= 12 ? 1 : value <= 35 ? 2 : value <= 55 ? 3 : value <= 150 ? 4 : 5"
          }
        ]
      }
    },
    {
      "characteristic": "PM2.5Density",
      "get": {
        "url": "https://example.com/api/air/",
        "mappers": [{ "type": "jpath", "jpath": "$.data.pm25" }, { "type": "number" }]
      }
    },
    {
      "characteristic": "VOCDensity",
      "get": {
        "url": "https://example.com/api/air/",
        "mappers": [{ "type": "jpath", "jpath": "$.data.tvoc" }, { "type": "number" }]
      }
    }
  ]
}
```

The three characteristics read the same URL, so the plugin sends one request for all of them.

### CO2 sensor with temperature, humidity and battery

One accessory with four services. Every characteristic reads the same URL, so the plugin sends one request for all of them, and a response that is not usable makes the characteristic fail ("No Response") instead of showing a made-up value.

```json
{
  "name": "Living room air",
  "service": "CarbonDioxideSensor",
  "optionCharacteristic": ["CarbonDioxideLevel"],
  "forceRefreshDelay": 30,
  "bearerToken": "env:AIR_API_TOKEN",
  "characteristics": [
    {
      "characteristic": "CarbonDioxideDetected",
      "get": {
        "url": "https://example.com/api/air/",
        "mappers": [
          { "type": "jpath", "jpath": "$.data.co2" },
          { "type": "expression", "expression": "isNaN(parseFloat(value)) ? \"inconclusive\" : value > 1200 ? 1 : 0" }
        ]
      }
    },
    {
      "characteristic": "CarbonDioxideLevel",
      "get": {
        "url": "https://example.com/api/air/",
        "mappers": [{ "type": "jpath", "jpath": "$.data.co2" }, { "type": "number" }]
      }
    }
  ],
  "additionalServices": [
    {
      "id": "temperature",
      "name": "Temperature",
      "service": "TemperatureSensor",
      "characteristics": [
        {
          "characteristic": "CurrentTemperature",
          "get": {
            "url": "https://example.com/api/air/",
            "mappers": [{ "type": "jpath", "jpath": "$.data.temperature" }, { "type": "number" }]
          }
        }
      ]
    },
    {
      "id": "humidity",
      "name": "Humidity",
      "service": "HumiditySensor",
      "characteristics": [
        {
          "characteristic": "CurrentRelativeHumidity",
          "get": {
            "url": "https://example.com/api/air/",
            "mappers": [{ "type": "jpath", "jpath": "$.data.humidity" }, { "type": "number" }]
          }
        }
      ]
    },
    {
      "id": "battery",
      "name": "Battery",
      "service": "Battery",
      "optionCharacteristic": ["BatteryLevel"],
      "characteristics": [
        {
          "characteristic": "StatusLowBattery",
          "get": {
            "url": "https://example.com/api/air/",
            "mappers": [
              { "type": "jpath", "jpath": "$.data.battery" },
              { "type": "expression", "expression": "isNaN(parseFloat(value)) ? \"inconclusive\" : value < 20 ? 1 : 0" }
            ]
          }
        },
        {
          "characteristic": "BatteryLevel",
          "get": {
            "url": "https://example.com/api/air/",
            "mappers": [{ "type": "jpath", "jpath": "$.data.battery" }, { "type": "number" }]
          }
        }
      ]
    }
  ]
}
```

### Bticino "Nuovo antifurto filare"

A Bticino (BT-4200, 4201, 4202) as a HomeKit SecuritySystem. It uses an inconclusive fallback and a setter delay.

```json
{
  "name": "Btcino Security",
  "service": "SecuritySystem",
  "forceRefreshDelay": 5,
  "username": "admin",
  "password": "admin",
  "characteristics": [
    {
      "characteristic": "SecuritySystemTargetState",
      "get": {
        "url": "http://remoteserver/xml/state/virtualKeypad.xml",
        "mappers": [
          {
            "type": "xpath",
            "xpath": "//generic/text()"
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "0",
                "to": "3"
              },
              {
                "from": "1",
                "to": "1"
              },
              {
                "from": "2",
                "to": "2"
              },
              {
                "from": "3",
                "to": "0"
              }
            ]
          }
        ]
      },
      "set": {
        "url": "http://remoteserver/xml/cmd/cmdOk.xml?cmd=setMacro&macroId={value}&redirectPage=/xml/cmd/cmdError.xml",
        "mappers": [
          {
            "type": "static",
            "mapping": [
              {
                "from": "0",
                "to": "3"
              },
              {
                "from": "1",
                "to": "1"
              },
              {
                "from": "2",
                "to": "2"
              },
              {
                "from": "3",
                "to": "0"
              }
            ]
          }
        ]
      }
    },
    {
      "characteristic": "SecuritySystemCurrentState",
      "get": {
        "url": "http://remoteserver/xml/partitions/partitionsStatus48IP.xml",
        "mappers": [
          {
            "type": "regex",
            "regexp": "(ALARM)",
            "capture": "1"
          },
          {
            "type": "regex",
            "regexp": ">(ARMED)",
            "capture": "1"
          },
          {
            "type": "regex",
            "regexp": "(DISARMED)",
            "capture": "1"
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "ALARM",
                "to": "4"
              },
              {
                "from": "ARMED",
                "to": "inconclusive"
              },
              {
                "from": "DISARMED",
                "to": "3"
              }
            ]
          }
        ],
        "inconclusive": {
          "url": "http://remoteserver/xml/state/virtualKeypad.xml",
          "mappers": [
            {
              "type": "xpath",
              "xpath": "//generic/text()"
            },
            {
              "type": "static",
              "mapping": [
                {
                  "from": "0",
                  "to": "3"
                },
                {
                  "from": "1",
                  "to": "1"
                },
                {
                  "from": "2",
                  "to": "2"
                },
                {
                  "from": "3",
                  "to": "0"
                }
              ]
            }
          ]
        }
      }
    }
  ]
}
```

### Bticino "Nuovo antifurto filare" zones as ContactSensor

```json
{
  "name": "Terrace Sensor",
  "service": "ContactSensor",
  "forceRefreshDelay": 5,
  "username": "admin",
  "password": "admin",
  "characteristics": [
    {
      "characteristic": "ContactSensorState",
      "get": {
        "url": "http://remoteserver/xml/zones/zonesStatus48IP.xml",
        "mappers": [
          {
            "type": "xpath",
            "xpath": "//status[1]/text()"
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "ALARM",
                "to": "1"
              },
              {
                "from": "NORMAL",
                "to": "0"
              }
            ]
          }
        ]
      }
    }
  ]
}
```

### Daikin as HeaterCooler

This is still incomplete, but the unofficial [Daikin documentation](https://github.com/ael-code/daikin-control) can help you complete it.

```json
{
  "name": "Condizionatore Soggiorno",
  "service": "HeaterCooler",
  "forceRefreshDelay": 5,
  "characteristics": [
    {
      "characteristic": "CurrentHeaterCoolerState",
      "get": {
        "url": "http://192.168.x.x/aircon/get_control_info",
        "mappers": [
          {
            "type": "regex",
            "regexp": "(pow=0)",
            "capture": "1"
          },
          {
            "type": "regex",
            "regexp": "mode=(\\d)",
            "capture": "1"
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "3",
                "to": "3"
              },
              {
                "from": "4",
                "to": "2"
              },
              {
                "from": "pow=0",
                "to": "0"
              }
            ]
          }
        ]
      }
    },
    {
      "characteristic": "TargetHeaterCoolerState",
      "get": {
        "url": "http://192.168.x.x/aircon/get_control_info",
        "mappers": [
          {
            "type": "regex",
            "regexp": "(pow=0)",
            "capture": "1"
          },
          {
            "type": "regex",
            "regexp": "mode=(\\d)",
            "capture": "1"
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "0",
                "to": "3"
              },
              {
                "from": "1",
                "to": "3"
              },
              {
                "from": "2",
                "to": "3"
              },
              {
                "from": "3",
                "to": "3"
              },
              {
                "from": "4",
                "to": "2"
              },
              {
                "from": "7",
                "to": "3"
              },
              {
                "from": "pow=0",
                "to": "0"
              }
            ]
          }
        ]
      },
      "set": {
        "url": "http://192.168.x.x/aircon/set_control_info/{value}",
        "mappers": [
          {
            "type": "static",
            "mapping": [
              {
                "from": "0",
                "to": "?mode=0"
              },
              {
                "from": "1",
                "to": "?mode=4"
              },
              {
                "from": "2",
                "to": "?mode=3"
              }
            ]
          }
        ]
      }
    },
    {
      "characteristic": "Active",
      "get": {
        "url": "http://192.168.x.x/aircon/get_control_info",
        "mappers": [
          {
            "type": "regex",
            "regexp": "pow=(\\d)",
            "capture": "1"
          }
        ]
      },
      "set": {
        "url": "http://192.168.x.x/aircon/set_control_info/{value}",
        "mappers": [
          {
            "type": "static",
            "mapping": [
              {
                "from": "0",
                "to": "?pow=0"
              },
              {
                "from": "1",
                "to": "?pow=1"
              }
            ]
          }
        ]
      }
    }
  ]
}
```

### Yamaha Musiccast WX-010 as Switch

```json
{
  "name": "Bedroom speaker",
  "service": "Switch",
  "forceRefreshDelay": 5,
  "characteristics": [
    {
      "characteristic": "On",
      "get": {
        "url": "http://192.168.x.x/YamahaExtendedControl/v1/main/getStatus",
        "mappers": [
          {
            "type": "jpath",
            "jpath": "$..power",
            "index": 0
          },
          {
            "type": "static",
            "mapping": [
              {
                "from": "on",
                "to": "1"
              },
              {
                "from": "standby",
                "to": "0"
              }
            ]
          }
        ]
      },
      "set": {
        "url": "http://192.168.x.x/YamahaExtendedControl/v1/main/setPower?power=${value==1?\"on\":\"standby\"}"
      }
    }
  ]
}
```

### Generic Web API as Lightbulb

```json
{
  "name": "Pool Light",
  "service": "Lightbulb",
  "manufacturer": "Custom",
  "model": "Virtual Device",
  "optionCharacteristic": ["Hue", "Saturation", "Brightness"],
  "characteristics": [
    {
      "characteristic": "On",
      "set": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22pool%20i%20{value}%22%7D",
        "mappers": [
          {
            "type": "static",
            "mapping": [
              {
                "from": "true",
                "to": "on"
              },
              {
                "from": "false",
                "to": "off"
              }
            ]
          }
        ]
      },
      "get": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22update%20pool-on%22%7D",
        "mappers": [
          {
            "type": "jpath",
            "jpath": "$.u",
            "index": 0
          }
        ]
      }
    },
    {
      "characteristic": "Hue",
      "set": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22pool%20hue%20{value}%22%7D",
        "mappers": []
      },
      "get": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22value%20pool-h%22%7D",
        "mappers": [
          {
            "type": "jpath",
            "jpath": "$.u",
            "index": 0
          }
        ]
      }
    },
    {
      "characteristic": "Saturation",
      "set": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22pool%20saturation%20{value}%22%7D",
        "mappers": []
      },
      "get": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22value%20pool-s%22%7D",
        "mappers": [
          {
            "type": "jpath",
            "jpath": "$.u",
            "index": 0
          }
        ]
      }
    },
    {
      "characteristic": "Brightness",
      "set": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22pool%20brightness%20{value}%22%7D",
        "mappers": []
      },
      "get": {
        "url": "http://127.0.0.1/control.php",
        "httpMethod": "POST",
        "body": "%7B%22c%22%3A%22value%20pool-b%22%7D",
        "mappers": [
          {
            "type": "jpath",
            "jpath": "$.u",
            "index": 0
          }
        ]
      }
    }
  ]
}
```

## Plugin Development

To try the plugin from a checkout, install Homebridge, check out this repository and run:

```sh
homebridge --debug --user-storage-path .homebridge-dev --plugin-path ./
```

The tests run with `npm test`; `npm run lint` and `npm run format:check` are checked in CI. `config.schema.json` is generated from `src/schema.js` by `npm run build:schema`.

The Homebridge UI page is in `homebridge-ui/`: `public/` holds the page (plain JavaScript, no build step; the modules that are not about the DOM also run in Node, which is how the tests reach them), and `server.js` answers its requests with the functions of `src/ui-handlers.js`. The tests run the page in jsdom against a stand-in for the `homebridge` object of the Homebridge UI, and run `server.js` as a child process the way the Homebridge UI does.

## License and credits

This plugin is licensed under the [Apache License 2.0](LICENSE).

It is a modified fork of [staromeste/homebridge-http-advanced-accessory](https://github.com/staromeste/homebridge-http-advanced-accessory), whose package metadata names tasict as its author. The original copyright and license are retained, and the full history of the original authors is kept in this repository's git log.

- Original work: tasict and staromeste, with the contributors listed in the git history.
- This fork: maintained by [zyao-w](https://github.com/zyao-w), who is responsible for the changes below.

Main changes in this fork, as required by section 4 of the license. [CHANGELOG.md](CHANGELOG.md) has the details:

- 1.1.x: refactoring into modules, an HTTP layer on the built-in `fetch` with request sharing, caching, timeouts and retries, Bearer Token authentication, and dependency updates.
- 2.0.0: the `HttpAdvancedPlatform` Dynamic Platform and Homebridge UI form, validated configuration, the restricted expression language and `script` mapper, HTTP errors, and the removal of the 1.x accessory (see [MIGRATION.md](MIGRATION.md)).
- 2.1.0 to 2.3.1: device information, the `scale` and `number` mappers, additional services, custom headers and Status Fault.
- 2.4.0: a manager page and a setup wizard for the Homebridge UI, next to the standard form.
- 2.5.0: disabling a device (`enabled`), the live state of the devices on the manager page, and importing devices from JSON.
- 2.5.1: a number as `id` keeps its accessory, an answer that is not a number is a failed read, and the log shows no login, path or query of an address.
- 2.5.2: no address, body or token in error messages, a failed delayed set is undone in the Home app, a number as `name` keeps its accessory, and an answer that is not yes or no is a failed read.
- 2.5.3: the last value of a set-only characteristic survives a restart, a number outside the range is a failed read, a failed build leaves the other services, and a device with an id and no name keeps its accessory.
- 2.5.4: the CO2 example sets `CarbonDioxideDetected`, and a sensor, lock, door or alarm whose current state is not set up shows "No Response" and a warning, not its safe state.
