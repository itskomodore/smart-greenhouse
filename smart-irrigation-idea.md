# AI-Powered Smart Irrigation and Monitoring System

## 1. Project Overview

An intelligent irrigation system that combines IoT sensors, weather forecasts, and machine learning to monitor environmental conditions, predict soil moisture, and optimize irrigation automatically.

Unlike conventional threshold-based irrigation systems, the proposed system considers both current measurements and future environmental conditions before deciding when and how much to irrigate.

## 2. Objectives

- Reduce unnecessary water consumption.
- Maintain optimal soil moisture for plant growth.
- Predict future irrigation requirements.
- Adapt irrigation strategies to soil and environmental characteristics.
- Detect sensor failures and irrigation abnormalities.
- Maintain safe local operation during network outages.

## 3. Core Features

| Feature | Description |
|---|---|
| Real-time monitoring | Collect soil moisture, temperature, humidity, and water flow measurements. |
| Weather-aware irrigation | Adjust irrigation based on predicted rainfall and environmental conditions. |
| Predictive irrigation | Forecast future soil moisture and determine when irrigation is necessary. |
| Adaptive irrigation | Learn soil drying rates, water retention, and responses to irrigation. |
| Water optimization | Determine the minimum irrigation volume required to maintain target moisture. |
| Anomaly detection | Identify abnormal sensor readings, potential leaks, blocked pipes, and pump failures. |
| Smart scheduling | Automatically create, update, or cancel irrigation schedules. |
| Monitoring dashboard | Display measurements, forecasts, irrigation history, water consumption, and decision explanations. |
| Offline operation | Fall back to local threshold-based control when the backend is unavailable. |

## 4. System Architecture

The system follows a hybrid edge–cloud architecture.

```mermaid
flowchart TD
    S[Environmental and flow sensors] --> E[ESP32 Edge Controller]
    E -->|MQTT telemetry and events| B[Backend]
    W[Weather Forecast API] --> C[Weather Cache]
    B --> D[Sensor State and Historical Database]
    D --> P[Prediction Engine]
    C --> P
    P --> Q[Decision Engine]
    D --> Q
    Q --> J[Irrigation Scheduler]
    J -->|MQTT command| E
    E --> F[Local Safety Controller]
    F --> A[Pump and Valves]
    B --> U[Monitoring Dashboard]
    Q --> U
```

### Edge Controller

- ESP32-based sensor collection and device control.
- Local threshold monitoring and emergency irrigation.
- Pump runtime limits, flow monitoring, and safety interlocks.
- MQTT communication with the backend.
- Offline fallback control and command validation.

### Backend

- Weather API integration and caching.
- Sensor data storage and processing.
- Machine learning inference and model training.
- Irrigation decision-making and scheduling.
- Anomaly detection and notification management.

## 5. Weather API Integration

Use a weather forecast provider such as Open-Meteo to retrieve location-specific hourly forecasts.

Recommended variables:

| Variable | Purpose |
|---|---|
| `temperature_2m` | Estimate environmental drying conditions. |
| `relative_humidity_2m` | Estimate atmospheric moisture. |
| `precipitation_probability` | Assess rainfall uncertainty. |
| `precipitation` | Estimate incoming rainfall volume. |
| `et0_fao_evapotranspiration` | Estimate reference evapotranspiration. |
| `wind_speed_10m` | Account for drying conditions. |
| `shortwave_radiation` | Account for solar exposure. |

API documentation: https://open-meteo.com/en/docs

Fetch and cache forecasts approximately every 30–60 minutes. Use forecast timestamps and reject stale data. Rainfall forecasts must not be treated as guaranteed rainfall, and reference evapotranspiration is not identical to actual crop water consumption.

## 6. AI Prediction Engine

### Soil Moisture Forecasting

Predict soil moisture over the next 6–24 hours using:

- Current and historical soil moisture.
- Temperature and relative humidity.
- Forecast precipitation and evapotranspiration.
- Historical irrigation volumes.
- Time since the previous irrigation cycle.
- Soil and crop characteristics, when available.

A conceptual model is:

$$M_{t+1}=f(M_t,T,H,P,ET_0,W)$$

