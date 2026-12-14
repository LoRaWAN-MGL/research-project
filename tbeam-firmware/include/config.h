#pragma once
#include <array>
// ============================================================================
//  User configuration
// ============================================================================

// ---- LoRaWAN OTAA credentials (copy from ChirpStack, MSB order) -------------
// ChirpStack device profile: MAC version LoRaWAN 1.0.4 (or 1.1), OTAA.
#define LORAWAN_DEV_EUI   0x70B3D57ED00797D8ULL
#define LORAWAN_JOIN_EUI  0x0000000000000000ULL

// LoRaWAN 1.0.x: ChirpStack only shows one "Application key" -> put it in BOTH.
// LoRaWAN 1.1:   use the separate NwkKey and AppKey.
#define LORAWAN_APP_KEY   0xF7, 0x93, 0x5C, 0x69, 0x96, 0xF1, 0x60, 0x41, 0xBF, 0x61, 0x8D, 0xB8, 0x9B, 0x14, 0xE5, 0xEF
#define LORAWAN_NWK_KEY   0xF7, 0x93, 0x5C, 0x69, 0x96, 0xF1, 0x60, 0x41, 0xBF, 0x61, 0x8D, 0xB8, 0x9B, 0x14, 0xE5, 0xEF   // unused for 1.0.x



// ---- Region ----------------------------------------------------------------
// EU868, US915, AU915, AS923, IN865, KR920 ...  (RadioLib band names)
#define LORAWAN_REGION    EU868
#define LORAWAN_SUBBAND   0      // EU868: 0.  US915/AU915: usually 2 (channels 8-15)

// ---- Uplink behaviour (matters for TDoA) -------------------------------------
// ADR is forced OFF: ADR would push the device to SF7 and fewer gateways would
// hear it -> worse/no multilateration. Pick a fixed data rate instead.
//   EU868: DR5=SF7, DR4=SF8, DR3=SF9, DR2=SF10, DR1=SF11, DR0=SF12 (all BW125)
//   US915: DR3=SF7, DR2=SF8, DR1=SF9, DR0=SF10 (BW125)
#define UPLINK_DATARATE    5
#define DISPLAY_ENABLED    0     // Display can still be powered on by long press of IO38 when value is 0. It is closer to "Display always on".  
#define DR_SWEEP_ENABLED   1
#define DR_SWEEP_LIST      5, 4, 3, 2, 1, 0
#define UPLINK_INTERVAL_S  31    // base interval (prime); the 1 % duty-cycle cooldown
                                 // (99 x last airtime: SF7 6 s ... SF12 163 s) wins when longer
#define UPLINK_JITTER_S    10    // random 0..N s added after every wait, so devices with
                                 // similar schedules never lock into repeated collisions
#define UPLINK_FPORT       1     // GPS report
#define DOWNLINK_FPORT     2     // TDoA result from the server

// 1 = match TDoA results (downlinks on DOWNLINK_FPORT) against the GPS fix that was
//     sent and show them on screen. 0 = ignore them (balloon flight).
// The LoRaWAN RX windows still open after every uplink either way (the network needs
// them for MAC commands). To save gateway airtime, also stop the server sending them.
#define TDOA_ENABLED       0

// A GPS fix older than this is treated as "no fix"
#define GPS_MAX_FIX_AGE_MS 3000

// GPS dynamic model (u-blox UBX-CFG-NAV5), sent to the NEO-6M on every boot.
// It only changes the receiver's motion assumptions, not its power draw.
//   0 = portable  (receiver default, NO fix above 12 km)
//   2 = stationary   3 = pedestrian   4 = automotive   5 = sea
//   6 = airborne <1g (up to 50 km - use for balloon flights)
//   7 = airborne <2g   8 = airborne <4g
//  -1 = don't send anything, keep whatever the receiver is set to
#define GPS_DYN_MODEL      6

// TEMPORARY diagnostic: print each satellite's signal strength (C/N0, dB-Hz)
// every 5 s on the serial monitor. Outdoors, clear sky: expect mostly 35-45.
// Mostly below ~30 outdoors = weak antenna/placement/interference.
// Set to 0 (or delete) once the GPS question is settled.
#define GPS_SNR_DIAG       0

// ---- Display -----------------------------------------------------------------
// Most T-Beams ship an SSD1306; set to 1 if yours is an SH1106 (1.3")
#define OLED_SH1106        0

// With DISPLAY_ENABLED 0 the OLED sits in power save. Holding IO38 for
// DISPLAY_WAKE_HOLD_MS shows the status screen for DISPLAY_WAKE_MS, then it
// goes back to sleep. A shorter press still sends an uplink (on release).
#define DISPLAY_WAKE_HOLD_MS 1000
#define DISPLAY_WAKE_MS      10000
// Also show it for this long after boot, to watch the join (0 = stay dark).
#define DISPLAY_BOOT_MS      30000

// ---- Power -------------------------------------------------------------------
// CPU clock: 80, 160 or 240 MHz. 80 keeps the 80 MHz peripheral clock, so
// UART/I2C/SPI timing is unaffected. Don't go below 80 (it would slow the
// peripheral clock and break the GPS UART).
#define CPU_FREQ_MHZ         80
// Pause at the end of every loop() pass so the CPU idles instead of spinning.
// Keep well under ~4000 ms: that's how long the 4 KB GPS RX buffer lasts at 9600 baud.
#define LOOP_IDLE_MS         10
