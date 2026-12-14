// ============================================================================
//  T-Beam v1.1  -  LoRaWAN GPS vs. TDoA comparison tracker (ChirpStack)
//
//  Uplink   (fPort UPLINK_FPORT,   13 bytes, big-endian):
//    [0]     flags      bit0 = GPS fix valid
//    [1..4]  lat        int32, degrees * 1e7
//    [5..8]  lon        int32, degrees * 1e7
//    [9..10] alt        uint16, metres above MSL (0..65535; below MSL sent as 0)
//    [11]    hdop       uint8, HDOP * 10 (255 = unknown)
//    [12]    sats       uint8, satellites in use
//
//  Uplink timing: max(UPLINK_INTERVAL_S, duty-cycle cooldown) + random 0..UPLINK_JITTER_S.
//
//  Downlink (fPort DOWNLINK_FPORT, 12..15 bytes, big-endian, only if TDOA_ENABLED):
//    [0..3]  ref_fcnt   uint32, FCnt of the uplink this position was solved for
//    [4..7]  lat        int32, degrees * 1e7
//    [8..11] lon        int32, degrees * 1e7
//    [12..13] accuracy  uint16, metres (optional, 0xFFFF = unknown)
//    [14]    gateways   uint8, gateways used in the solve (optional)
//
//  Class A: a downlink can only arrive right after an uplink, so the TDoA
//  result for uplink N normally arrives in the RX window of uplink N+1.
//  ref_fcnt lets the device compare it against the GPS fix it actually sent
//  in uplink N (kept in a small ring buffer), not the current one.
//
//  GPS: dynamic model set from GPS_DYN_MODEL at boot (airborne for balloons).
//
//  Buttons: IO38 short press  -> send uplink now (duty cycle permitting)
//           IO38 hold >= 1 s  -> wake display for 10 s (when DISPLAY_ENABLED 0)
//           (with DISPLAY_ENABLED 0 the display is also on for 30 s after boot)
//           IO38 held at boot -> discard saved session (forces a new join)
// ============================================================================
#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>
#include <Preferences.h>
#include <math.h>
#include <RadioLib.h>
#include <TinyGPSPlus.h>
#include <U8g2lib.h>
#include <XPowersLib.h>
#include "../include/config.h"

// The temporary GPS signal diagnostic shows its results on screen, so it keeps the display on.
#define DISPLAY_ON (DISPLAY_ENABLED || GPS_SNR_DIAG)

// ---------------------------------------------------------------- pin map ----
static constexpr int PIN_SDA        = 21;
static constexpr int PIN_SCL        = 22;
static constexpr int PIN_GPS_RX     = 34;  // ESP32 RX <- NEO-6M TX
static constexpr int PIN_GPS_TX     = 12;  // ESP32 TX -> NEO-6M RX
static constexpr int PIN_LORA_SCK   = 5;
static constexpr int PIN_LORA_MISO  = 19;
static constexpr int PIN_LORA_MOSI  = 27;
static constexpr int PIN_LORA_CS    = 18;
static constexpr int PIN_LORA_RST   = 23;
static constexpr int PIN_LORA_DIO0  = 26;
static constexpr int PIN_LORA_DIO1  = 33;
static constexpr int PIN_BUTTON     = 38;  // user button, active low

// ---------------------------------------------------------------- objects ----
SX1276       radio = new Module(PIN_LORA_CS, PIN_LORA_DIO0, PIN_LORA_RST, PIN_LORA_DIO1);
LoRaWANNode  node(&radio, &LORAWAN_REGION, LORAWAN_SUBBAND);
TinyGPSPlus  gps;
TinyGPSCustom gsvInView(gps, "GPGSV", 3);   // satellites in view (field 3 of $GPGSV)
XPowersLibInterface* pmu = nullptr;   // AXP192 (T-Beam v1.0/1.1) or AXP2101 (v1.2)
Preferences  store;
#if OLED_SH1106
  U8G2_SH1106_128X64_NONAME_F_HW_I2C  oled(U8G2_R0, U8X8_PIN_NONE, PIN_SCL, PIN_SDA);
#else
  U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE, PIN_SCL, PIN_SDA);
#endif