Where $M$ is soil moisture, $T$ is temperature, $H$ is humidity, $P$ is precipitation, $ET_0$ is reference evapotranspiration, and $W$ is irrigation volume.

Suggested models:

- Linear regression: initial baseline.
- Random Forest or XGBoost: nonlinear moisture prediction.
- Isolation Forest: optional anomaly detection.

Train using time-ordered historical observations and archived forecasts available at the time of prediction. Include measured irrigation volumes and post-irrigation moisture observations. Validate on later, unseen time periods to avoid data leakage.

### Adaptive Learning

Learn how quickly soil loses moisture, how much moisture increases after irrigation, and how environmental conditions affect both processes. Update the model only when enough representative new data is available.

## 7. Decision Engine

The Prediction Engine estimates future conditions. The Decision Engine selects an irrigation action under operational and safety constraints. The AI model does not directly control the pump.

Possible decisions:

- `NO_ACTION`: Soil moisture is sufficient.
- `DEFER_IRRIGATION`: Expected rainfall may satisfy water requirements.
- `SCHEDULE_IRRIGATION`: Irrigation will be needed at a future time.
- `START_IRRIGATION`: Irrigation is currently required.
- `STOP_IRRIGATION`: Target volume, safety limit, or stop condition is reached.
- `EMERGENCY_IRRIGATION`: Critically dry soil requires immediate intervention, subject to safety checks.
- `FAULT`: Unsafe conditions require irrigation to be disabled.

### Optimization Strategy

Evaluate candidate irrigation volumes and start times using predicted moisture trajectories. Select the lowest-water feasible plan that maintains moisture within a configured target range, accounts for forecast uncertainty, and respects hardware limits.

When rainfall is expected, defer irrigation only if soil moisture is unlikely to reach a critical level before rainfall arrives. Reassess the plan if the forecast changes or rain does not occur.

Initially, use deterministic rules; introduce ML predictions once sufficient training data is collected.

## 8. Engine Trigger Mechanism

Use a hybrid event-driven and scheduled architecture.

| Trigger | Proposed frequency or condition | Action |
|---|---|---|
| Scheduled evaluation | Every 15 minutes | Recalculate irrigation requirements. |
| Weather update | Every 30–60 minutes | Refresh forecast and reassess plans if materially changed. |
| Moisture threshold crossing | Event-driven | Reevaluate immediately when soil becomes too dry. |
| Critical moisture | Event-driven | Invoke local safety-checked fallback irrigation. |
| Irrigation due | Scheduled job | Validate and execute the current irrigation plan. |
| Irrigation completed | Event-driven | Record water usage and schedule a post-soak assessment. |
| Anomaly detected | Event-driven | Stop unsafe operation and raise an alert. |
| Manual request | On demand | Reevaluate or execute a safety-checked user command. |
| System startup or recovery | Event-driven | Restore state and reconcile existing plans with device status. |

### Event Processing Flow

1. Receive a scheduled or external event.
2. Identify the affected irrigation zone and event priority.
3. Load the latest sensor readings, forecast, configuration, and current device state.
4. Validate data freshness and check safety constraints.
5. Run moisture prediction if required.
6. Select or revise the irrigation plan.
7. Send a command or schedule a future evaluation.
8. Record the decision, inputs, and explanation.

Routine telemetry updates should refresh the sensor cache without triggering inference every time. Coalesce duplicate events, debounce threshold crossings, and serialize decision execution per irrigation zone. Critical safety events bypass normal evaluation delays.

Scheduled irrigation jobs should be versioned so outdated plans cannot activate the pump after a forecast update or manual cancellation.

