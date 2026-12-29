# Open Mong Kok 3D

**在瀏覽器裡駕駛 FPV 無人機，飛過真實的旺角。**
Fly an FPV drone through a real 3D map of Mong Kok, Hong Kong, in your browser.

![Flight over Mong Kok](docs/cover.jpg)

**[立即在瀏覽器試飛 Fly it now: openmongkok.waltercheng852.com](https://openmongkok.waltercheng852.com)**
首次載入約需半分鐘。 The first load takes about half a minute.

[影片 Watch the flight film](docs/open-mong-kok-3d.mp4)

## 三步開始 Quick start

需要 [Node.js](https://nodejs.org) 20 或以上。 Needs Node.js 20 or newer.

```bash
git clone --depth 1 https://github.com/WalterCheng852/open-mong-kok-3d.git
cd open-mong-kok-3d
npm install
npm run dev
```

打開終端機顯示的網址即可。 Open the address it prints.

| | 飛行 Fly | 手動 Acro（真實 FPV 手感） |
|---|---|---|
| 前後 Forward / back | `W` `S` | 方向鍵 Arrow keys（俯仰、橫滾 pitch, roll） |
| 轉向 Turn | `A` `D` | `A` `D` |
| 升降 Up / down | `Space` `Shift` | `W` `S`（油門 throttle） |

`1` 導覽 Tour · `2` 飛行 Fly · `3` 手動 Acro · `N` 日夜 Day / night · `B` 掃描 Scan · `M` 聲音 Sound
遊戲手掣、可當 USB 手掣使用的遙控器（Mode 2）及觸控螢幕亦有支援。
Gamepads, radios in USB joystick mode (Mode 2) and touch screens are wired up; no physical radio has been tested yet.

## 地圖內容 What is in the map

- 312 格 × 150 米的實景建築，由旺角、油麻地、太子至大角咀一帶
  312 cells of 150 m with photo-textured buildings around Mong Kok, Yau Ma Tei, Prince Edward and Tai Kok Tsui
- 路面、行人路、標線、過路處、欄杆、路牌、街燈（4,342 枝）、路旁樹木（2,802 棵）、交通燈位置
  Carriageways, footways, road paint, crossings, railings, signs, lamp posts, roadside trees and signal positions
- 日間與夜晚，街燈的光按每枝燈的實際位置計算
  Day and night, with the light of the street lamps worked out from where each one stands
- 旋翼、風聲和街聲由程式即時合成，沒有音效檔
  Rotor, wind and street sound, synthesised as you fly, with no audio files
- 會看交通燈的車流、泊車和行人。這部分是模擬，不是真實記錄；傳入 `streetLife: 0` 便只有地圖
  Traffic that obeys the signals, parked cars and people. These are made up, not recorded; pass `streetLife: 0` for the bare map

這個版本附帶全區的輕量貼圖，以及旺角中心和導覽路線旁的清晰貼圖。要全區清晰貼圖（約 1.8 GB）：
This repository holds light textures for the whole area and sharp ones for the centre and along the tour. For sharp textures everywhere (about 1.8 GB):

```bash
npm run hd
```

## 用在你的作品 Use it in your own project

`createCity()` 把整個地圖加進任何 three.js 場景，與無人機無關。
`createCity()` puts the whole map into any three.js scene; it knows nothing about drones.

```js
import * as THREE from 'three';
import { createCity } from './src/fpv/city.js';

const city = await createCity({ renderer, scene, camera, streetLife: 1 }); // 0 = 沒有車和人 no vehicles or people
city.setNight(1);                 // 0 日間 day … 1 夜晚 night
renderer.setAnimationLoop(() => {
  city.update(1 / 60);            // 路牌、樹木、燈光 signs, trees, lights around the camera
  city.stream();                  // 載入附近建築 load the buildings nearby (a few times a second is enough)
  renderer.render(scene, camera);
});
```

座標以米計算：`x` 向東、`z` 向南、`y` 向上，原點為 22.3170, 114.1695。
Metres: `x` east, `z` south, `y` up; origin 22.3170, 114.1695.

`three` 固定於 0.172.0，部分效果使用該版本的內部結構。
`three` is pinned to 0.172.0 because some effects rely on that version's internals.

## 流暢的做法 How it stays smooth

- **剔除 Culling**：鏡頭外的東西不畫；被大樓完全擋住的建築也不畫（`src/occlusion.js`，要把 `voxels` 傳入 `createCity()`，做法見 `src/fpv/main.js`）
  Nothing outside the picture is drawn, nor buildings fully hidden behind others (needs `voxels`, as `src/fpv/main.js` passes it)
- **細節分級 Level of detail**：車輛分三級，遠處的樹是由樹木模型即場拍成的圖卡（`src/tree-impostor.js`）
  Vehicles come in three levels; far trees are cards photographed from the tree model at start-up
- **合併與壓縮 Batching and packing**：同類物件一次過繪製，法線和顏色以 8 位元儲存
  Like things are drawn together; normals and colours take 8 bits
- **預先計算 Baking**：大樓陰影和街燈的光在載入時算好
  Building shade and street-lamp light are worked out once, while loading

`node tools/occlusion-check.mjs <網址 url>` 逐點比對剔除前後的畫面，任何分別都會報錯。
It compares pictures with and without hidden buildings and fails on any difference.

## 重新渲染影片 Render the film again

```bash
node tools/render-fpv.mjs http://127.0.0.1:5173/ film.mp4
```

加 `--size 1080x1920` 輸出直向版本；路線在 `src/fpv/tour.js`。需要 Chrome 及 ffmpeg。
Add `--size 1080x1920` for an upright version; the flight line is in `src/fpv/tour.js`. Needs Chrome and ffmpeg.

## 已知限制 Known limits

- 建築是政府的測量照片：高層較模糊，部分牆身沒有拍攝到，會顯示為素色牆。
  Buildings are survey photos: upper storeys are soft, and walls nobody photographed are plain.
- 招牌與店舖停留在拍攝當日，不代表現況。 Shops and signs are as photographed, not as they are today.
- 欄杆、路壆、燈柱外形和樹木品種是示意；位置來自公開數據。
  Railing, kerb and lamp shapes and tree species are illustrative; their positions come from open data.
- 這不是導航或測量工具。 Not for navigation or surveying.

## 授權 Licence

程式碼 Code: [MIT](LICENSE)。
**地圖資料不屬 MIT。** 每項資料的來源、條款及必須保留的註明見 [DATA-LICENSES.md](DATA-LICENSES.md)。
**The map data is not MIT.** Sources, terms and the credits you must keep are in [DATA-LICENSES.md](DATA-LICENSES.md).