static uint64_t joinEUI  = LORAWAN_JOIN_EUI;
static uint64_t devEUI   = LORAWAN_DEV_EUI;
static uint8_t  appKey[] = { LORAWAN_APP_KEY };
static uint8_t  nwkKey[] = { LORAWAN_NWK_KEY };

// ------------------------------------------------------------------ state ----
struct Fix {
  bool    valid = false;
  double  lat = 0, lon = 0;
  float   alt = 0, hdop = 99.9f;
  uint8_t sats = 0;
};

struct SentFix {            // what we transmitted in a given uplink
  bool     used = false;
  uint32_t fCnt = 0;
  Fix      fix;
};

struct TdoaResult {
  bool     valid = false;
  uint32_t refFCnt = 0;
  double   lat = 0, lon = 0;
  uint16_t accuracy = 0xFFFF;
  uint8_t  gateways = 0;
  uint32_t rxAt = 0;        // millis() when received
  bool     haveErr = false; // a matching GPS fix was found
  double   errM = 0;        // distance GPS fix <-> TDoA solution
};

static constexpr size_t HISTORY_LEN = 16;
static SentFix    history[HISTORY_LEN];
static size_t     historyHead = 0;
static TdoaResult tdoa;

static bool     joined        = false;
static uint32_t nextJoinAt    = 0;
static uint32_t joinBackoffS  = 15;
static uint32_t nextUplinkAt  = 0;
static uint32_t lastDrawAt    = 0;
static uint32_t displayWakeUntil = 0;  // != 0 while woken by a button hold
static bool     anyUplink     = false;
static uint32_t lastUpFCnt    = 0;
static float    lastDownRssi  = NAN;
static char     statusMsg[24] = "Booting";
static uint32_t statusUntil   = 0;   // transient message expiry (0 = sticky)

static const uint8_t drSweep[] = { DR_SWEEP_LIST };
static size_t  drIdx     = 0;
static uint8_t currentDr = UPLINK_DATARATE;

// ---------------------------------------------------------------- helpers ----
static inline bool timeReached(uint32_t t) { return (int32_t)(millis() - t) >= 0; }

static void putBE16(uint8_t* p, uint16_t v) { p[0] = v >> 8; p[1] = v; }
static void putBE32(uint8_t* p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
static uint16_t getBE16(const uint8_t* p) { return (uint16_t)p[0] << 8 | p[1]; }
static uint32_t getBE32(const uint8_t* p) {
  return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3];
}

static double haversineM(double lat1, double lon1, double lat2, double lon2) {
  const double R = 6371000.0, d2r = M_PI / 180.0;
  double dLat = (lat2 - lat1) * d2r, dLon = (lon2 - lon1) * d2r;
  double a = sin(dLat / 2) * sin(dLat / 2) +
             cos(lat1 * d2r) * cos(lat2 * d2r) * sin(dLon / 2) * sin(dLon / 2);
  return 2 * R * atan2(sqrt(a), sqrt(1 - a));
}

static void setStatus(const char* msg, uint32_t holdMs = 0) {
  strlcpy(statusMsg, msg, sizeof(statusMsg));
  statusUntil = holdMs ? millis() + holdMs : 0;
  Serial.printf("[status] %s\n", msg);
}

// ------------------------------------------- GPS signal diagnostics (temp) ----
#if GPS_SNR_DIAG
static TinyGPSCustom gsvMsgNum;                 // $GPGSV field 2: message number
static TinyGPSCustom gsvPrn[4], gsvSnr[4];      // up to 4 satellites per message
static uint8_t  satSnr[33];                     // dB-Hz per GPS PRN 1..32, 0 = not tracked
static uint32_t satSeen[33];                    // millis() of last GSV mention, 0 = never

static void snrBegin() {
  gsvMsgNum.begin(gps, "GPGSV", 2);
  for (int i = 0; i < 4; i++) {
    gsvPrn[i].begin(gps, "GPGSV", 4 + 4 * i);
    gsvSnr[i].begin(gps, "GPGSV", 7 + 4 * i);
  }
}

