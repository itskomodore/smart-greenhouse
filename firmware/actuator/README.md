# ESP32-C6 pump actuator

ESP-IDF v6.1 firmware for the [GPIO17 pump circuit](DESCRIPTION.MD). The board
joins an existing Thread network as a Full End Device (FED). It keeps its
receiver on and serves [`GET /pump` and `PUT /pump`](../../docs/API.md#actuator)
over IPv6 CoAP on UDP 5684.

## Build and commission

Activate ESP-IDF v6.1 and run these commands from `firmware/actuator`.

```sh
idf.py set-target esp32c6
idf.py menuconfig
idf.py build
idf.py -p PORT flash monitor
```

In menuconfig, set **Actuator → SNTP server hostname or IP address** to a
server reachable from Thread. For offline use, provide a local IPv6 NTP
server, such as a service on the Pi listening on its Thread-reachable IPv6
address. Enter the Pi's IPv6 address directly to send SNTP through the
OpenThread UDP socket. Each boot needs a successful sync before the firmware
accepts new PUT requests. GET remains available while waiting.

Use the serial console to provision the existing network's active dataset
locally with `ot dataset set active <TLVS>`. Keep the dataset private. The
board automatically rejoins with the saved dataset after reboot. On first
provisioning, run:

```text
ot ifconfig up
ot thread start
ot mode
ot routereligible
ot state
ot ipaddr
```

Expect `rdn`, `Disabled`, and `child`. Set the edge service's `ACTUATOR_HOST`
to the actuator's bare IPv6 address reachable from the Pi and
`ACTUATOR_PORT=5684`. Use the mesh-local EID from the border router itself,
or an off-mesh-routable address from a routed host. The current installer
flag accepts IPv4 only. Set the IPv6 value directly in the edge service
configuration and restart the service.

### Bench check

Use a dummy load or probe GPIO17. Verify boot and restart leave the output low.
GET should report `off`, with `id: null` after boot. With time synchronized:

1. Send a fresh ON with `max_s: 2`. Check GPIO17 goes high. Disconnect the
   network and check GPIO17 goes low after two seconds.
2. Reconnect and resend the same command ID. Check the response matches the
   first PUT and GPIO17 stays low. Repeat after reboot with the original
   command still in date to verify replay protection across reset.
3. Send a fresh OFF during a run. Check GPIO17 drops immediately. GET should
   report `off` and `remaining_s: 0`.
4. Send an expired ON with a new ID. Expect `4.08` and no output change.

The CoAP endpoint uses plain CoAP without application-level authentication.
Keep it reachable only from trusted hosts. Review the repo's [open controller
issues](../../docs/DEVELOPMENT.md#5-safety-design-read-before-changing-the-controller)
before attaching a real pump.
