#include <esp_task_wdt.h>
#include <math.h>
#include <WiFi.h>

#include "board_config.h"
#include "rover_controller.h"
#include "secrets.h"

namespace {
bool hasDriveActivity(float forward, float turn) {
  return fabsf(forward) > board::DRIVE_ACTIVITY_THRESHOLD ||
         fabsf(turn) > board::DRIVE_ACTIVITY_THRESHOLD;
}
}

RoverController* RoverController::instance_ = nullptr;

namespace {

bool parseFloat(const String& value, float& output) {
  if (value.isEmpty()) return false;
  char* end = nullptr;
  const float parsed = strtof(value.c_str(), &end);
  if (end == value.c_str() || *end != '\0' || !isfinite(parsed)) return false;
  output = parsed;
  return true;
}

bool parseUnsigned(const String& value, uint32_t& output) {
  if (value.isEmpty()) return false;
  char* end = nullptr;
  const unsigned long parsed = strtoul(value.c_str(), &end, 10);
  if (end == value.c_str() || *end != '\0' || parsed > UINT32_MAX) return false;
  output = static_cast<uint32_t>(parsed);
  return true;
}

}  // namespace

void RoverController::begin() {
  instance_ = this;
  Serial.begin(115200);
  delay(500);  // let serial settle

  Serial.println();
  Serial.println("========================================");
  Serial.println("   RoverX — BOOT");
  Serial.printf("   Compiled: %s %s\n", __DATE__, __TIME__);
  Serial.println("========================================");

  Serial.println("[DRIVE] Initializing motors...");
  drive_.begin();
  drive_.stop();
  Serial.printf("[DRIVE] Configured: %s\n", drive_.isConfigured() ? "YES" : "NO (pins not set)");

  Serial.println("[GPS] Initializing GPS module...");
  gps_.begin();
  Serial.println("[GPS] Serial2 started");

  Serial.println("[SENSORS] Initializing DHT11, MQ-2, Battery ADC...");
  pinMode(board::DHT_PIN, INPUT_PULLUP);
  dht_.begin();
  pinMode(board::MQ2_PIN, INPUT);
  pinMode(board::BATTERY_ADC_PIN, INPUT);
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  Serial.println("[MQTT] Initializing split MQTT links...");
  MqttLink::beginNetwork();

  const String topicBase = String("rover/") + board::ROVER_ID;
  const String roverId = String("rover_") + board::ROVER_ID;

  MqttEndpoint telemetry;
  telemetry.host = secrets::MQTT_TELEMETRY_HOST;
  telemetry.port = secrets::MQTT_TELEMETRY_PORT;
  telemetry.user = secrets::MQTT_TELEMETRY_USER;
  telemetry.pass = secrets::MQTT_TELEMETRY_PASS;
  telemetry.clientId = roverId + "_telemetry";
  telemetry.topic = topicBase + "/telemetry";
  telemetry.publish = true;
  telemetry.subscribe = false;  // telemetry broker must never drive the rover
  telemetry.availabilityTopic = topicBase + "/availability";
  telemetryLink_.begin(telemetry);

  MqttEndpoint command;
  command.host = secrets::MQTT_COMMAND_HOST;
  command.port = secrets::MQTT_COMMAND_PORT;
  command.user = secrets::MQTT_COMMAND_USER;
  command.pass = secrets::MQTT_COMMAND_PASS;
  command.clientId = roverId + "_command";
  command.topic = topicBase + "/command";
  command.publish = false;  // command broker must never publish telemetry
  command.subscribe = true;
  commandLink_.begin(command, handleMqtt);

  Serial.println("[WDT] Setting watchdog timer to 10s...");
  esp_task_wdt_init(10, true);  // reset the board if the loop ever hangs
  esp_task_wdt_add(nullptr);

  safetyState_ = SafetyState::DISARMED;
  lastCommandMs_ = millis();

  pinMode(0, INPUT_PULLUP);  // BOOT button on GPIO 0

  Serial.println("[BLE] Initializing BLE...");
  ble_.begin(handleFrame, handleConnection);

  const char* readyMsg = drive_.isConfigured() ? "READY" : "MOTOR_PINS_UNSET";
  Serial.printf("[ROVER] Initial state: %s\n", readyMsg);
  Serial.println("================================================================================");
  Serial.println(">>> 🔴 BLE ATTACK & INTERACTION MONITOR ACTIVE (TELEMETRY LOGS MUTED) 🔴 <<<");
  Serial.printf ("    Device Name  : %s\n", board::BLE_DEVICE_NAME);
  Serial.printf ("    Command UUID : %s\n", board::BLE_COMMAND_UUID);
  Serial.printf ("    Status UUID  : %s\n", board::BLE_STATUS_UUID);
  Serial.println("    Waiting for incoming BLE Central connection and GATT writes...");
  Serial.println("================================================================================");
  report(readyMsg);
}