// Call after every completed NMEA sentence, so no GSV message is skipped.
static void snrCollect() {
  if (!gsvMsgNum.isUpdated()) return;
  int msg = atoi(gsvMsgNum.value());              // value() clears isUpdated
  int inView = atoi(gsvInView.value());
  // TinyGPS keeps old text for fields missing from a short (last) message,
  // so only read the slots this message actually carries.
  int slots = constrain(inView - 4 * (msg - 1), 0, 4);
  for (int i = 0; i < slots; i++) {
    int prn = atoi(gsvPrn[i].value());
    if (prn < 1 || prn > 32) continue;            // GPS only (skip SBAS)
    satSnr[prn]  = (uint8_t)atoi(gsvSnr[i].value());  // empty field -> 0
    satSeen[prn] = millis() | 1;
  }
}

static inline bool satRecent(int prn) {
  return satSeen[prn] && millis() - satSeen[prn] <= 10000;   // else gone from view
}

struct SnrStats { int listed = 0, tracked = 0, strong = 0, best = 0; };

static SnrStats snrStats() {
  SnrStats st;
  for (int prn = 1; prn <= 32; prn++) {
    if (!satRecent(prn)) continue;
    int s = satSnr[prn];
    st.listed++;
    if (s) { st.tracked++; if (s >= 35) st.strong++; if (s > st.best) st.best = s; }
  }
  return st;
}

static uint32_t firstFixAt = 0;   // millis() of the first valid fix since boot, 0 = none yet

static void snrPrint() {
  char buf[256];
  int n = snprintf(buf, sizeof buf, "[snr]");
  for (int prn = 1; prn <= 32; prn++) {
    if (!satRecent(prn) || n >= (int)sizeof buf - 64) continue;
    int s = satSnr[prn];
    n += s ? snprintf(buf + n, sizeof buf - n, " %02d:%d", prn, s)
           : snprintf(buf + n, sizeof buf - n, " %02d:--", prn);
  }
  SnrStats st = snrStats();
  snprintf(buf + n, sizeof buf - n, "  | in view %d, tracked %d, >=35dB %d, best %d",
           st.listed, st.tracked, st.strong, st.best);
  Serial.println(buf);
}
#endif

// -------------------------------------------------------------------- GPS ----
static void pumpGps() {
  while (Serial1.available()) {
    if (gps.encode(Serial1.read())) {   // true = a valid sentence just completed
      #if GPS_SNR_DIAG
        snrCollect();
      #endif
    }
  }
  #if GPS_SNR_DIAG
    if (!firstFixAt && gps.location.isValid()) {
      firstFixAt = millis() | 1;
      Serial.printf("[gps] first fix after %lus\n", (unsigned long)(firstFixAt / 1000));
    }
  #endif
}

static unsigned satsInView() {
  return gsvInView.isValid() ? (unsigned)atoi(gsvInView.value()) : 0;
}

static Fix currentFix() {
  Fix f;
  f.sats = gps.satellites.isValid() ? gps.satellites.value() : 0;
  if (gps.location.isValid() && gps.location.age() < GPS_MAX_FIX_AGE_MS) {
    f.valid = true;
    f.lat   = gps.location.lat();
    f.lon   = gps.location.lng();
    f.alt   = gps.altitude.isValid() ? gps.altitude.meters() : 0;
    f.hdop  = gps.hdop.isValid() ? gps.hdop.hdop() : 99.9f;
  }
  return f;
}

static void rememberFix(uint32_t fCnt, const Fix& f) {
  SentFix& h = history[historyHead];
  h.used = true;
  h.fCnt = fCnt;
  h.fix  = f;
  historyHead = (historyHead + 1) % HISTORY_LEN;
}

static const SentFix* findFix(uint32_t fCnt) {
  for (auto& h : history)
    if (h.used && h.fCnt == fCnt) return &h;
  return nullptr;
}

// ------------------------------------------------------------- GPS config ----
#if GPS_DYN_MODEL < -1 || GPS_DYN_MODEL == 1 || GPS_DYN_MODEL > 8
  #error "GPS_DYN_MODEL must be -1, 0 or 2..8"
#endif

#if GPS_DYN_MODEL >= 0   // UBX helpers only needed when a model is sent
static void ubxSend(uint8_t cls, uint8_t id, const uint8_t* payload, uint16_t len) {
  uint8_t ckA = 0, ckB = 0;   // 8-bit Fletcher over class..payload
  auto put = [&](uint8_t c) { ckA += c; ckB += ckA; Serial1.write(c); };
  Serial1.write(0xB5); Serial1.write(0x62);
  put(cls); put(id); put(len & 0xFF); put(len >> 8);
  for (uint16_t i = 0; i < len; i++) put(payload[i]);
  Serial1.write(ckA); Serial1.write(ckB);
}

