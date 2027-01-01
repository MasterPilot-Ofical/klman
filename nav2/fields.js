"use strict";
// =====================================================================================
// What the flight computer sends (same columns as telemetry_viewer.py)
// =====================================================================================
const DEFAULT_FIELDS = ("t_ms,flags,ax,ay,az,gx,gy,gz,qw,qx,qy,qz,hgx,hgy,hgz,p_mbar,temp_c,alt_m," +
  "gps_fix,gps_sats,gps_lat,gps_lon,gps_alt,gps_hdop,gps_speed,gps_course," +
  "nav_flags,pos_e,pos_n,pos_u,vel_e,vel_n,vel_u,nav_lat,nav_lon,nav_alt,sig_h,sig_v," +
  "decl_deg,mag_agree_deg,mag_acc,cal_flags," +
  "hz_acc,hz_gyr,hz_ori,hz_mag,hz_hg,hz_baro,hz_gps,hz_gmag,log_state,log_kb,rate_hz").split(",");
const FIELDS_V34 = DEFAULT_FIELDS.concat(["gps_lag_ms", "yaw_sig"]);
const FIELDS_V35 = FIELDS_V34.concat(["dr_e", "dr_n", "dr_u"]);
const FIELDS_RADIO = FIELDS_V35.concat(["rssi_dbm", "snr_db", "link_mode"]);
const FIELDS_V310 = FIELDS_V35.concat(["bq_w", "bq_x", "bq_y", "bq_z", "mag_az", "mag_ut"]);      // v3.10: BNO086 orientation + compass
const FIELDS_RADIO310 = FIELDS_V310.concat(["rssi_dbm", "snr_db", "link_mode"]);
const F_GPS = 32;
const NAV = { RUNNING: 1, HOME: 2, HEADING: 4, HEAD_BNO: 8, HEAD_GPSMAG: 16, DECL: 32, STILL: 64, FLIGHT: 128, HIGHG: 256,
              GPS_REJECT: 512, BARO_REJECT: 1024, GYRO_ONLY: 2048, HEAD_GPS: 4096, INS: 8192, GPS_OFF: 16384 };
const CAL = { GMAG_FOUND: 1, GMAG_OK: 2, HG_OK: 4, RUNNING: 8, ALIGNING: 16 };
const LOG_STATES = { 0: "no card", 1: "logging", 2: "ERROR: write failed", 3: "card ready, not logging" };
const LINK_MODES = { 0: "full rows", 1: "fast rows", 2: "COMPACT: GPS + orientation only" };
const GPS_FIX = { 0: "no fix", 1: "fix", 2: "DGPS", 4: "RTK fixed", 5: "RTK float", 6: "dead reckoning" };
const NUS = "6e400001-b5a3-f393-e0a9-e50e24dcca9e", NUS_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e",
      NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e", BLE_NAME = "RocketGS";
const HISTORY_S = 70;                  // seconds of rows kept for the graphs
// Radio rows come in three kinds (link_mode): 0 full, 1 fast, 2 compact. Only these columns are really new in a
// fast / compact row (FAST_NAMES and MINI_NAMES in the firmware's rfm95_link.h, plus what the ground station adds).
// In a fast row every other column repeats the last full row, up to 250 ms old; in a compact row it is nan.
// SD card logs and USB rows have no link_mode: everything in them is fresh.
const RX_COLS = ["rssi_dbm", "snr_db", "link_mode", "phone_ms"];
const FRESH_COLS = {
  1: new Set(("t_ms,flags,ax,ay,az,gx,gy,gz,qw,qx,qy,qz,hgx,hgy,hgz,alt_m,nav_flags,pos_e,pos_n,pos_u,vel_e,vel_n,vel_u,rate_hz," +
    "bq_w,bq_x,bq_y,bq_z,mag_az,mag_ut").split(",").concat(RX_COLS)),
  2: new Set("t_ms,flags,rate_hz,gps_fix,gps_sats,gps_lat,gps_lon,qw,qx,qy,qz".split(",").concat(RX_COLS)),
};
