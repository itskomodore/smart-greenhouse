| Supported Targets | ESP32-C6 | ESP32-H2 |
| ----------------- | -------- | -------- |

# Greenhouse Thread sensor

The ESP32 reads the SHT41 and two ADC channels at boot. Once attached as a Thread child, it sends one confirmable CoAP POST to `/sensor` and waits for the edge response. It then sleeps for 300 seconds by default. Boot, Thread attachment and transmission add to the interval between reports.

## Connect to the Pi

1. Run `sudo ot-ctl ipaddr mleid` on the Pi running the Thread border router and edge. Copy the IPv6 address only. The Pi installer also prints the address and port if OTBR is available.
2. From this directory in an ESP-IDF shell, select the board with `idf.py set-target esp32c6` on first setup, then run `idf.py menuconfig`.
3. Under **Component config > OpenThread > Thread Operation Dataset**, use the same dataset as the Pi. Keep the network key private.
4. Under **Sensor report**, set `REPORT_DEST_ADDR` to the Pi mesh-local EID, `REPORT_DEST_PORT` to the Pi edge UDP port (default 5683), and optionally change `REPORT_SLEEP_SECONDS`. Clear any old placeholder address. A blank address skips sending. An address outside the active mesh-local /64 or equal to this node is rejected.
5. Run `idf.py build` and `idf.py -p <PORT> flash monitor`. Check the actual GPIO and ADC mapping for the selected board. The current probes are wired for the ESP32-C6.

## Verify a report

- Look for `Edge accepted sensor report (2.01)` after transmission. The firmware logs the returned code on rejection and sleeps after a timeout. A send log alone only confirms that OpenThread queued the request.
- Check that the dashboard shows a fresh reading. If the SHT41 fails, air readings are unavailable. If the ADC fails, light and soil are unavailable and new watering starts are blocked. The node skips reports with both groups missing.
- Soil is sent as measured. Light is inverted so a brighter reading produces a larger count. Keep automatic irrigation disabled while capturing dry and wet calibration points, especially after switching from firmware with inverted soil counts. Use fresh samples within 60 seconds of receipt. GPIO wake or a shorter sleep interval can help during calibration.

See the [sensor contract](../../contracts/sensor-edge.md) and the [OpenThread CLI reference](https://openthread.io/reference/cli/commands#ipaddr_mleid).