// Waits for UBX-ACK-ACK (true) or ACK-NAK / timeout (false) for cls/id.
// Everything read is still fed to TinyGPS, so no NMEA is lost meanwhile.
static bool ubxWaitAck(uint8_t cls, uint8_t id, uint32_t timeoutMs) {
  uint8_t w[8] = {0};         // sliding window: B5 62 05 <01|00> 02 00 cls id
  uint32_t start = millis();
  while (millis() - start < timeoutMs) {
    while (Serial1.available()) {
      uint8_t c = Serial1.read();
      gps.encode(c);
      memmove(w, w + 1, 7);
      w[7] = c;
      if (w[0] == 0xB5 && w[1] == 0x62 && w[2] == 0x05 && w[4] == 0x02 &&
          w[5] == 0x00 && w[6] == cls && w[7] == id)
        return w[3] == 0x01;
    }
    delay(5);
  }
  return false;
}
#endif

// Returns false only if a model was requested and the GPS never confirmed it.
static bool configureGps() {
  #if GPS_DYN_MODEL >= 0
    uint8_t nav5[36] = {0};
    nav5[0] = 0x01;            // mask: apply dynModel only, leave the rest alone
    nav5[2] = GPS_DYN_MODEL;
    for (int attempt = 1; attempt <= 3; attempt++) {   // NEO-6M may still be booting
      ubxSend(0x06, 0x24, nav5, sizeof nav5);
      if (ubxWaitAck(0x06, 0x24, 1000)) {
        Serial.printf("[gps] dynamic model %d set (attempt %d)\n", GPS_DYN_MODEL, attempt);
        return true;
      }
    }
    Serial.printf("[gps] dynamic model %d NOT confirmed - receiver keeps its default\n", GPS_DYN_MODEL);
    return false;
  #else
    return true;
  #endif
}

// ------------------------------------------------------------------ power ----
static bool initPower() {
  // Boards sold as "v1.1" sometimes carry the v1.2 AXP2101 PMU, so probe both.
  auto* axp192 = new XPowersAXP192(Wire, PIN_SDA, PIN_SCL, AXP192_SLAVE_ADDRESS);
  if (axp192->init()) {
    pmu = axp192;
    pmu->setPowerChannelVoltage(XPOWERS_LDO2, 3300);  pmu->enablePowerOutput(XPOWERS_LDO2);   // SX1276
    pmu->setPowerChannelVoltage(XPOWERS_LDO3, 3300);  pmu->enablePowerOutput(XPOWERS_LDO3);   // NEO-6M
    pmu->setPowerChannelVoltage(XPOWERS_DCDC1, 3300); pmu->enablePowerOutput(XPOWERS_DCDC1);  // OLED / 3V3 header

      // DCDC3 = ESP32 core: never touch
    Serial.println("[pmu] AXP192 found");
  } else {
    delete axp192;
    auto* axp2101 = new XPowersAXP2101(Wire, PIN_SDA, PIN_SCL, AXP2101_SLAVE_ADDRESS);
    if (!axp2101->init()) { delete axp2101; return false; }
    pmu = axp2101;
    pmu->setPowerChannelVoltage(XPOWERS_ALDO2, 3300); pmu->enablePowerOutput(XPOWERS_ALDO2);  // SX1276
    pmu->setPowerChannelVoltage(XPOWERS_ALDO3, 3300); pmu->enablePowerOutput(XPOWERS_ALDO3);  // NEO-6M
    // DCDC1 = ESP32 / OLED: never touch
    Serial.println("[pmu] AXP2101 found");
  }
  pmu->enableBattVoltageMeasure();
  return true;
}

static float batteryV() {
  return (pmu && pmu->isBatteryConnect()) ? pmu->getBattVoltage() / 1000.0f : NAN;
}

// ---------------------------------------------------------------- display ----
static bool displayActive() {
  #if DISPLAY_ON
    return true;
  #else
    return displayWakeUntil != 0;
  #endif
}