## 9. Irrigation State Machine

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> EVALUATING: Evaluation trigger
    EVALUATING --> IDLE: Sufficient moisture
    EVALUATING --> WAITING_RAIN: Rain expected
    EVALUATING --> SCHEDULED: Future irrigation required
    EVALUATING --> IRRIGATING: Irrigation required now
    WAITING_RAIN --> EVALUATING: Forecast or moisture update
    SCHEDULED --> EVALUATING: Schedule due or plan changed
    IRRIGATING --> COOLDOWN: Target volume or normal stop
    COOLDOWN --> EVALUATING: Soak period completed
    IDLE --> FAULT: Unsafe condition
    EVALUATING --> FAULT: Unsafe condition
    WAITING_RAIN --> FAULT: Unsafe condition
    SCHEDULED --> FAULT: Unsafe condition
    IRRIGATING --> FAULT: Unsafe condition
    COOLDOWN --> FAULT: Unsafe condition
    FAULT --> IDLE: Fault resolved and reset
```

The cooldown period allows water to penetrate the soil before the next moisture assessment. Local hardware safety checks remain active regardless of backend state.

## 10. MQTT Communication

| Topic | Purpose |
|---|---|
| `farm/{zoneId}/telemetry` | Periodic sensor measurements. |
| `farm/{zoneId}/event` | Threshold crossings and device events. |
| `farm/{zoneId}/command` | Irrigation commands. |
| `farm/{zoneId}/status` | Current device state and command acknowledgement. |
| `farm/{zoneId}/alert` | Faults and abnormal conditions. |

Commands should include a unique command ID, expiration time, target volume or bounded runtime, and plan version. The controller must reject expired commands, handle duplicates safely, and acknowledge execution results. Do not retain pump-start commands in the MQTT broker.

## 11. Safety and Reliability

- Stop the pump when maximum runtime or water volume is reached.
- Detect dry running, abnormal flow, and low reservoir levels when appropriate sensors are installed.
- Use hysteresis and a cooldown interval to avoid rapid pump switching.
- Reject invalid, stale, or implausible sensor measurements.
- Use conservative local control when weather data or backend connectivity is unavailable.
- Prioritize physical safety interlocks over AI predictions and manual commands.
- Default the pump to OFF after an unexpected restart until safe operation is confirmed.

## 12. Proposed Hardware and Software

| Component | Proposed technology |
|---|---|
| Microcontroller | ESP32 |
| Soil moisture sensor | Capacitive soil moisture sensor |
| Environmental sensor | Temperature and humidity sensor |
| Water measurement | Flow sensor |
| Actuator | Water pump or solenoid valve with suitable driver |
| Communication | MQTT over Wi-Fi |
| Weather provider | Open-Meteo |
| Backend | Python or equivalent backend runtime |
| Machine learning | scikit-learn or XGBoost |
| Storage | Time-series database or relational database |
| Frontend | Web-based monitoring dashboard |

## 13. Implementation Roadmap

1. Build sensor collection, calibration, pump control, and local safety mechanisms.
2. Integrate MQTT, backend storage, and monitoring dashboard.
3. Integrate weather forecasts and implement rule-based weather-aware irrigation.
4. Implement the event-driven Decision Engine and scheduling state machine.
5. Collect historical measurements and train a soil moisture prediction model.
6. Integrate predictive irrigation, adaptive learning, and anomaly detection.
7. Evaluate performance against conventional irrigation methods.

## 14. Evaluation

Compare three control strategies under comparable soil, crop, and environmental conditions:

1. Fixed-schedule irrigation.
2. Sensor threshold-based irrigation.
3. Weather-aware predictive irrigation using machine learning.

Evaluation metrics:

- Total water consumption (litres).
- Water savings relative to baseline strategies.
- Percentage of time soil moisture remains within the target range.
- Duration and severity of critically low soil moisture.
- Soil moisture prediction error (MAE and RMSE).
- Unnecessary irrigation events before rainfall.
- Decision latency and offline reliability.
- Anomaly detection precision and recall, if labelled test cases are available.

## 15. Expected Outcome

A functional smart irrigation prototype capable of combining real-time measurements, weather forecasts, and historical data to make adaptive irrigation decisions while maintaining reliable and safe local control.

The proposed architecture, timings, hardware choices, and model selection are initial design assumptions, not validated experimental results. Moisture thresholds, irrigation volumes, forecast horizons, and retraining frequency must be calibrated through experiments. Weather-aware rules alone are not machine learning; the AI contribution should be demonstrated through trained prediction or anomaly detection models and comparative evaluation.
