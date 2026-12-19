# SPY X SF

เว็บเกมปาร์ตี้แนว Spyfall แบบเล่นออนไลน์หลายคนผ่านเบราว์เซอร์ — ดัดแปลงและรีแบรนด์จากโปรเจกต์โอเพนซอร์ส [adrianocola/spyfall](https://github.com/adrianocola/spyfall) (MIT License)

จุดที่ต่างจากต้นฉบับ: **ไม่ต้องใช้ Firebase หรือบริการภายนอกอีกต่อไป** ระบบหลังบ้านถูกเขียนใหม่เป็น Node.js + Socket.IO ที่รันเองได้ในไฟล์เดียว (frontend เดิมยังใช้ React + Redux ทำงานเหมือนเว็บหลักทุกฟีเจอร์) จึงเปิดเล่นออนไลน์ได้ทันทีทั้งในเครื่อง หลัง reverse proxy หรือ deploy ขึ้นคลาวด์

---

## ฟีเจอร์

- **เล่นออนไลน์เรียลไทม์** — สร้างห้องรหัส 5 ตัว แชร์ลิงก์ `/join/XXXXX` ให้เพื่อนเปิดแล้วใส่ชื่อเข้าห้องได้ทันที
- **3–12 ผู้เล่นต่อห้อง** — คนในเครื่องเดียวผลัดกันเล่นได้หลายชื่อ (local players) และเพื่อนต่างเครื่องเข้าผ่านลิงก์ `/join/XXXXX` ได้เองโดยไม่ต้องสร้างชื่อไว้ก่อน
- **กติกาเหมือนเว็บหลัก** — สายลับ 1–2 คน, สุ่มสถานที่, บทบาทเฉพาะของแต่ละสถานที่, จับเวลา 6–10 นาที, โหมดผู้ดูแล (moderator), ซ่อนจำนวนสายลับ, เริ่มจับเวลาอัตโนมัติเมื่อเริ่มเกม, เปลี่ยนห้อง/ปิดห้อง
- **สถานที่ 52 แห่ง** จาก Spyfall 1 + 2 พร้อมคำแปลไทย และ **สร้างสถานที่กำหนดเอง** ได้ไม่จำกัด (มีระบบ export/import ผ่านรหัส)
- **52 ภาษา** รวมภาษาไทย โหมดมืด/สว่าง
- **ไม่มีโฆษณา / ตัวติดตาม** — เอา Google Analytics, AdSense และแบนเนอร์โปรโมตเดิมออกทั้งหมด

## วิธีเล่น

1. เปิดหน้าเว็บ ใส่ชื่อผู้เล่น (เริ่มต้น `P1`) แล้วกด **เพิ่มผู้เล่น** จนครบจำนวนคนที่เล่นในเครื่องนี้
2. กด **สร้างห้อง** แล้วส่งรหัสห้องหรือลิงก์ `http://<โดเมน>/join/<รหัส>` ให้เพื่อน
3. เพื่อนเปิดลิงก์ กรอกชื่อ แล้วกด **เข้าร่วม** (ชื่อจะขึ้นว่าออนไลน์ในหน้าเจ้าของห้อง)
4. กด **เริ่มเกม** — ผู้เล่นแต่ละคนกดปุ่มชื่อตัวเองเพื่อดู **สถานที่** และ **บทบาท** ของตน (สายลับจะเห็น `?????` เป็นสถานที่)
5. คุยกันในห้องเสียง/แชตแล้วจับเวลา กด **จบเกม** เพื่อเปิดเผยว่าสายลับคือใคร

## รันในเครื่อง

ต้องใช้ Node.js 18 ขึ้นไป

```bash
npm install
npm run build     # build หน้าเว็บลง dist/
npm start         # เปิดเซิร์ฟเวอร์ที่ http://localhost:3000
```

เปิดเบราว์เซอร์ที่ `http://localhost:3000`

### โหมดสำหรับพัฒนา (hot reload)

เปิดสอง terminal:

```bash
# terminal 1 — เซิร์ฟเวอร์เกม (Socket.IO) ที่พอร์ต 3000
npm run dev-server

# terminal 2 — Vite dev server ที่พอร์ต 5173 (proxy /api/server ไปที่ 3000)
npm run dev
```

เปิด `http://localhost:5173`

### ทดสอบเซิร์ฟเวอร์แบบ end-to-end (ไม่ใช้เบราว์เซอร์)

```bash
npm start                # อีก terminal
npm run test:server      # จำลอง host + ผู้เล่นระยะไกลคุยกับเซิร์ฟเวอร์จริง
```

## Deploy ขึ้นออนไลน์

ทั้งเว็บและ WebSocket ใช้พอร์ตเดียวกัน (`process.env.PORT` หรือค่าเริ่มต้น `3000`) และทุก GET ที่ไม่ใช่ไฟล์จะถูกส่งกลับเป็น `index.html` เพื่อให้ route `/join/XXXXX` และ `/settings` ทำงานได้เมื่อกด refresh

### Vercel + Vercel Blob (โฮสต์ออนไลน์ปัจจุบัน: https://spy-x-sf.vercel.app)

โปรเจกต์นี้ deploy บน Vercel ได้เลย (มี `vercel.json` และ `api/server.js` แล้ว) โดยใช้ Vercel Functions แบบ Fluid Compute + WebSocket และเก็บ state เกมร่วมกันผ่าน **Vercel Blob แบบ private** (`server/blobStore.js`) เพื่อให้ผู้เล่นที่เชื่อมคนละ Function instance เห็นห้องเดียวกัน:

1. import repo เข้า Vercel (Framework Preset = Other)
2. ไปที่ Storage → สร้าง Blob store (Private) แล้ว connect เข้ากับโปรเจกต์ จะได้ env `BLOB_READ_WRITE_TOKEN` อัตโนมัติ
3. deploy แล้วตรวจที่ `/healthz` ต้องเห็น `"mode":"vercel-blob"` และ `"storage":{"synced":true,"degraded":false}`

ข้อจำกัดที่ควรรู้:

- Vercel Functions ปิด WebSocket อัตโนมัติเมื่อครบ `maxDuration` (Hobby = 300 วินาที) หน้าเว็บจะ reconnect เองและสมัครรับข้อมูลห้อง + presence ใหม่ให้อัตโนมัติ โดยไม่หลุดห้อง
- โควตา Vercel Blob ระดับ Hobby คือ 10,000 simple ops และ 2,000 advanced ops ต่อรอบบิล (ทุก write = 1 advanced op, การ poll ระหว่างเล่น = simple ops) ถ้าใช้เกินจะถูกระงับ Blob 30 วัน และเซิร์ฟเวอร์จะ fallback เป็น state แยกตาม instance (ผู้เล่นอาจหลุดห้องอีก)
- ถ้าเล่นกันบ่อยหรือมีหลายห้องพร้อมกัน ควรย้าย backend ไปโฮสต์ที่มี process ต่อเนื่อง (Render / VPS / Docker ด้านล่าง) หรือเชื่อม Upstash Redis เพิ่ม

### ตัวเลือกที่แนะนำสำหรับเล่นจริงจัง: Render (persistent Node process, ไม่มีข้อจำกัด WebSocket/โควตา Blob)

1. push โปรเจกต์ขึ้น GitHub
2. เข้า Render → **New → Blueprint** → เลือก repo นี้ (มีไฟล์ `render.yaml` อยู่แล้ว)
3. รอ deploy เสร็จ จะได้ URL `https://<ชื่อบริการ>.onrender.com` ใช้เล่นกับเพื่อนได้ทันที

> แผนฟรีของ Render จะหยุดทำงานเมื่อไม่มีคนเข้าและมีการ restart เป็นครั้งคราว — ข้อมูลห้องที่ค้างอยู่จะหายไป แต่สถานะไฟล์ `server/data/db.json` ช่วยเก็บห้องไว้ได้ระหว่างที่ดิสก์ยังอยู่

### ตัวเลือก: Docker (VPS / Cloud Run / Fly.io / Railway ฯลฯ)

```bash
docker build -t spy-x-sf .
docker run -d -p 3000:3000 --name spy-x-sf spy-x-sf
```

หรือรันบน VPS โดยตรง:

```bash
npm ci
npm run build
PORT=80 npm start        # ควรใช้ pm2 / systemd ครอบอีกชั้น
```

ถ้าใช้ Nginx หรือ reverse proxy อื่น อย่าลืมเปิด WebSocket upgrade ให้ path `/api/server/socket.io` (หรือ path ที่ตั้งผ่าน `SOCKET_IO_PATH`) ด้วย

### ตัวแปรสภาพแวดล้อม (ไม่บังคับ)

| ตัวแปร | ค่าเริ่มต้น | ความหมาย |
| --- | --- | --- |
| `PORT` | `3000` | พอร์ตของเซิร์ฟเวอร์ |
| `VITE_SERVER_URL` | same-origin | ใช้เมื่อ build หน้าเว็บแยกจากเซิร์ฟเวอร์เกมคนละโดเมน |
| `SPY_X_SF_POLL_INTERVAL_MS` | `1000` | (โหมด Vercel Blob) ความถี่ในการ poll state จาก Blob ต่อ instance ที่มี socket ต่ออยู่ |
| `SPY_X_SF_BLOB` | auto | บังคับเปิด/ปิดโหมด Vercel Blob (`true`/`false`) ใช้ตอนทดสอบ |

## โครงสร้างโปรเจกต์

```
app/                     โค้ดหน้าเว็บ React + Redux (จากต้นฉบับ)
  services/realtime.js   ไคลเอนต์เรียลไทม์ (แทน Firebase Realtime Database เดิม)
  hooks/usePresence.js   presence online/offline + presence token กัน reconnect ทับซ้อน
  utils/analytics.js     analytics แบบไม่เก็บข้อมูลออกนอกเครื่อง
server/
  index.js               เซิร์ฟเวอร์เกม: Express + Socket.IO + shared state (standalone / Vercel Blob)
  blobStore.js           ตัวเชื่อม Vercel Blob (private, conditional put/get ด้วย ETag)
  translations.json      สรุปความคืบหน้าการแปล (generate โดย scripts/generate-translations.js)
  smoke-test.js          สคริปต์ทดสอบโปรโตคอลเรียลไทม์
api/server.js            Vercel Function entrypoint (rewrite /api/server/* → /api/server)
vercel.json              rewrites + maxDuration สำหรับ Vercel
public/
  i18n/                  ไฟล์แปลภาษา (มีไทย)
  vendor/bootstrap-dark/ ธีมมืด/สว่างที่ self-host
index.html, vite.config.mjs, package.json
Dockerfile, render.yaml, .env.example
```

### หลักการทำงานของ realtime

`app/services/realtime.js` เลียนแบบ API ที่เกมเดิมใช้จาก Firebase Realtime Database:

- `auth.signInAnonymously()` — สุ่ม `uid` เก็บรายแท็บเบราว์เซอร์ (`sessionStorage`) ทำให้เปิดหลายแท็บในเครื่องเดียวทดสอบเป็นผู้เล่นหลายคนได้
- `database.ref(path).on('value', cb)` / `.off()` — subscribe การเปลี่ยนแปลง
- `.once('value')` — อ่านค่าครั้งเดียว
- `.set(value)` / `.update(value)` / `.remove()` — เขียนข้อมูล (รองรับ timestamp ฝั่งเซิร์ฟเวอร์ผ่าน `{ '.sv': 'timestamp' }`)
- `.onDisconnect().update(value)` — presence: เมื่อเน็ตหลุด/ปิดแท็บ เซิร์ฟเวอร์จะทำเครื่องหมายว่าห้องหรือผู้เล่นออฟไลน์อัตโนมัติ

ข้อมูลถูกเก็บเป็น JSON tree ในหน่วยความจำ แล้ว mirror ลง `server/data/db.json` (โหมด standalone) หรือเก็บใน Vercel Blob แบบ private และ poll ข้าม instance (โหมด Vercel) เซิร์ฟเวอร์ลบห้องที่ไม่มีคนออนไลน์เกิน 12 ชั่วโมง และลบรหัส export สถานที่ที่เกิน 24 ชั่วโมงโดยอัตโนมัติ

ระบบ presence (online/offline) ใช้ `onDisconnect` ของเซิร์ฟเวอร์ เมื่อผู้เล่นหลุดหรือ WebSocket ถูกปิด ผู้เล่นจะถูกทำเครื่องหมายออฟไลน์แต่ยังอยู่ในห้อง และเมื่อ reconnect หน้าเว็บจะส่ง `presenceId` ชุดใหม่ทำให้สถานะออนไลน์กลับมา พร้อมกันนั้น `RoomClient` จะตรวจสอบซ้ำก่อนเตะผู้เล่นออกจากห้อง หาก snapshot ของห้องหายไปชั่วคราว

## License & Credits

- โค้ดต้นฉบับ Spyfall: [github.com/adrianocola/spyfall](https://github.com/adrianocola/spyfall) © Adriano Cola — MIT License (ดู [LICENSE](LICENSE))
- เกม Spyfall ออกแบบโดย Alexandr Ushan เผยแพร่โดย Hobby World
- ไอคอนสายลับโดย Dan Hetteix (The Noun Project)
- ธีม Bootstrap dark: [@forevolve/bootstrap-dark](https://github.com/forevolve/bootstrap-dark) (MIT)