void RoverController::update() {
  const uint32_t now = millis();
  esp_task_wdt_reset();

  // --- Check BOOT button (GPIO 0) to toggle BLE-only logging vs Telemetry logging ---
  static bool lastButtonState = HIGH;
  static uint32_t lastDebounceMs = 0;
  const bool rawButton = digitalRead(0);
  if (rawButton != lastButtonState) {
    lastDebounceMs = now;
    lastButtonState = rawButton;
  }
  if ((now - lastDebounceMs) > 50) {
    if (rawButton == LOW && !buttonPressedHandled_) {
      buttonPressedHandled_ = true;
      bleLogOnly_ = !bleLogOnly_;
      Serial.println();
      Serial.println("************************************************************");
      if (bleLogOnly_) {
        Serial.println(">>> [LOGGING MODE] BOOT BUTTON: LOGGING BLE INTERACTIONS ONLY <<<");
        Serial.println(">>> (Telemetry serial output SILENCED. Listening for BLE...)");
      } else {
        Serial.println(">>> [LOGGING MODE] BOOT BUTTON: NORMAL TELEMETRY LOGGING <<<");
        Serial.println(">>> (Telemetry serial stream RESUMED)");
      }
      Serial.println("************************************************************");
      Serial.println();
    } else if (rawButton == HIGH) {
      buttonPressedHandled_ = false;
    }
  }

  gps_.update();

  // Motion physics on the ESP32: reflects actual commanded drive
  const float dt = (lastSpeedUpdateMs_ == 0) ? 0.05f : (now - lastSpeedUpdateMs_) / 1000.0f;
  lastSpeedUpdateMs_ = now;
  if (safetyState_ == SafetyState::MANUAL) {
    if (gps_.hasFix(now) && gps_.speedMps() > 0.1f) {
      currentSpeed_ = gps_.speedMps();
      currentHeading_ = gps_.courseDeg();
    } else {
      currentSpeed_ = currentForward_ * 1.5f; // 1.5 m/s max nominal speed
      currentHeading_ = fmodf(currentHeading_ + currentTurn_ * 60.0f * dt + 360.0f, 360.0f);
    }
  } else {
    currentSpeed_ = 0.0f;
    currentForward_ = 0.0f;
    currentTurn_ = 0.0f;
  }

  if (safetyState_ == SafetyState::MANUAL) {
    const bool driveActive = hasDriveActivity(currentForward_, currentTurn_);
    if (driveActive &&
        static_cast<uint32_t>(now - lastCommandMs_) > board::COMMAND_TIMEOUT_MS) {
      Serial.printf("[SAFETY] Active drive command timeout! No command for >%dms — SAFE_STOP\n",
                    board::COMMAND_TIMEOUT_MS);
      forceStop(SafetyState::SAFE_STOP, "COMMAND_TIMEOUT");
    } else if (!driveActive &&
               static_cast<uint32_t>(now - lastDriveActivityMs_) >
                   board::IDLE_DISARM_TIMEOUT_MS) {
      Serial.printf("[SAFETY] Neutral manual session idle for >%dms — DISARMED\n",
                    board::IDLE_DISARM_TIMEOUT_MS);
      forceStop(SafetyState::DISARMED, "IDLE_TIMEOUT");
    }
  }
  // Never reconnect either MQTT link (blocking TLS) while driving.
  commandLink_.update(safetyState_ != SafetyState::MANUAL);
  telemetryLink_.update(safetyState_ != SafetyState::MANUAL);
  const bool bleOk = ble_.connected() && ble_.authorized();
  // Only a control link may keep the drive alive. A telemetry-only link cannot.
  if (!bleOk && !commandLink_.connected()) {
    drive_.stop();  // no control link at all
  }
  if (static_cast<uint32_t>(now - lastTelemetryMs_) >= board::TELEMETRY_PERIOD_MS) {
    lastTelemetryMs_ = now;
    sendTelemetry(now);
  }
  delay(2);
}