static void drawScreen() {
  if (!displayActive()) return;

  char line[28];
  Fix f = currentFix();
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tr);

  // 1: GPS status + last uplink counter (right aligned)
  if (f.valid) snprintf(line, sizeof line, "GPS %usat h%.1f", f.sats, f.hdop);
  else         snprintf(line, sizeof line, "No fix %u/%u sat", f.sats, satsInView());
  oled.drawStr(0, 9, line);
  if (anyUplink) {
    snprintf(line, sizeof line, "U%lu", (unsigned long)lastUpFCnt);
    oled.drawStr(128 - oled.getStrWidth(line), 9, line);
  }

  // 2: GPS position
  if (f.valid) snprintf(line, sizeof line, "%.5f %.5f", f.lat, f.lon);
  else         strlcpy(line, "  --", sizeof line);
  oled.drawStr(0, 19, line);

  oled.drawHLine(0, 22, 128);

  // 3-5: GPS signal diagnostic (temporary) or TDoA result
  #if GPS_SNR_DIAG
  {
    SnrStats st = snrStats();
    snprintf(line, sizeof line, "SNR best %d >=35:%d", st.best, st.strong);
    oled.drawStr(0, 32, line);
    snprintf(line, sizeof line, "Tracked %d of %d", st.tracked, st.listed);
    oled.drawStr(0, 42, line);
    uint32_t t = (firstFixAt ? firstFixAt : millis()) / 1000;
    snprintf(line, sizeof line, "%s %lu:%02lu", firstFixAt ? "1st fix" : "Search",
             (unsigned long)(t / 60), (unsigned long)(t % 60));
    oled.drawStr(0, 52, line);
  }
  #else
  if (tdoa.valid) {
    int n = snprintf(line, sizeof line, "TDoA U%lu", (unsigned long)tdoa.refFCnt);
    if (tdoa.gateways) n += snprintf(line + n, sizeof line - n, " %ugw", tdoa.gateways);
    if (tdoa.accuracy != 0xFFFF) snprintf(line + n, sizeof line - n, " ~%um", tdoa.accuracy);
    oled.drawStr(0, 32, line);

    snprintf(line, sizeof line, "%.5f %.5f", tdoa.lat, tdoa.lon);
    oled.drawStr(0, 42, line);

    uint32_t ageS = (millis() - tdoa.rxAt) / 1000;
    if (tdoa.haveErr) {
      if (tdoa.errM < 10000) snprintf(line, sizeof line, "Err %.0fm  %lus ago", tdoa.errM, (unsigned long)ageS);
      else                   snprintf(line, sizeof line, "Err %.1fkm %lus ago", tdoa.errM / 1000, (unsigned long)ageS);
    } else {
      snprintf(line, sizeof line, "Err n/a   %lus ago", (unsigned long)ageS);
    }
    oled.drawStr(0, 52, line);
  } else {
    if (TDOA_ENABLED) {
      oled.drawStr(0, 32, "TDoA: waiting");
    } else {
      oled.drawStr(0, 32, "TDoA: off");
      if (f.valid) {
        snprintf(line, sizeof line, "Alt %ld m", lround(f.alt));
        oled.drawStr(0, 42, line);
      }
    }
  }
  #endif

  // 6: status line
  if (statusUntil && timeReached(statusUntil)) statusUntil = 0, statusMsg[0] = 0;
  if (statusMsg[0]) {
    strlcpy(line, statusMsg, sizeof line);
  } else if (joined) {
    int32_t nx = (int32_t)(nextUplinkAt - millis()) / 1000;
    float v = batteryV();
    if (isnan(v)) snprintf(line, sizeof line, "DR%u next %lds USB", currentDr, (long)max<int32_t>(nx, 0));
    else          snprintf(line, sizeof line, "DR%u next %lds %.2fV", currentDr, (long)max<int32_t>(nx, 0), v);
  } else {
    strlcpy(line, "Not joined", sizeof line);
  }
  oled.drawStr(0, 63, line);

  oled.sendBuffer();
}

// Show the status screen for at least ms (no-op while always on).
// Only ever extends the window, so a hold can't cut the boot window short.
static void wakeDisplay(uint32_t ms) {
  #if !DISPLAY_ON
    bool wasAsleep = (displayWakeUntil == 0);
    uint32_t until = (millis() + ms) | 1;  // never 0
    if (wasAsleep || (int32_t)(until - displayWakeUntil) > 0) displayWakeUntil = until;
    if (wasAsleep) {
      drawScreen();            // fill RAM first so no stale frame flashes up
      oled.setPowerSave(0);
      lastDrawAt = millis();
      Serial.println("[display] on");
    }
  #endif
}

