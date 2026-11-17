import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Gateway } from "./object/gateway.ts";
import { createObjectCsvWriter as createCsvWriter } from "csv-writer";

const dataDir = "../../gateway_data/";
const files = await readdir("../../gateway_data/");
const csvOutPath = "../../gateway_data/data.csv";
const output = [];
const csvWriter = createCsvWriter({
  path: csvOutPath,
  header: [
    { id: "id", title: "gateway_id" },
    { id: "name", title: "name" },
    { id: "latitude", title: "latitude" },
    { id: "longitude", title: "longitude" },
    { id: "altitude", title: "altitude" },
    { id: "country_code", title: "country_code" },
  ],
});

for (const file of files) {
  if (file.endsWith(".csv") || file.endsWith(".csv#")) continue;

  const path = join(dataDir, file);
  const fileContent = await readFile(path);
  const gateways: Gateway[] = JSON.parse(fileContent);

  let gatewaysCount = 0;

  for (const gateway of Object.values(gateways)) {
    gatewaysCount++;

    const flattenedGateway = {
      id: gateway.id,
      name: gateway.name ?? "",
      country_code: gateway.country_code,
      latitude: gateway.location.latitude,
      longitude: gateway.location.longitude,
      altitude: gateway.location.altitude,
    };

    output.push(flattenedGateway);
  }

  console.log(`${file} parsed. Found ${gatewaysCount} gateways.`);
}

await csvWriter.writeRecords(output);
