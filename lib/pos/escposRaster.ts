// Pemadat bitmap ESC/POS untuk jalur Bluetooth/USB.
//
// Logo dan QR dikirim sebagai deretan perintah GS v 0 per pita 24 baris. Pita yang seluruhnya putih
// (jarak atas, jarak bawah, sisa pembulatan tinggi) tetap memakan 8 + 24 x lebar byte. Di Bluetooth
// yang pelan, byte kosong itu ikut membuat printer berhenti menunggu data. Di sini pita putih diganti
// ESC J (geser kertas n titik): hasil cetak sama, tapi hanya 3 byte.
//
// Fungsi ini tidak pernah melempar error. Kalau isinya bukan deretan GS v 0 yang utuh, data asli
// dikembalikan apa adanya.

const ESC = 0x1b;
const GS = 0x1d;

interface Band {
  header: Uint8Array;
  data: Uint8Array;
  feedDots: number;
  blank: boolean;
}

function parseBands(raster: Uint8Array): Band[] | null {
  const bands: Band[] = [];
  let i = 0;
  while (i < raster.length) {
    if (raster[i] !== GS || raster[i + 1] !== 0x76 || raster[i + 2] !== 0x30) return null;
    if (i + 8 > raster.length) return null;
    const mode = raster[i + 3];
    const xBytes = raster[i + 4] + raster[i + 5] * 256;
    const rows = raster[i + 6] + raster[i + 7] * 256;
    const size = xBytes * rows;
    const end = i + 8 + size;
    if (end > raster.length) return null;
    const data = raster.subarray(i + 8, end);
    // Mode 2 dan 3 mencetak dua kali lebih tinggi.
    const feedDots = rows * (mode & 0x02 ? 2 : 1);
    bands.push({ header: raster.subarray(i, i + 8), data, feedDots, blank: data.every((b) => b === 0) });
    i = end;
  }
  return bands;
}

export function compactRaster(raster: Uint8Array): Uint8Array {
  const bands = parseBands(raster);
  if (!bands || bands.length === 0) return raster;
  if (!bands.some((b) => b.blank)) return raster;

  const out: number[] = [];
  let pendingFeed = 0;
  const flushFeed = () => {
    while (pendingFeed > 0) {
      const n = Math.min(pendingFeed, 255);
      out.push(ESC, 0x4a, n);
      pendingFeed -= n;
    }
  };
  for (const band of bands) {
    if (band.blank) {
      pendingFeed += band.feedDots;
      continue;
    }
    flushFeed();
    for (const b of band.header) out.push(b);
    for (const b of band.data) out.push(b);
  }
  flushFeed();
  return new Uint8Array(out);
}

const compactCache = new WeakMap<Uint8Array, Uint8Array>();

/** Versi padat dari raster logo/QR. Disimpan per objek raster supaya tidak dihitung ulang tiap struk. */
export function compactRasterCached(raster: Uint8Array): Uint8Array {
  const cached = compactCache.get(raster);
  if (cached) return cached;
  const compacted = compactRaster(raster);
  compactCache.set(raster, compacted);
  return compacted;
}