import mqtt from "mqtt";
import { mqttUser, type TtnConfig } from "../config.js";
import { log } from "../log.js";

export type MessageHandler = (rawMessage: string, topic: string) => void | Promise<void>;

export interface Listener {
  close(): Promise<void>;
}

/**
 * Live subscriber for all uplinks of the application. It only forwards the raw message string;
 * parsing and storage happen elsewhere so a bad message can never break the connection.
 * MQTT.js reconnects by itself. We do not rely on TTN queueing messages while offline:
 * gaps are closed by the storage backfill.
 */
export function startMqttListener(cfg: TtnConfig, onMessage: MessageHandler): Listener {
  const user = mqttUser(cfg);
  const topic = `v3/${user}/devices/+/up`;

  const client = mqtt.connect(cfg.mqttUrl, {
    username: user,
    password: cfg.apiKey,
    clientId: `ttn-ingest-${cfg.applicationId}`,
    clean: false,
    reconnectPeriod: 5_000,
    connectTimeout: 15_000,
  });

  client.on("connect", (ack) => {
    log.info({ topic, sessionPresent: ack.sessionPresent }, "mqtt connected");
    client.subscribe(topic, { qos: 1 }, (err, granted) => {
      if (err) log.error({ err: err.message }, "mqtt subscribe failed");
      else log.info({ granted }, "mqtt subscribed");
    });
  });
  client.on("reconnect", () => log.warn("mqtt reconnecting"));
  client.on("offline", () => log.warn("mqtt offline"));
  client.on("error", (err) => log.error({ err: err.message }, "mqtt error"));

  client.on("message", (t, payload) => {
    Promise.resolve(onMessage(payload.toString("utf8"), t)).catch((err: unknown) =>
      log.error({ err: String(err), topic: t }, "message handler failed"),
    );
  });

  return {
    close: () => client.endAsync().then(() => undefined),
  };
}