void RoverController::sendTelemetry(uint32_t nowMs) {
  const bool hasFix = gps_.hasFix(nowMs);
  const String validity = hasFix ? "available" : "unavailable";

  String msg = "STATE=" + String(safetyStateName(safetyState_));
  msg += ";FW=" + String(board::FIRMWARE_VERSION);
  msg += ";VALID=" + String(hasFix ? 1 : 0);
  msg += ";EVENT=" + lastEvent_;
  msg += ";SEQ=" + String(lastSequence_);

  // --- GPS ---
  msg += ";SENSOR_DATA=" + validity;
  msg += ";GPS_VALIDITY=" + validity;
  if (hasFix) {
    msg += ";GPS=" + String(gps_.lat(), 6) + "," + String(gps_.lng(), 6);
    msg += ";GPS_FIX=1";
    msg += ";GPS_ACC=" + String(gps_.hdop(), 2);
    msg += ";HEADING=" + String(gps_.courseDeg(), 0);
    msg += ";HEADING_VALIDITY=available";
    msg += ";SPEED=" + String(gps_.speedMps(), 1);
    msg += ";SATS=" + String(gps_.satellites());
    msg += ";AGE_MS=" + String(gps_.ageMs(nowMs));
  } else {
    // No fix: do not imply a fresh position with AGE_MS=0.
    msg += ";GPS=unavailable;GPS_FIX=0;GPS_ACC=unavailable";
    msg += ";HEADING=" + String((int)currentHeading_);
    msg += ";HEADING_VALIDITY=simulated";
    msg += ";SPEED=" + String(fabs(currentSpeed_), 2);
    msg += ";SATS=" + String(gps_.satellites());
    msg += ";AGE_MS=unavailable";
  }
  msg += ";CMD_F=" + String(currentForward_, 2);
  msg += ";CMD_T=" + String(currentTurn_, 2);

  // --- Battery: only report numbers when the divider is actually wired. ---
  const int batRaw = analogRead(board::BATTERY_ADC_PIN);
  if (batRaw > 400) {
    const float batV = (batRaw / 4095.0f) * 3.3f * 5.0f;
    const float batPct = constrain((batV - 10.5f) / (12.6f - 10.5f) * 100.0f, 0.0f, 100.0f);
    msg += ";BATTERY=" + String((int)batPct);
    msg += ";BATTERY_V=" + String(batV, 1);
    msg += ";BATTERY_VALIDITY=available";
  } else {
    msg += ";BATTERY=unavailable;BATTERY_V=unavailable;BATTERY_VALIDITY=unavailable";
  }
  msg += ";BATTERY_A=unavailable;BATTERY_CAP=unavailable";

  // --- IMU: no calibrated IMU is fitted, so do not publish 0.0 as a reading. ---
  msg += ";IMU_VALIDITY=unavailable;PITCH=unavailable;ROLL=unavailable";

  // --- Real DHT11 Temperature & Humidity (GPIO 4, sampled every 2.5s) ---
  static uint32_t lastDhtReadMs = 0;
  static float lastValidTemp = NAN;
  static float lastValidHum = NAN;

  if (nowMs - lastDhtReadMs >= 2500 || isnan(lastValidTemp)) {
    lastDhtReadMs = nowMs;
    float t = dht_.readTemperature(false, true);  // force read
    float h = dht_.readHumidity(true);
    if (!isnan(t) && !isnan(h) && t >= -20.0f && t <= 70.0f) {
      lastValidTemp = t;
      lastValidHum = h;
    }
  }

  if (!isnan(lastValidTemp) && !isnan(lastValidHum)) {
    msg += ";ENV_VALIDITY=available";
    msg += ";TEMP=" + String(lastValidTemp, 1);
    msg += ";HUMIDITY=" + String((int)lastValidHum);
  } else {
    msg += ";ENV_VALIDITY=unavailable;TEMP=unavailable;HUMIDITY=unavailable";
  }

  // --- Real MQ-2 Gas & Smoke Sensor (GPIO 35, ADC1) ---
  int mq2Raw = analogRead(board::MQ2_PIN);
  msg += ";GAS=" + String(mq2Raw);
  if (mq2Raw > 2200) {
    msg += ";GAS_STATUS=DANGER;GAS_ALERT=1";
    Serial.printf("[SENSOR] ALERT: High gas/smoke! ADC=%d\n", mq2Raw);
  } else if (mq2Raw > 900) {
    msg += ";GAS_STATUS=WARN;GAS_ALERT=0";
  } else {
    msg += ";GAS_STATUS=CLEAN;GAS_ALERT=0";
  }

  // --- Not instrumented in Phase 1: say so explicitly. ---
  msg += ";PRESSURE=unavailable;PRESSURE_VALIDITY=unavailable";
  msg += ";WIND=unavailable;WIND_VALIDITY=unavailable";
  msg += ";ENC_L=unavailable;ENC_R=unavailable;MOTOR=unavailable";
  msg += ";CAMERA=not configured;CAMERA_VALIDITY=unavailable";
  msg += ";STORAGE=unavailable;STORAGE_VALIDITY=unavailable";
  msg += ";CAM_RES=N/A;LAST_CAPTURE=unavailable";

  if (WiFi.status() == WL_CONNECTED) {
    msg += ";RSSI=" + String(WiFi.RSSI());
  } else {
    msg += ";RSSI=unavailable";
  }

  // --- Uptime ---
  msg += ";UPTIME_S=" + String(nowMs / 1000);

  // Print 1-second snapshot to Serial (preventing UART saturation) while publishing 10Hz to MQTT:
  static uint32_t lastSerialLogMs = 0;
  if (nowMs - lastSerialLogMs >= 1000) {
    lastSerialLogMs = nowMs;
    Serial.printf("[TELEM] >> %s\n", msg.c_str());
  }
  send(msg);
}