static void serviceDisplay() {
  #if !DISPLAY_ON
    if (displayWakeUntil && timeReached(displayWakeUntil)) {
      displayWakeUntil = 0;
      oled.setPowerSave(1);
      Serial.println("[display] off");
    }
  #endif
  if (displayActive() && millis() - lastDrawAt > 500) {
    lastDrawAt = millis();
    drawScreen();
  }
}

// --------------------------------------------------- session persistence ----
// DevNonce must never repeat (ChirpStack rejects reused nonces) and FCnt must
// never go backwards, so both buffers are kept in NVS.
static void saveNonces() {
  store.putBytes("nonces", node.getBufferNonces(), RADIOLIB_LORAWAN_NONCES_BUF_SIZE);
}
static void saveSession() {
  store.putBytes("session", node.getBufferSession(), RADIOLIB_LORAWAN_SESSION_BUF_SIZE);
}
static void restoreBuffers() {
  uint8_t buf[RADIOLIB_LORAWAN_SESSION_BUF_SIZE > RADIOLIB_LORAWAN_NONCES_BUF_SIZE
              ? RADIOLIB_LORAWAN_SESSION_BUF_SIZE : RADIOLIB_LORAWAN_NONCES_BUF_SIZE];
  if (store.getBytes("nonces", buf, RADIOLIB_LORAWAN_NONCES_BUF_SIZE) == RADIOLIB_LORAWAN_NONCES_BUF_SIZE) {
    int16_t st = node.setBufferNonces(buf);
    Serial.printf("[lorawan] restore nonces: %d\n", st);
  }
  if (store.getBytes("session", buf, RADIOLIB_LORAWAN_SESSION_BUF_SIZE) == RADIOLIB_LORAWAN_SESSION_BUF_SIZE) {
    int16_t st = node.setBufferSession(buf);
    Serial.printf("[lorawan] restore session: %d\n", st);
  }
}

// ---------------------------------------------------------------- LoRaWAN ----
static void tryJoin() {
  setStatus("Joining...");
  drawScreen();

  int16_t st = node.activateOTAA();
  radio.sleep();   // RadioLib leaves the SX1276 in standby (~1.6 mA) after the RX windows
  saveNonces();  // DevNonce advances on every attempt, successful or not

  if (st == RADIOLIB_LORAWAN_NEW_SESSION || st == RADIOLIB_LORAWAN_SESSION_RESTORED) {
    joined = true;
    joinBackoffS = 15;
    node.setADR(false);                 // fixed DR -> predictable gateway coverage
    node.setDatarate(UPLINK_DATARATE);
    node.setDutyCycle(true);            // regional default (1 % in EU868)
    saveSession();
    nextUplinkAt = millis() + 2000;
    setStatus(st == RADIOLIB_LORAWAN_NEW_SESSION ? "Joined" : "Session restored", 3000);
  } else {
    char msg[24];
    snprintf(msg, sizeof msg, "Join err %d %lus", st, (unsigned long)joinBackoffS);
    setStatus(msg);
    nextJoinAt = millis() + joinBackoffS * 1000;
    joinBackoffS = min<uint32_t>(joinBackoffS * 2, 600);
  }
}

static void handleDownlink(const uint8_t* d, size_t len) {
  if (len < 12) {
    Serial.printf("[downlink] too short (%u bytes), ignored\n", (unsigned)len);
    return;
  }
  TdoaResult r;
  r.valid    = true;
  r.refFCnt  = getBE32(d);
  r.lat      = (int32_t)getBE32(d + 4) / 1e7;
  r.lon      = (int32_t)getBE32(d + 8) / 1e7;
  r.accuracy = len >= 14 ? getBE16(d + 12) : 0xFFFF;
  r.gateways = len >= 15 ? d[14] : 0;
  r.rxAt     = millis();

  const SentFix* s = findFix(r.refFCnt);   // GPS fix we sent in that uplink
  if (s && s->fix.valid) {
    r.haveErr = true;
    r.errM    = haversineM(s->fix.lat, s->fix.lon, r.lat, r.lon);
  }
  tdoa = r;

  Serial.printf("[downlink] U%lu  tdoa=%.6f,%.6f  acc=%u  gw=%u  err=%s%.1fm\n",
                (unsigned long)r.refFCnt, r.lat, r.lon, r.accuracy, r.gateways,
                r.haveErr ? "" : "n/a ", r.errM);
}

