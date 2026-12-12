# Metrics collected from the different scripts and queries

Uplink numbers are for the flight window 2026-10-28 10:01:41 to 11:52:18 UTC (91 uplinks), recomputed from flight-inspector/static/flights/2026-10-28-odense.json.
Packet Broker forwarders are counted as separate gateways ("<forwarder_gateway_id>@<network>"), as in the report.
Positions are the closest flight-track position in time (raw-data/balloon-flight/flight-track_flightaware.csv), and distances are WGS84 ground distances.
Ranges only include gateways registered on TTN with a known location; Packet Broker locations cannot be checked against the TTN gateway data.

## Flight data

First reception: 10:02 UTC
Last reception: 11:51 UTC

Max altitude: 32431 m

## Gateway data

Total: 478 (413 direct, 65 through Packet Broker)
Located: 395 (360 direct, 35 Packet Broker)

### Gateway per country

Located gateways only. Country from the TTN gateway data; gateways without a country code placed by their coordinates.

| Country | Direct | Packet Broker | Total |
| ------- | ------ | ------------- | ----- |
| DE      | 328    | 3             | 331   |
| DK      | 23     | 29            | 52    |
| SE      | 9      | 0             | 9     |
| NL      | 0      | 2             | 2     |
| NO      | 0      | 1             | 1     |
| Not located | 53 | 30            | 83    |

Of the gateways registered on TTN (country snapshots in raw-data/gateway_data), 22 of 91 were reached in DK, 327 of 4598 in DE and 8 of 173 in SE.
Within 563 km of the launch site (ground distance to the farthest receiving gateway): DK 22 of 91, DE 327 of 2740, SE 8 of 122.

### Gateway brands

Unknown: 348 (incl. all 65 Packet Broker gateways)
Kerlink: 78
MultiTech: 26
Ursalink: 14
Dragino: 4
The Things Industries: 3
Raspberry Pi Based: 3
Tektelic: 2

## Uplinks

### General

Transmission count: 91 (92 sent, frame 204 lost)
Unique gateways: 478
Avg. gateways pr. uplink: 37.56
Uplinks at the 50-entry limit: 56 (SF7-SF12: 3, 7, 7, 12, 14, 13)

### Spreading factor

| Spreading factor | Transmission count | Unique gateways | Avg. gateways pr. uplink | Max range (km) |
| ---------------- | ------------------ | --------------- | ------------------------ | -------------- |
| 7                | 15                 | 170             | 24.40                    | 338.26         |
| 8                | 15                 | 222             | 32.27                    | 279.70         |
| 9                | 15                 | 254             | 35.47                    | 392.71         |
| 10               | 15                 | 287             | 44.47                    | 464.04         |
| 11               | 15                 | 308             | 46.53                    | 484.92         |
| 12               | 16                 | 324             | 41.94                    | 589.13         |

Through Packet Broker, skynet-tti-rws-hollandse-kust-noord@skylab (reported off the Dutch coast) received SF10 and SF11 uplinks at 548 and 561 km.

## Uplink range

Max range: 589.13 km, oneneo-gw-95180-01
Average: 194.06 km (mean of each located TTN gateway's largest distance, 360 gateways)