void RoverController::send(const String& message) {
  // Telemetry is publish-only and goes to the telemetry broker. The command
  // broker has no publish rights and is never used for telemetry.
  telemetryLink_.publish(message);
}

void RoverController::handleMqtt(const String& payload) {
  if (instance_ != nullptr) instance_->acceptFrame(payload, millis());
}

bool RoverController::acceptFrame(const String& rawFrame, uint32_t nowMs, const char* source, const char* senderMac) {
  const bool isBle = (source != nullptr && strcmp(source, "BLE") == 0);
  const char* src = source ? source : "MQTT";
  Serial.printf("[%s CMD] Frame received (%d bytes): %s%s%s\n",
                src, rawFrame.length(), rawFrame.c_str(),
                senderMac ? " | From: " : "", senderMac ? senderMac : "");

  if (rawFrame.length() == 0 || rawFrame.length() > board::BLE_MAX_FRAME_LENGTH) {
    Serial.printf("[%s SECURITY REJECT] REJECT_LENGTH: len=%d max=%d\n", source ? source : "CMD", rawFrame.length(), board::BLE_MAX_FRAME_LENGTH);
    forceStop(SafetyState::SAFE_STOP, "REJECT_LENGTH");
    return false;
  }

  String frame = rawFrame;
  frame.trim();
  if (frame.startsWith("WIFI,")) {
    // Network credential initialization: WIFI,<ssid>,<password>. Handled before
    // the command parser so it never consumes a drive-command sequence number.
    return handleWifiFrame(frame, nowMs);
  }
  if (!frame.startsWith("CMD,")) {
    Serial.printf("[%s SECURITY REJECT] REJECT_FORMAT: missing 'CMD,' prefix (Frame: %s)\n", source ? source : "CMD", frame.c_str());
    forceStop(SafetyState::SAFE_STOP, "REJECT_FORMAT");
    return false;
  }

  String fields[6];
  uint8_t fieldCount = 0;
  int start = 4;
  while (start <= frame.length() && fieldCount < 6) {
    const int separator = frame.indexOf(',', start);
    const int end = separator < 0 ? frame.length() : separator;
    fields[fieldCount++] = frame.substring(start, end);
    start = end + 1;
  }
  if (fieldCount != 6 || start <= frame.length()) {
    Serial.printf("[%s SECURITY REJECT] REJECT_FORMAT: got %d fields, need 6\n", source ? source : "CMD", fieldCount);
    forceStop(SafetyState::SAFE_STOP, "REJECT_FORMAT");
    return false;
  }

  uint32_t version = 0;
  uint32_t sequence = 0;
  uint32_t arm = 0;
  uint32_t stop = 0;
  float forward = 0.0F;
  float turn = 0.0F;
  if (!parseUnsigned(fields[0], version) || version != 1 ||
      !parseUnsigned(fields[1], sequence) || !parseUnsigned(fields[2], arm) ||
      !parseFloat(fields[3], forward) || !parseFloat(fields[4], turn) ||
      !parseUnsigned(fields[5], stop) || arm > 1 || stop > 1 ||
      forward < -1.0F || forward > 1.0F || turn < -1.0F || turn > 1.0F) {
    Serial.printf("[%s SECURITY REJECT] REJECT_VALUE: invalid field values\n", source ? source : "CMD");
    forceStop(SafetyState::SAFE_STOP, "REJECT_VALUE");
    return false;
  }

  if (isBle || !bleLogOnly_) {
    Serial.printf("[%s CMD PARSED] v=%d seq=%d arm=%d fwd=%.2f turn=%.2f stop=%d\n",
                  source ? source : "CMD", version, sequence, arm, forward, turn, stop);
  }

  // A one-time UINT32_MAX frame would otherwise block every later command,
  // including STOP. Allow exactly one STOP/sequence-0 frame to roll the session
  // over; it still forces DISARMED and never engages the motors.
  const bool rolloverRecovery =
      hasSequence_ && lastSequence_ == 0xFFFFFFFFu && sequence == 0u && stop == 1u;
  if (rolloverRecovery) {
    Serial.println("[SAFETY] Sequence rollover recovery via STOP accepted");
    hasSequence_ = false;
    lastSequence_ = 0;
  }

  if (hasSequence_ && sequence <= lastSequence_) {
    Serial.println("********************************************************************************");
    Serial.printf("[%s SECURITY ALERT] ⚠️ REPLAY ATTACK / REJECT_SEQUENCE DETECTED!\n", source ? source : "CMD");
    Serial.printf("  ├── Injected Sequence Number : %d\n", sequence);
    Serial.printf("  ├── Last Accepted Sequence   : %d\n", lastSequence_);
    Serial.printf("  └── Defense Verdict          : BLOCKED! Replayed frame rejected.\n");
    Serial.println("********************************************************************************");
    forceStop(SafetyState::SAFE_STOP, "REJECT_SEQUENCE");
    return false;
  }
  const bool wasManual = safetyState_ == SafetyState::MANUAL;
  hasSequence_ = true;
  lastSequence_ = sequence;
  lastCommandMs_ = nowMs;

  if (stop == 1 || arm == 0) {
    Serial.printf("[%s CMD] %s command executed\n", source ? source : "CMD", stop == 1 ? "STOP" : "DISARM");
    forceStop(SafetyState::DISARMED, stop == 1 ? "STOP" : "DISARM");
    return true;
  }
  if (faultLatched_ || !drive_.isConfigured()) {
    Serial.printf("[%s CMD] DRIVE_UNAVAILABLE — fault latched or pins unset\n", source ? source : "CMD");
    forceStop(SafetyState::FAULT, "DRIVE_UNAVAILABLE");
    return false;
  }
  if (!drive_.setAxes(forward, turn)) {
    Serial.printf("[%s CMD] DRIVE_REJECTED — setAxes returned false\n", source ? source : "CMD");
    faultLatched_ = true;
    forceStop(SafetyState::FAULT, "DRIVE_REJECTED");
    return false;
  }

  Serial.println("--------------------------------------------------------------------------------");
  Serial.printf("[%s INJECTION ACCEPTED] ✅ MOTORS ENGAGED! (%s%s)\n",
                source ? source : "CMD",
                senderMac ? "From MAC: " : "", senderMac ? senderMac : "");
  Serial.printf("  ├── Forward Throttle : %.2f\n", forward);
  Serial.printf("  ├── Steering Rate    : %.2f\n", turn);
  Serial.printf("  └── Motor PWM Power  : Left=%.2f  Right=%.2f\n", forward + turn, forward - turn);
  Serial.println("--------------------------------------------------------------------------------");

  currentForward_ = forward;
  currentTurn_ = turn;
  safetyState_ = SafetyState::MANUAL;
  if (!wasManual || hasDriveActivity(forward, turn)) {
    lastDriveActivityMs_ = nowMs;
  }
  report("ACCEPTED");
  return true;
}

