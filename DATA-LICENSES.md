# Map data: sources and terms

If you publish anything made with this map, keep this credit:

> 地圖資料：香港特別行政區政府（地政總署、運輸署、路政署），經 Open3Dhk、空間數據共享平台及 DATA.GOV.HK 取得；政府擁有其知識產權。 © OpenStreetMap contributors。
>
> Map data: the Government of the Hong Kong SAR (Lands Department, Transport Department, Highways Department) via Open3Dhk, the CSDI Portal and DATA.GOV.HK, which owns the intellectual property rights in it. © OpenStreetMap contributors.

| Files | Source | Terms |
|---|---|---|
| `assets/real*` (buildings) | Lands Department, [3D Visualisation Map (Individualised models)](https://portal.csdi.gov.hk/csdi-webpage/dataset/landsd_rcd_1671676915450_88604), retrieved 11 and 13 November 2026 | [Open3Dhk terms](https://3d.map.gov.hk/download-api) |
| `data/hyd-*.json`, `data/planter-walls.json`, name plates in `data/roadsigns-runtime.json` | Highways Department | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/td-*.json`, `data/speed-limits.json`, traffic signs in `data/roadsigns-runtime.json` | Transport Department | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/bus-stops.json` | The Kowloon Motor Bus Co. (1933) Ltd. | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/mongkok.json`, `landcover.json`, `signals.json`, `stops.json`, `turns.json`, `road-barriers.json` | © OpenStreetMap contributors | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `assets/trees/` | Quaternius, Stylized Nature MegaKit | CC0 1.0 |

`data/photo-*.json` and `assets/real-collision/` are worked out from the Lands Department models and the road map above.

## What the government terms ask

They allow the data to be downloaded, reproduced and distributed free of charge, for commercial and non-commercial
use, on conditions: name the source, acknowledge the Government's ownership in every copy, and indemnify the
Government against claims that arise from your use. The data comes "as is". The terms can change, so read the current
text at the links. They do not mention converted formats, and nothing here is legal advice.

## What was changed

Building models were merged into 150 m cells; textures were scaled down and packed into KTX2 pages; geometry was
compressed. Faces lying over the mapped carriageway are hidden. Government line data was clipped to the map area and
simplified to JSON.

The photographs show real shops, brands and advertisements. Those marks belong to their owners, who have no part in
and do not endorse this project.

The Basis Universal texture decoder that three.js brings along is under the [Apache License 2.0](assets/decoder-LICENSE.txt).