static void sendUplink() {
  Fix f = currentFix();

  uint8_t up[13];
  up[0] = f.valid ? 0x01 : 0x00;
  putBE32(up + 1, f.valid ? (uint32_t)(int32_t)lround(f.lat * 1e7) : 0);
  putBE32(up + 5, f.valid ? (uint32_t)(int32_t)lround(f.lon * 1e7) : 0);
  putBE16(up + 9, f.valid ? (uint16_t)constrain(lround(f.alt), 0L, 65535L) : 0);  // balloon: > 32 km possible
  up[11] = f.valid ? (uint8_t)min<long>(lround(f.hdop * 10), 255) : 255;
  up[12] = f.sats;

  #if DR_SWEEP_ENABLED
    currentDr = drSweep[drIdx];
    drIdx = (drIdx + 1) % (sizeof(drSweep) / sizeof(drSweep[0]));
  #endif
    node.setDatarate(currentDr);

  setStatus("TX...");
  drawScreen();

  uint8_t  down[256];
  size_t   downLen = 0;
  LoRaWANEvent_t evUp, evDown;
  int16_t st = node.sendReceive(up, sizeof up, UPLINK_FPORT, down, &downLen, false, &evUp, &evDown);
  radio.sleep();   // standby -> sleep (~0.2 uA) until the next uplink; RadioLib wakes it itself

  pumpGps();       // drain what arrived during the blocking TX/RX windows
  saveSession();   // FCnt advanced -> persist

  if (st < RADIOLIB_ERR_NONE) {
    char msg[24];
    snprintf(msg, sizeof msg, "TX err %d", st);
    setStatus(msg, 5000);
    return;
  }

  anyUplink  = true;
  lastUpFCnt = evUp.fCnt;
  if (TDOA_ENABLED) rememberFix(evUp.fCnt, f);
  Serial.printf("[uplink] U%lu fix=%d %.6f,%.6f\n", (unsigned long)evUp.fCnt, f.valid, f.lat, f.lon);

  if (st > 0) {  // downlink received in RX1/RX2
    lastDownRssi = radio.getRSSI();
    Serial.printf("[downlink] RSSI %.1f dBm\n", lastDownRssi);
    if (downLen > 0 && evDown.fPort == DOWNLINK_FPORT) {
      if (TDOA_ENABLED) handleDownlink(down, downLen);
      else Serial.println("[downlink] TDoA result ignored (TDOA_ENABLED 0)");
    }
    else if (downLen > 0) Serial.printf("[downlink] %u bytes on unexpected fPort %u\n", (unsigned)downLen, evDown.fPort);
  }
  setStatus("", 0);
}

// Random 0..UPLINK_JITTER_S s. xorshift32 seeded from the hardware RNG, the DevEUI and
// the boot timing, so two identical boards switched on together still diverge.
static uint32_t jitterMs() {
  static uint32_t s = 0;
  if (UPLINK_JITTER_S == 0) return 0;
  if (s == 0) s = (esp_random() ^ (uint32_t)devEUI ^ (uint32_t)(devEUI >> 32) ^ micros()) | 1;
  s ^= s << 13; s ^= s >> 17; s ^= s << 5;
  return s % (UPLINK_JITTER_S * 1000UL + 1);
}

static void scheduleNextUplink() {
  uint32_t waitMs = max<uint32_t>(UPLINK_INTERVAL_S * 1000UL, (uint32_t)node.timeUntilUplink());
  uint32_t jit = jitterMs();
  nextUplinkAt = millis() + waitMs + jit;
  Serial.printf("[uplink] next in %lu s (base/duty %lu s + jitter %lu.%lu s)\n",
                (unsigned long)((waitMs + jit) / 1000), (unsigned long)(waitMs / 1000),
                (unsigned long)(jit / 1000), (unsigned long)(jit % 1000 / 100));
}