bool RoverController::handleWifiFrame(const String& frame, uint32_t nowMs) {
  // Frame format: WIFI,<ssid>,<password>. A second comma is ambiguous and is
  // rejected by the API and dashboard too, so all three sides agree.
  const int separator = frame.indexOf(',', 5);
  if (separator < 0 || frame.indexOf(',', separator + 1) >= 0) {
    Serial.println("[WIFI] REJECT_FORMAT: expected WIFI,<ssid>,<password> with no extra commas");
    forceStop(SafetyState::SAFE_STOP, "WIFI_REJECT");
    return false;
  }
  String ssid = frame.substring(5, separator);
  String password = frame.substring(separator + 1);
  ssid.trim();
  password.trim();
  if (ssid.length() == 0 || password.length() == 0) {
    Serial.printf("[WIFI] REJECT_VALUE: empty ssid='%s' passLen=%d\n", ssid.c_str(), password.length());
    forceStop(SafetyState::SAFE_STOP, "WIFI_REJECT");
    return false;
  }

  // Never accept credential changes while a drive command could be in flight.
  if (safetyState_ == SafetyState::MANUAL || safetyState_ == SafetyState::FAULT) {
    Serial.println("[WIFI] REJECT — credential change refused while drive authority is active");
    forceStop(SafetyState::SAFE_STOP, "WIFI_DURING_CONTROL");
    return false;
  }

  Serial.printf("[WIFI] Init command: SSID='%s' PASS_LEN=%d\n", ssid.c_str(), password.length());
  MqttLink::saveNetworkCredentials(ssid, password);
  MqttLink::restartNetwork();
  // The radio is rejoining a network we just changed: drop motion authority
  // until the operator explicitly arms again on the new link.
  forceStop(SafetyState::DISARMED, "WIFI_UPDATED");
  return true;
}

