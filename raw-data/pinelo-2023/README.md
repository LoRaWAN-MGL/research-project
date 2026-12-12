# Pinelo et al. (2023) signal measurements

`lora_terceira_signal_measurements.csv` is the public dataset from

> J. Pinelo et al., "Unveiling LoRa's Oceanic Reach: Assessing the Coverage of the Azores LoRaWAN Network from an Island," *Sensors*, vol. 23, no. 17, 7394, 2023. doi:10.3390/s23177394

Source: https://github.com/AIRCentre/LoRaWAN-paper-1/tree/13b170969d3087f4c07c3b066be091438accbe34/data (MIT licence).

The file holds 35,049 receptions from 8 gateways. The paper's own gateway, a Kerlink Wirnet iStation on Serra de Santa Bárbara at 1040 m (38.730 N, 27.319 W), is `gw_eui` `7076FF0056060728`. Its 12,381 rows with `land_or_sea = sea` match the 12,381 points reported in the paper.
