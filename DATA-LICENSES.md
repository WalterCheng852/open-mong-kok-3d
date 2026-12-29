# Map data: sources and terms

If you publish anything made with this map, keep this credit:

> 地圖資料：香港特別行政區政府（地政總署、運輸署、路政署），經 Open3Dhk、空間數據共享平台及 DATA.GOV.HK 取得；政府擁有其知識產權。 © OpenStreetMap contributors。
>
> Map data: the Government of the Hong Kong SAR (Lands Department, Transport Department, Highways Department) via Open3Dhk, the CSDI Portal and DATA.GOV.HK, which owns the intellectual property rights in it. © OpenStreetMap contributors.

| Files | Source | Terms |
|---|---|---|
| `assets/real*` (buildings) | Lands Department, [3D Visualisation Map (Individualised models)](https://portal.csdi.gov.hk/csdi-webpage/dataset/landsd_rcd_1671676915450_88604), retrieved 11 and 13 November and 29 December 2026 | [Open3Dhk terms](https://3d.map.gov.hk/download-api) |
| `data/hyd-*.json`, `data/planter-walls.json`, name plates in `data/roadsigns-runtime.json` | Highways Department | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/td-*.json`, `data/speed-limits.json`, traffic signs in `data/roadsigns-runtime.json` | Transport Department | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/bus-stops.json` | The Kowloon Motor Bus Co. (1933) Ltd. | [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions) |
| `data/mongkok.json`, `landcover.json`, `signals.json`, `stops.json`, `turns.json`, `road-barriers.json` | © OpenStreetMap contributors | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `assets/trees/` | Quaternius, Stylized Nature MegaKit | CC0 1.0 |
| `assets/people/` | Quaternius, [Ultimate Modular Men](https://quaternius.com/packs/ultimatemodularcharacters.html) and [Women](https://quaternius.com/packs/ultimemodularwomen.html) | CC0 1.0 |
| `assets/vehicles/harbour-s.glb` | [2014 Toyota Corolla E180 EU (with interior)](https://sketchfab.com/3d-models/2014-toyota-corolla-e180-eu-with-interior-36f95efb0585464cae43a25a3b3392e8) by ArmoredWave | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `assets/vehicles/ion-s.glb` | [2024 Tesla Model 3 + Interior](https://sketchfab.com/3d-models/2024-tesla-model-3-interior-61ddcbdbd3854c239e0c95bf60b00022) by tonielpro520 | CC BY 4.0 |
| `assets/vehicles/trail-w.glb` | [Subaru Outback](https://sketchfab.com/3d-models/subaru-outback-0afec05fc27044c783f2acd63de29d5e) by fvrenbld | CC BY 4.0 |
| `assets/vehicles/ridge-four.glb` | [Subaru Impreza WRX 1996](https://sketchfab.com/3d-models/subaru-impreza-wrx-1996-0f780b0178e94ab294be62e5bd2fc07e) by MAC ULT ARTS | CC BY 4.0 |

The four cars were changed: reduced to light models without textures or interiors, repainted, and stripped of maker's badges.
Their makers and authors have no part in and do not endorse this project. The minibus and the bus are built in this
repository's code. Keep the authors' names if you publish pictures or copies that show the cars.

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
