import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Gateway } from "./objects/gateway.ts";
import { createObjectCsvWriter as createCsvWriter } from "csv-writer";

const dataDir = "../../raw-data/gateway_data/";
const outputDir = "../../refined-data/gateway-data";
const files = await readdir(dataDir);
const csvOutPath = join(outputDir, "gateway_data.csv");
let output = new Map();
const csvWriter = createCsvWriter({
  path: csvOutPath,
  header: [
    { id: "id", title: "gateway_id" },
    { id: "name", title: "name" },
    { id: "latitude", title: "latitude" },
    { id: "longitude", title: "longitude" },
    { id: "altitude", title: "altitude" },
    { id: "country_code", title: "country_code" },
    { id: "frequency_plan", title: "frequency_plan" },
    { id: "brand", title: "brand" },
    { id: "model", title: "model" },
    { id: "description", title: "description" },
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
      frequency_plan: gateway.attributes?.frequency_plan ?? "",
      brand: gateway.attributes?.brand ?? "",
      model: gateway.attributes?.model ?? "",
      description: gateway.description ?? "",
    };

    output.set(gateway.id, flattenedGateway);
  }

  console.log(`${file} parsed. Found ${gatewaysCount} gateways.`);
}

await csvWriter.writeRecords(output.values().toArray());
