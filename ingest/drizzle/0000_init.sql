CREATE SCHEMA "ttn";
--> statement-breakpoint
CREATE TABLE "ttn"."devices" (
	"dev_eui" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"application_id" text NOT NULL,
	"dev_addr" text,
	"join_eui" text,
	"first_seen" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp(6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ttn"."gateways" (
	"gateway_id" text PRIMARY KEY NOT NULL,
	"eui" text,
	"latitude_deg" double precision,
	"longitude_deg" double precision,
	"altitude_m" double precision,
	"location_source" text,
	"first_seen" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp(6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ttn"."ingest_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ttn"."ingest_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"started_at" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp(6) with time zone,
	"fetched" integer DEFAULT 0 NOT NULL,
	"inserted" integer DEFAULT 0 NOT NULL,
	"duplicates" integer DEFAULT 0 NOT NULL,
	"with_fine_ts" integer DEFAULT 0 NOT NULL,
	"without_fine_ts" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "ttn"."ingest_state" (
	"stream" text PRIMARY KEY NOT NULL,
	"cursor_received_at" timestamp(6) with time zone,
	"last_success_at" timestamp(6) with time zone,
	"last_message_at" timestamp(6) with time zone,
	"last_error" text,
	"rows_total" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ttn"."receptions" (
	"uplink_id" bigint NOT NULL,
	"rx_index" integer NOT NULL,
	"gateway_id" text NOT NULL,
	"antenna_index" integer,
	"rx_time" timestamp(6) with time zone,
	"gps_time" timestamp(6) with time zone,
	"concentrator_timestamp_us" bigint,
	"fine_timestamp_ns" bigint,
	"encrypted_fine_timestamp" text,
	"encrypted_fine_timestamp_key_id" text,
	"rssi_dbm" double precision,
	"channel_rssi_dbm" double precision,
	"snr_db" double precision,
	"channel_index" integer,
	"gateway_received_at" timestamp(6) with time zone,
	"rx_json" jsonb NOT NULL,
	CONSTRAINT "receptions_uplink_id_rx_index_pk" PRIMARY KEY("uplink_id","rx_index")
);
--> statement-breakpoint
CREATE TABLE "ttn"."uplinks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ttn"."uplinks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"dev_eui" text NOT NULL,
	"received_at" timestamp(6) with time zone NOT NULL,
	"network_received_at" timestamp(6) with time zone,
	"f_cnt" bigint NOT NULL,
	"f_port" integer,
	"frm_payload" "bytea",
	"decoded_payload" jsonb,
	"frequency_hz" bigint,
	"spreading_factor" integer,
	"bandwidth_hz" integer,
	"coding_rate" text,
	"consumed_airtime_s" double precision,
	"packet_error_rate" double precision,
	"net_id" text,
	"cluster_id" text,
	"gps_fix" boolean,
	"gps_latitude_deg" double precision,
	"gps_longitude_deg" double precision,
	"gps_altitude_m" double precision,
	"gps_hdop" double precision,
	"gps_satellites" integer,
	"ttn_location_latitude_deg" double precision,
	"ttn_location_longitude_deg" double precision,
	"ttn_location_altitude_m" double precision,
	"ttn_location_source" text,
	"simulated" boolean DEFAULT false NOT NULL,
	"raw" jsonb NOT NULL,
	"source" text NOT NULL,
	"ingested_at" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uplinks_dev_fcnt_received_key" UNIQUE("dev_eui","f_cnt","received_at"),
	CONSTRAINT "uplinks_source_check" CHECK ("ttn"."uplinks"."source" in ('mqtt', 'storage'))
);
--> statement-breakpoint
ALTER TABLE "ttn"."receptions" ADD CONSTRAINT "receptions_uplink_id_uplinks_id_fk" FOREIGN KEY ("uplink_id") REFERENCES "ttn"."uplinks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ttn"."receptions" ADD CONSTRAINT "receptions_gateway_id_gateways_gateway_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "ttn"."gateways"("gateway_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ttn"."uplinks" ADD CONSTRAINT "uplinks_dev_eui_devices_dev_eui_fk" FOREIGN KEY ("dev_eui") REFERENCES "ttn"."devices"("dev_eui") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receptions_gateway_idx" ON "ttn"."receptions" USING btree ("gateway_id");--> statement-breakpoint
CREATE INDEX "uplinks_received_at_idx" ON "ttn"."uplinks" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "uplinks_dev_received_idx" ON "ttn"."uplinks" USING btree ("dev_eui","received_at");