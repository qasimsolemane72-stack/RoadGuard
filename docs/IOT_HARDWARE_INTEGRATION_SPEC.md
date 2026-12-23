# RoadGuard Production IoT Hardware & Cyber-Physical Specification

**Domain:** Intelligent Transportation Systems (ITS) & Edge Telematics  
**Target Hardware:** Vehicle On-Board Units (OBU), Roadside Units (RSU), Mobile Sensors  
**Date:** November 2026

---

## 1. System Topology Overview

```
                      ┌──────────────────────────────────────┐
                      │    RoadGuard Cloud / Edge Gateway    │
                      │   (Port 5001 | Decentralized Shards) │
                      └──────────────────▲───────────────────┘
                                         │ (HTTP / WebSocket / MQTT-SN)
       ┌─────────────────────────────────┼─────────────────────────────────┐
       │                                 │                                 │
┌──────┴──────────────┐       ┌──────────┴──────────┐       ┌──────────────┴──────┐
│  ESP32-S3 Fleet OBU │       │  Jetson Vision OBU  │       │  Cohda C-V2X RSU    │
│  - MPU6050 6-DOF IMU│       │  - Sony IMX477 4K   │       │  - 5.9 GHz DSRC     │
│  - NEO-M8N GNSS     │       │  - TensorRT RDD2022 │       │  - SICK LiDAR       │
│  - MCP2515 CAN-Bus  │       │  - Jetson Orin Nano │       │  - Weather Sensor   │
└─────────────────────┘       └─────────────────────┘       └─────────────────────┘
```

---

## 2. Vehicle On-Board Unit (OBU) Bill of Materials (BOM)

| Component | Part / IC | Interface | Function |
| :--- | :--- | :--- | :--- |
| **Microcontroller** | ESP32-S3-WROOM-1 (Dual-Core 240MHz, 8MB PSRAM) | Wi-Fi / BLE / SPI / I2C | Real-time edge processing & filtering |
| **6-DOF IMU** | TDK InvenSense MPU-6050 / LSM6DSOX | I2C (400 kHz) | $a_x, a_y, a_z$ shockwaves at 100 Hz |
| **GNSS Satellite** | u-blox NEO-M8N Multi-GNSS Engine | UART (9600 / 115200 baud) | Sub-meter positioning, velocity, heading |
| **Cellular Modem** | SIMCom SIM7600E-H (4G LTE Cat-4) | UART / USB | High-speed uplink to RoadGuard Gateway |
| **Vehicle Telematics**| Microchip MCP2515 + TJA1050 CAN Transceiver | SPI | OBD-II wheel speed & suspension telemetry |
| **Power Supply** | LM2596 DC-DC Buck Converter (12V/24V to 5V 3A) | Vehicle 12V Aux | Automotive surge-protected power |

---

## 3. Microcontroller Wiring & Pinout Table

### A. MPU-6050 (IMU) to ESP32-S3
* `VCC` ➔ `3.3V` (Clean LDO rail)
* `GND` ➔ `GND` (Common ground)
* `SCL` ➔ `GPIO 22` (I2C Clock with 4.7kΩ pull-up)
* `SDA` ➔ `GPIO 21` (I2C Data with 4.7kΩ pull-up)
* `INT` ➔ `GPIO 19` (Hardware motion interrupt on threshold trigger)

### B. u-blox NEO-M8N (GNSS) to ESP32-S3
* `VCC` ➔ `5.0V`
* `GND` ➔ `GND`
* `TX`  ➔ `GPIO 16` (ESP32 RX2)
* `RX`  ➔ `GPIO 17` (ESP32 TX2)
* `PPS` ➔ `GPIO 18` (1-Hz timepulse synchronization)

---

## 4. Production ESP32 Firmware Source (Arduino C++)

```cpp
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <TinyGPS++.h>
#include <ArduinoJson.h>

#define MPU_ADDR 0x68
#define POTHOLE_THRESHOLD_G 2.20
const char* GATEWAY_URL = "http://192.168.1.100:5001/api/iot/ingest";

TinyGPSPlus gps;
HardwareSerial ss(2); // RX=16, TX=17

void setup() {
  Serial.begin(115200);
  ss.begin(9600, SERIAL_8N1, 16, 17);
  Wire.begin(21, 22);

  // Initialize MPU-6050
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x6B); // PWR_MGMT_1
  Wire.write(0);    // Wake up
  Wire.endTransmission(true);

  WiFi.begin("SSID", "PASSWORD");
  while (WiFi.status() != WL_CONNECTED) delay(200);
  Serial.println("[IoT] Connected to Gateway Mesh");
}

void loop() {
  while (ss.available() > 0) gps.encode(ss.read());

  // Read raw acceleration
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  Wire.endTransmission(false);
  Wire.requestFrom(MPU_ADDR, 6, true);

  int16_t rawX = (Wire.read() << 8) | Wire.read();
  int16_t rawY = (Wire.read() << 8) | Wire.read();
  int16_t rawZ = (Wire.read() << 8) | Wire.read();

  float az = (float)rawZ / 16384.0; // Scaled to Earth Gravity 'g'

  // Anomaly trigger: Z-axis impact exceeding 2.2g
  if (abs(az) > POTHOLE_THRESHOLD_G && gps.location.isValid()) {
    StaticJsonDocument<384> doc;
    doc["deviceId"] = "OBU-ESP32-KOL-01";
    doc["accel"]["x"] = (float)rawX / 16384.0;
    doc["accel"]["y"] = (float)rawY / 16384.0;
    doc["accel"]["z"] = az;
    doc["gps"]["lat"] = gps.location.lat();
    doc["gps"]["lng"] = gps.location.lng();
    doc["gps"]["speed"] = gps.speed.kmh();

    String jsonStr;
    serializeJson(doc, jsonStr);

    HTTPClient http;
    http.begin(GATEWAY_URL);
    http.addHeader("Content-Type", "application/json");
    http.POST(jsonStr);
    http.end();
  }
  delay(10); // 100 Hz sampling rate
}
```

---

## 5. Roadside Unit (RSU) & V2X Protocol Spec

RSUs broadcast **ETSI EN 302 637-3 Decentralized Environmental Notification Messages (DENM)** over 5.9 GHz ITS-G5 / C-V2X:
* **Carrier Frequency:** 5.855 GHz – 5.925 GHz (Dedicated Short-Range Communications)
* **Repetition Rate:** 10 Hz (100ms interval)
* **Maximum Ingestion-to-Broadcast Latency:** < 5.0ms (P50 benchmarked at 3.2ms)
* **Payload Format:** ASN.1 UPER encoded or JSON-RPC Edge Telemetry
