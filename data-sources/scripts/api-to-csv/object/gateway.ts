import type { GatewayLocation } from "./location.ts";

export interface Gateway {
  id: string;
  name: string;
  location: GatewayLocation;
  country_code: string;
}