void RoverController::onConnection(bool connected, bool authorized, uint32_t nowMs) {
  if (!connected || !authorized) {
    Serial.printf("[ROVER] Connection lost/rejected — connected=%d authorized=%d → SAFE_STOP\n", connected, authorized);
    forceStop(SafetyState::SAFE_STOP, connected ? "UNAUTHORIZED" : "DISCONNECT");
    return;
  }
  Serial.println("[ROVER] Authorized BLE connection — state=DISARMED, waiting for ARM command");
  safetyState_ = SafetyState::DISARMED;
  lastCommandMs_ = nowMs;
  report("CONNECTED_REARM_REQUIRED");
}

void RoverController::report(const String& event) {
  lastEvent_ = event;
  send("STATE=" + String(safetyStateName(safetyState_)) + ";EVENT=" + event +
       ";SEQ=" + String(lastSequence_));
}

void RoverController::forceStop(SafetyState newState, const String& event) {
  drive_.stop();
  currentForward_ = 0.0f;
  currentTurn_ = 0.0f;
  currentSpeed_ = 0.0f;
  safetyState_ = newState;
  report(event);
}

bool RoverController::handleFrame(const String& frame, uint32_t nowMs, const char* senderMac) {
  return instance_ != nullptr && instance_->acceptFrame(frame, nowMs, "BLE", senderMac);
}

void RoverController::handleConnection(bool connected, bool authorized, uint32_t nowMs) {
  if (instance_ != nullptr) instance_->onConnection(connected, authorized, nowMs);
}
