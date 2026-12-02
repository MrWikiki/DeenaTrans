# Staff Portal – Setup (Firebase)

Portal: `https://dtserve.my/portal.html`

## 1. Buat projek Firebase
1. Pergi ke https://console.firebase.google.com → **Add project** (nama: `deenatrans`). Google Analytics boleh off.
2. **Build → Authentication → Get started → Email/Password → Enable**.
3. **Build → Firestore Database → Create database** → pilih lokasi `asia-southeast1` (Singapore) → Production mode.
4. **Firestore → Rules** → paste isi fail `firestore.rules` → **Publish**.
5. **Authentication → Settings → Authorized domains** → tambah `dtserve.my` (dan `mrwikiki.github.io` kalau guna).

## 2. Sambung laman web
1. **Project settings (⚙) → Your apps → Web (</>)** → daftar app.
2. Salin nilai `firebaseConfig` ke dalam `js/firebase-config.js` (ganti semua `PASTE_...`).
   Nilai ni memang selamat untuk diletak dalam kod awam – keselamatan dijaga oleh `firestore.rules`.

## 3. Buat akaun admin pertama
1. **Authentication → Users → Add user** → masukkan email & password kau. Salin **User UID**.
2. **Firestore → Start collection** → nama `users` → Document ID = UID tadi → tambah field:
   - `name` (string): nama kau
   - `email` (string): email kau
   - `role` (string): `admin`
   - `active` (boolean): `true`
3. Buka `portal.html` dan log masuk. Lepas ni, tambah pemandu terus dari tab **Drivers** dalam portal.

## Aliran kerja
- Pelanggan isi borang di laman web → tempahan masuk ke portal sebagai **New**.
- Admin: tetapkan harga, pilih pemandu + kenderaan → status jadi **Assigned**.
- Pemandu log masuk → nampak job sendiri → tekan **On the way → Picked up → Completed**, boleh tanda **Cash received**.
- Admin: **Invoice** (nombor automatik `DT-2026-0001`, cetak / simpan PDF), tab **Reports** untuk hasil bulanan, ikut pemandu dan export CSV.