// ------------------------------------------------------------------ setup ----
void setup() {
  setCpuFrequencyMhz(CPU_FREQ_MHZ);   // before Serial so the baud rate is set at the final clock
  Serial.begin(115200);
  Serial.printf("[cpu] %lu MHz\n", (unsigned long)getCpuFrequencyMhz());
  pinMode(PIN_BUTTON, INPUT);  // IO38 has an external pull-up on the T-Beam

  Wire.begin(PIN_SDA, PIN_SCL);
  if (!initPower()) Serial.println("[pmu] no AXP192/AXP2101 found - running on default power rails");
  delay(50);

  #if DISPLAY_ON
  oled.begin();
  setStatus("Booting");
  drawScreen();
  #else
  oled.begin();
  oled.setPowerSave(1);   // panel off, charge pump off – works even when the rail can't be cut
  if (DISPLAY_BOOT_MS > 0) wakeDisplay(DISPLAY_BOOT_MS);  // watch the join, then sleep
  #endif

  #if GPS_SNR_DIAG
    snrBegin();
  #endif
  Serial1.setRxBufferSize(4096);  // sendReceive() blocks for seconds; don't lose NMEA
  Serial1.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
  if (!configureGps()) {
    setStatus("GPS model not set", 5000);
    drawScreen();
    delay(2000);   // keep it on screen before "Joining..." replaces it
  }

  SPI.begin(PIN_LORA_SCK, PIN_LORA_MISO, PIN_LORA_MOSI, PIN_LORA_CS);
  int16_t st = radio.begin();
  if (st != RADIOLIB_ERR_NONE) {
    char msg[24];
    snprintf(msg, sizeof msg, "Radio err %d", st);
    setStatus(msg);
    drawScreen();
    while (true) delay(1000);
  }

  store.begin("lorawan", false);
  if (digitalRead(PIN_BUTTON) == LOW) {
    store.remove("session");      // keep nonces: DevNonce must keep counting up
    setStatus("Session wiped", 3000);
    drawScreen();
    while (digitalRead(PIN_BUTTON) == LOW) delay(10);
  }

  node.beginOTAA(joinEUI, devEUI, nwkKey, appKey);
  restoreBuffers();
  nextJoinAt = millis();
}

// ------------------------------------------------------------------- loop ----
void loop() {
  pumpGps();

  // button (debounced): short press -> uplink, reported on release;
  // held >= DISPLAY_WAKE_HOLD_MS -> wake display, fires while still held
  static bool     lastBtn = HIGH;
  static uint32_t lastBtnChange = 0;
  static uint32_t pressStart = 0;
  static bool     holdHandled = false;
  bool btn = digitalRead(PIN_BUTTON);
  bool pressed = false;
  if (btn != lastBtn && millis() - lastBtnChange > 50) {
    lastBtnChange = millis();
    lastBtn = btn;
    if (btn == LOW) { pressStart = millis(); holdHandled = false; }
    else if (!holdHandled) pressed = true;
  }
  if (lastBtn == LOW && !holdHandled && millis() - pressStart >= DISPLAY_WAKE_HOLD_MS) {
    holdHandled = true;
    wakeDisplay(DISPLAY_WAKE_MS);
  }

  if (!joined) {
    if (timeReached(nextJoinAt)) tryJoin();
  } else if (pressed || timeReached(nextUplinkAt)) {
    uint32_t dc = node.timeUntilUplink();
    if (dc > 0) {
      char msg[24];
      snprintf(msg, sizeof msg, "Duty cycle %lus", (unsigned long)(dc / 1000 + 1));
      setStatus(msg, 2000);
      nextUplinkAt = millis() + dc;
    } else {
      sendUplink();
      scheduleNextUplink();
    }
  }

  // GPS diagnostics every 5 s on the serial monitor
  static uint32_t lastGpsDiag = 0;
  if (millis() - lastGpsDiag > 5000) {
    lastGpsDiag = millis();
    Serial.printf("[gps] chars=%lu nmea_ok=%lu nmea_bad=%lu used=%lu in_view=%u fix=%d\n",
                  (unsigned long)gps.charsProcessed(), (unsigned long)gps.passedChecksum(),
                  (unsigned long)gps.failedChecksum(),
                  (unsigned long)(gps.satellites.isValid() ? gps.satellites.value() : 0),
                  satsInView(), currentFix().valid);
    #if GPS_SNR_DIAG
      snrPrint();
    #endif
  }

  serviceDisplay();

  delay(LOOP_IDLE_MS);   // yields to the idle task, which halts the CPU until the next tick
}