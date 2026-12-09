const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { createWorker, PSM } = require('tesseract.js');

const OCR_CACHE_DIR = path.join(__dirname, '..', '.ocr-cache');
const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const POSITIVE_STATUS_RE = /\b(paid\s+in|paid|payment\s+successful|transaction\s+successful|completed|money\s+sent|sent\s+successfully|transferred\s+from|payment\s+complete|debited\s+from)\b/i;
const NEGATIVE_STATUS_RE = /\b(payment\s+failed|transaction\s+failed|failed|declined|cancelled|canceled|expired|payment\s+pending|pending|unsuccessful|reversed)\b/i;

let workerPromise = null;
let ocrQueue = Promise.resolve();

async function getOcrWorker() {
  if (!workerPromise) {
    fs.mkdirSync(OCR_CACHE_DIR, { recursive: true });
    // TESSDATA_DIR lets offline hosts (and tests) load a local eng.traineddata
    // instead of downloading it. Uncompressed files need gzip: false.
    const tessdataDir = String(process.env.TESSDATA_DIR || '').trim();
    const workerOptions = { cachePath: OCR_CACHE_DIR };
    if (tessdataDir) {
      workerOptions.langPath = tessdataDir;
      workerOptions.gzip = fs.existsSync(path.join(tessdataDir, 'eng.traineddata.gz'));
    }
    workerPromise = createWorker('eng', 1, workerOptions).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function enqueueOcr(task) {
  const run = ocrQueue.then(task, task);
  ocrQueue = run.catch(() => {});
  return run;
}

/**
 * Checks whether a horizontal character bitmap (dark/light ink = 1) matches the
 * Indian Rupee symbol (₹): two separated full-width top bars + no flat bottom bar.
 */
function isRupeeGlyph(mask, stride, x1, x2, bandY1, bandY2) {
  let by1 = -1;
  let by2 = -1;
  for (let y = bandY1; y <= bandY2; y++) {
    let any = false;
    for (let x = x1; x <= x2; x++) {
      if (mask[y * stride + x]) { any = true; break; }
    }
    if (any) {
      if (by1 === -1) by1 = y;
      by2 = y;
    }
  }
  const bh = by2 - by1 + 1;
  const bw = x2 - x1 + 1;
  if (bh < 14 || bw < 8) return false;
  const ratio = bw / bh;
  if (ratio < 0.40 || ratio > 1.25) return false;

  const rowFill = [];
  for (let y = by1; y <= by2; y++) {
    let cnt = 0;
    for (let x = x1; x <= x2; x++) {
      if (mask[y * stride + x]) cnt++;
    }
    rowFill.push(cnt / bw);
  }

  let bar1Max = 0;
  let bar1Idx = 0;
  const bar1End = Math.max(1, Math.floor(bh * 0.22));
  for (let i = 0; i <= bar1End && i < rowFill.length; i++) {
    if (rowFill[i] > bar1Max) { bar1Max = rowFill[i]; bar1Idx = i; }
  }
  if (bar1Max < 0.75) return false;

  let valleyMin = 1;
  let valleyIdx = bar1Idx;
  const valleyEnd = Math.floor(bh * 0.36);
  for (let i = bar1Idx + 1; i <= valleyEnd && i < rowFill.length; i++) {
    if (rowFill[i] < valleyMin) { valleyMin = rowFill[i]; valleyIdx = i; }
  }
  if (valleyMin > 0.58) return false;

  let bar2Max = 0;
  const bar2End = Math.floor(bh * 0.50);
  for (let i = valleyIdx + 1; i <= bar2End && i < rowFill.length; i++) {
    if (rowFill[i] > bar2Max) bar2Max = rowFill[i];
  }
  if (bar2Max < 0.72) return false;

  // Reject bottom-bar digits like 2, Z, E: bottom rows must be narrow (< 55% width)
  const botStart = Math.floor(bh * 0.84);
  let botSum = 0;
  let botCount = 0;
  for (let i = botStart; i < rowFill.length; i++) {
    botSum += rowFill[i];
    botCount++;
  }
  if (botCount > 0 && botSum / botCount > 0.55) return false;

  // Lower-left corner should stay mostly empty because ₹ sweeps down-right (\)
  const llY1 = by1 + Math.floor(bh * 0.72);
  const llX2 = x1 + Math.floor(bw * 0.30);
  let llOn = 0;
  let llTotal = 0;
  for (let y = llY1; y <= by2; y++) {
    for (let x = x1; x <= llX2; x++) {
      if (mask[y * stride + x]) llOn++;
      llTotal++;
    }
  }
  if (llTotal > 0 && llOn / llTotal > 0.28) return false;

  return true;
}

/**
 * Locates hero amount bands in the upper half of a normalized (~540px wide) image,
 * strips the ₹ glyph if matched, and returns black-on-white digit crops for OCR.
 */
async function extractHeroDigitCrops(imageBuffer) {
  const scaled = sharp(imageBuffer).rotate().resize(540, null, { withoutEnlargement: false });
  const { data, info } = await scaled.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const ch = info.channels;

  // Build white-on-dark/colored ink mask AND dark-on-light ink mask
  const lightInkMask = new Uint8Array(W * H);
  const darkInkMask = new Uint8Array(W * H);
  let lumaSum = 0;
  for (let i = 0, p = 0; i < data.length; i += ch, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    lumaSum += (r + g + b) / 3;
    if (min >= 180 && max - min <= 70) lightInkMask[p] = 1;
    if (max <= 105 && max - min <= 50) darkInkMask[p] = 1;
  }
  const meanLuma = lumaSum / (W * H);
  const masks = meanLuma > 140 ? [darkInkMask, lightInkMask] : [lightInkMask];

  const crops = [];
  const yStart = Math.floor(H * 0.12);
  const yEnd = Math.floor(H * 0.55);

  for (const mask of masks) {
    const rowSum = new Int32Array(H);
    for (let y = yStart; y < yEnd; y++) {
      let sum = 0;
      const off = y * W;
      for (let x = 0; x < W; x++) sum += mask[off + x];
      rowSum[y] = sum;
    }

    const bands = [];
    let inBand = false;
    let bStart = 0;
    for (let y = yStart; y < yEnd; y++) {
      if (rowSum[y] > 2 && !inBand) { inBand = true; bStart = y; }
      else if (rowSum[y] <= 2 && inBand) { inBand = false; bands.push([bStart, y - 1]); }
    }
    if (inBand) bands.push([bStart, yEnd - 1]);

    for (const [y1, y2] of bands) {
      const bh = y2 - y1 + 1;
      if (bh < 16 || bh > 95) continue;

      const colSum = new Int32Array(W);
      let xMin = W;
      let xMax = -1;
      let onPixels = 0;
      for (let x = 0; x < W; x++) {
        let sum = 0;
        for (let y = y1; y <= y2; y++) sum += mask[y * W + x];
        colSum[x] = sum;
        if (sum > 0) {
          if (x < xMin) xMin = x;
          if (x > xMax) xMax = x;
          onPixels += sum;
        }
      }
      const bw = xMax - xMin + 1;
      if (bw < 18 || bw > W * 0.72) continue;
      const fill = onPixels / (bw * bh);
      if (fill < 0.08 || fill > 0.65) continue;

      const segs = [];
      let inSeg = false;
      let sx = 0;
      for (let x = xMin; x <= xMax; x++) {
        if (colSum[x] > 0 && !inSeg) { inSeg = true; sx = x; }
        else if (colSum[x] === 0 && inSeg) { inSeg = false; segs.push([sx, x - 1]); }
      }
      if (inSeg) segs.push([sx, xMax]);

      if (segs.length < 2) continue;
      const [rX1, rX2] = segs[0];
      if (!isRupeeGlyph(mask, W, rX1, rX2, y1, y2)) continue;

      // Crop strictly from segs[1] to xMax so ₹ can never pollute digit OCR
      const dX1 = Math.max(0, segs[1][0] - 4);
      const dX2 = Math.min(W - 1, xMax + 4);
      const dY1 = Math.max(0, y1 - 4);
      const dY2 = Math.min(H - 1, y2 + 4);
      const cropW = dX2 - dX1 + 1;
      const cropH = dY2 - dY1 + 1;
      if (cropW < 4 || cropH < 10) continue;

      const cropGray = Buffer.alloc(cropW * cropH);
      for (let cy = 0; cy < cropH; cy++) {
        const srcRow = (dY1 + cy) * W + dX1;
        const dstRow = cy * cropW;
        for (let cx = 0; cx < cropW; cx++) {
          cropGray[dstRow + cx] = mask[srcRow + cx] ? 0 : 255;
        }
      }

      const scale = Math.max(2, Math.round(72 / cropH));
      const buf = await sharp(cropGray, { raw: { width: cropW, height: cropH, channels: 1 } })
        .resize(cropW * scale, cropH * scale, { kernel: 'lanczos3' })
        .extend({ top: 24, bottom: 24, left: 28, right: 28, background: { r: 255, g: 255, b: 255, alpha: 1 } })
        .png()
        .toBuffer();
      crops.push(buf);
    }
  }

  return crops;
}

/**
 * Generates preprocessed PNG buffers covering normal scale, high-res dark-mode inverted,
 * small-scale sparse text (for huge hero digits), and white-on-color extraction.
 */
async function prepareOcrBuffers(imageBuffer) {
  const base = sharp(imageBuffer).rotate();
  const meta = await base.metadata();
  const targetWidth = Math.min(Math.max((meta.width || 600) * 3, 900), 1800);
  const upscaled = base.resize(targetWidth, null, { kernel: 'lanczos3' });

  const stats = await upscaled.clone().grayscale().stats();
  const meanLuma = stats.channels[0]?.mean ?? 128;

  const whitePad = { top: 24, bottom: 24, left: 24, right: 24, background: { r: 255, g: 255, b: 255, alpha: 1 } };
  const origBuf = await upscaled.clone().extend(whitePad).png().toBuffer();

  const passes = [{ name: 'orig', buffer: origBuf, psm: PSM.AUTO }];

  if (meanLuma < 135) {
    const invBuf = await upscaled.clone().grayscale().negate().extend(whitePad).png().toBuffer();
    passes.push({ name: 'inv', buffer: invBuf, psm: PSM.AUTO });
    // Downscaled sparse pass catches oversized hero text (e.g. GPay "₹1") ignored at 1800px
    const smallInvBuf = await sharp(imageBuffer)
      .rotate()
      .resize(500)
      .grayscale()
      .negate()
      .extend(whitePad)
      .png()
      .toBuffer();
    passes.push({ name: 'smallInv', buffer: smallInvBuf, psm: PSM.SPARSE_TEXT });
  } else {
    const smallOrigBuf = await sharp(imageBuffer)
      .rotate()
      .resize(500)
      .extend(whitePad)
      .png()
      .toBuffer();
    passes.push({ name: 'smallOrig', buffer: smallOrigBuf, psm: PSM.SPARSE_TEXT });
  }

  // Extract bright, low-saturation white text (e.g., "Paid ₹1.00" on green/purple/blue hero banners)
  const { data, info } = await upscaled.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const softWhite = Buffer.alloc(info.width * info.height);
  for (let i = 0, p = 0; i < data.length; i += info.channels, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max - min;
    const score = Math.max(0, Math.min(255, Math.round((min - 140) * 2.2 - sat * 1.4)));
    softWhite[p] = 255 - score;
  }
  const softWhiteBuf = await sharp(softWhite, {
    raw: { width: info.width, height: info.height, channels: 1 },
  })
    .extend(whitePad)
    .png()
    .toBuffer();

  passes.push({ name: 'softWhite', buffer: softWhiteBuf, psm: PSM.AUTO });
  return passes;
}

// How many of the three key signals (amount, UTR, success wording) a read contains (0-3).
function ocrUsefulness(passResults) {
  const text = passResults.map((p) => p.text).join('\n');
  let score = 0;
  if (extractAmountsPaise(passResults).length > 0) score += 1;
  if (extractTransactionIds(text).length > 0) score += 1;
  if (POSITIVE_STATUS_RE.test(text)) score += 1;
  return score;
}

/**
 * Runs multi-pass OCR. If the upright read is weak, retries rotated copies
 * (phone screenshots are sometimes saved sideways) and keeps the best read.
 */
async function extractProofOcrTexts(imageBuffer) {
  const upright = await extractProofOcrTextsOnce(imageBuffer);
  let best = upright;
  let bestScore = ocrUsefulness(upright);
  for (const angle of [90, 270, 180]) {
    if (bestScore >= 3) break;
    const rotated = await sharp(imageBuffer).rotate(angle).png().toBuffer().catch(() => null);
    if (!rotated) continue;
    const candidate = await extractProofOcrTextsOnce(rotated);
    const score = ocrUsefulness(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Runs multi-pass OCR + geometric hero rupee digit extraction serialized through a singleton Tesseract worker.
 */
async function extractProofOcrTextsOnce(imageBuffer) {
  const [passes, heroCrops] = await Promise.all([
    prepareOcrBuffers(imageBuffer),
    extractHeroDigitCrops(imageBuffer).catch(() => []),
  ]);

  return enqueueOcr(async () => {
    const worker = await getOcrWorker();
    const results = [];

    try {
      for (const cropBuf of heroCrops) {
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.SINGLE_LINE,
          tessedit_char_whitelist: '0123456789.,',
        });
        const out = await worker.recognize(cropBuf);
        const clean = String(out?.data?.text || '').replace(/\s+/g, '').trim();
        if (/^[0-9][0-9,]*(?:\.\d{1,2})?$/.test(clean)) {
          results.push({ name: 'heroAmount', text: `₹${clean}` });
        }
      }

      await worker.setParameters({ tessedit_char_whitelist: '' });
      for (const pass of passes) {
        await worker.setParameters({ tessedit_pageseg_mode: pass.psm || PSM.AUTO });
        const out = await worker.recognize(pass.buffer);
        results.push({ name: pass.name, text: String(out?.data?.text || '') });
      }
      return results;
    } finally {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, tessedit_char_whitelist: '' }).catch(() => {});
    }
  });
}

function stripNonAmountTokens(text) {
  return String(text || '')
    // Remove timestamps like 05:16 pm or 17:16
    .replace(/\b\d{1,2}:\d{2}(?:\s*(?:am|pm))?\b/gi, ' ')
    // Remove durations like "1.23 Seconds"
    .replace(/\b\d+(?:\.\d+)?\s*(?:sec|secs|second|seconds|ms|min|mins)\b/gi, ' ')
    // Remove textual dates like "7th Dec 26", "07 Dec 2026"
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s*,?\s*\d{2,4})?\b/gi, ' ')
    // Remove numeric dates like 07/12/2026 or 07-12-2026
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ');
}

function rupeesToPaise(numStr) {
  const cleaned = String(numStr || '').replace(/,/g, '').trim();
  const val = Number(cleaned);
  if (!Number.isFinite(val) || val <= 0 || val > 500000) return null;
  return Math.round(val * 100);
}

/**
 * Extracts plausible payment amounts (in paise) across OCR passes, accounting
 * for how OCR often renders the ₹ glyph (<, ?, €, £, ¥, Rs, INR).
 */
function extractAmountsPaise(passResults) {
  const heroAmounts = new Set();
  for (const pass of passResults) {
    if (pass.name !== 'heroAmount') continue;
    const m = String(pass.text || '').match(/₹\s*([0-9]{1,5}(?:,[0-9]{2,3})*(?:\.\d{1,2})?)/);
    const p = m ? rupeesToPaise(m[1]) : null;
    if (p) heroAmounts.add(p);
  }
  if (heroAmounts.size > 0) return [...heroAmounts];

  const amounts = new Set();

  for (const pass of passResults) {
    const raw = String(pass.text || '');
    const sanitized = stripNonAmountTokens(raw);

    // 1. Explicit currency prefix or common OCR substitution for ₹ (require non-letter before & boundary after rs/inr so words like "seers 27" never match, while "Rs. 149" still matches)
    const currencyRe = /(?:₹|(?:^|[^a-zA-Z])(?:rs\b\.?|inr\b)|[<?€£¥¢])\s*([0-9]{1,5}(?:,[0-9]{2,3})*(?:\.\d{1,2})?)(?![0-9@/])/gi;
    for (const m of sanitized.matchAll(currencyRe)) {
      const p = rupeesToPaise(m[1]);
      if (p) amounts.add(p);
    }

    // 2. Line immediately following Paid / Completed / Successful / Amount
    const lines = sanitized.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/\b(paid|completed|successful|sent|received|amount)\b/i.test(line)) {
        const windowLines = [line, lines[i + 1] || ''];
        for (const candidateLine of windowLines) {
          // Match standalone decimal or short integer amount after Paid/etc.
          const amtMatch = candidateLine.match(/(?:^|[\s₹<?€£¥¢=]+)([0-9]{1,5}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?)\s*$/);
          if (amtMatch) {
            const p = rupeesToPaise(amtMatch[1]);
            if (p) amounts.add(p);
          }
        }
      }
      // 3. Standalone clean line with decimal rupees like "1.00", "49.00", "149.00"
      const standalone = line.match(/^[^0-9A-Za-z]{0,3}([0-9]{1,5}(?:,[0-9]{2,3})*\.[0-9]{2})$/);
      if (standalone) {
        const p = rupeesToPaise(standalone[1]);
        if (p) amounts.add(p);
      }
    }
  }

  return [...amounts];
}

function extractTransactionIds(combinedText) {
  const found = [];
  const seen = new Set();
  const push = (id) => {
    const clean = String(id || '').trim();
    if (clean.length < 10 || seen.has(clean)) return;
    seen.add(clean);
    found.push(clean);
  };

  // Explicit labels (allowing 1 column header in between on two-column layouts like "Transaction ID Date & Time\n171628254427")
  const labelledPatterns = [
    /(?:transaction\s*id|utr|upi\s*ref(?:\.?\s*no\.?|\s*id)?|upi\s*transaction\s*id|ref(?:\.?\s*no\.?)?)[^\nA-Z0-9]{0,25}(?:Date\s*[&8]\s*Time[^\n]{0,20})?\s*\n?\s*\b([A-Z0-9]{10,24})\b/gi,
  ];
  for (const re of labelledPatterns) {
    for (const m of combinedText.matchAll(re)) {
      if (/\d{6,}/.test(m[1])) push(m[1]);
    }
  }

  // Standard 12-digit NPCI UPI RRN (and 10–16 digit numeric transaction numbers not preceded by phone/amount context)
  for (const m of combinedText.matchAll(/\b([1-9]\d{11,15})\b/g)) {
    push(m[1]);
  }

  return found;
}

function normalizeHandle(rawHandle) {
  const lower = String(rawHandle || '').toLowerCase().trim();
  const atIdx = lower.lastIndexOf('@');
  if (atIdx <= 0) return null;
  let local = lower.slice(0, atIdx);
  let domain = lower.slice(atIdx + 1);
  // OCR on inv pass occasionally turns "@upi" into "@Qupi" or "NO@fam"
  domain = domain.replace(/^q(?=upi$)/, '');
  if (!/^[a-z]{2,20}$/.test(domain)) return null;
  const tailDigitsMatch = local.match(/(\d{3,10})$/);
  return {
    raw: `${local}@${domain}`,
    local,
    domain,
    tailDigits: tailDigitsMatch ? tailDigitsMatch[1] : local.replace(/[^a-z0-9]/g, ''),
  };
}

function extractUpiHandles(passResults) {
  const payeeCandidates = [];
  const allHandles = [];
  const seenRaw = new Set();

  for (const pass of passResults) {
    const lines = String(pass.text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const normLine = line.replace(/\s*@\s*/g, '@');
      const matches = [...normLine.matchAll(/([a-zA-Z0-9.*#+_-]{2,}@[a-zA-Z0-9]{2,20})/g)].map((m) => normalizeHandle(m[1])).filter(Boolean);
      for (const h of matches) {
        if (!seenRaw.has(h.raw)) {
          seenRaw.add(h.raw);
          allHandles.push(h);
        }
      }

      // If previous line or current line mentions "To UPI ID" / "Paid to" / "Payee"
      const prevLine = i > 0 ? lines[i - 1] : '';
      const hasToUpiLabel = /\b(to\s*upi\s*id|paid\s*to|payee|beneficiary)\b/i.test(`${prevLine} ${line}`);
      const hasBothToAndFrom = /\bto\s*upi\s*id\b/i.test(prevLine) && /\bfrom\s*upi\s*id\b/i.test(prevLine);

      if (hasBothToAndFrom && matches.length >= 1) {
        // Left column is Receiver ("To UPI ID"), right column is Sender ("From UPI ID")
        payeeCandidates.push(matches[0]);
      } else if (hasToUpiLabel && !/\bfrom\s*upi\s*id\b/i.test(line) && matches.length >= 1) {
        payeeCandidates.push(matches[0]);
      }
    }
  }

  return { payeeCandidates, allHandles };
}

function doesHandleMatchConfigured(handle, configuredUpiId) {
  const cfg = normalizeHandle(configuredUpiId);
  if (!cfg || !handle) return false;
  return handle.domain === cfg.domain && handle.local === cfg.local;
}

function isPartialMaskedMatch(handle, configuredUpiId) {
  const cfg = normalizeHandle(configuredUpiId);
  if (!cfg || !handle) return false;
  if (handle.domain !== cfg.domain || handle.local === cfg.local) return false;
  return Boolean(handle.tailDigits && handle.tailDigits.length >= 4 && cfg.local.endsWith(handle.tailDigits.slice(-4)));
}

const RECEIVER_LABEL_RE = /\b(to\s*upi\s*id|paid\s*to|payee|beneficiary)\b/i;
const SENDER_LABEL_RE = /\bfrom\s*upi\s*id\b/i;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Text that can hold the receiver's value: the rest of a receiver-labelled line, and
// the line directly below it. Lines that carry the sender label are skipped, so a
// two-column "To | From" layout never lends the sender's handle to the receiver.
function receiverFieldTexts(passResults) {
  const fields = [];
  for (const pass of passResults) {
    const lines = String(pass.text || '').split(/\r?\n/).map((l) => l.replace(/\s*@\s*/g, '@'));
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!RECEIVER_LABEL_RE.test(line) || SENDER_LABEL_RE.test(line)) continue;
      const next = lines[i + 1] || '';
      if (SENDER_LABEL_RE.test(next)) {
        fields.push(line.replace(RECEIVER_LABEL_RE, ' '));
      } else {
        fields.push(`${line.replace(RECEIVER_LABEL_RE, ' ')}\n${next}`);
      }
    }
  }
  return fields;
}

function checkPayeeMatch(passResults, configuredUpiId) {
  const cleanCfg = String(configuredUpiId || '').trim().toLowerCase();
  if (!cleanCfg) {
    return { status: 'unconfigured', matched: false, detectedPayee: null, reason: 'Shop UPI ID is not configured.' };
  }

  const combined = passResults.map((p) => p.text).join('\n');
  // NOTE: we deliberately do NOT accept a blind substring match of the configured
  // UPI ID anywhere in the OCR text here. That used to accept the shop's own UPI
  // ID appearing *anywhere* in the screenshot — including in a "From"/sender
  // field, a note, or incidental text — as proof the shop was the receiver. Only
  // a match tied to an actual receiver/payee field (below) counts.

  const { payeeCandidates, allHandles } = extractUpiHandles(passResults);
  if (payeeCandidates.length > 0) {
    const matchedPayee = payeeCandidates.find((h) => doesHandleMatchConfigured(h, cleanCfg));
    if (matchedPayee) {
      return { status: 'matched', matched: true, detectedPayee: matchedPayee.raw, reason: `Receiver matches configured UPI (${cleanCfg}).` };
    }
    const partialPayee = payeeCandidates.find((h) => isPartialMaskedMatch(h, cleanCfg));
    if (partialPayee) {
      return {
        status: 'inconclusive',
        matched: false,
        masked: true,
        detectedPayee: partialPayee.raw,
        reason: `Partial/masked receiver UPI (${partialPayee.raw}) is inconclusive — manual verification against the actual payment record is required.`,
      };
    }
    const shown = payeeCandidates[0];
    return {
      status: 'mismatch',
      matched: false,
      detectedPayee: shown.raw,
      reason: `Receiver UPI (${shown.tailDigits ? `****${shown.tailDigits}@${shown.domain}` : shown.raw}) does not match configured shop UPI (${cleanCfg}).`,
    };
  }

  if (allHandles.length === 1) {
    const single = allHandles[0];
    if (doesHandleMatchConfigured(single, cleanCfg)) {
      return { status: 'matched', matched: true, detectedPayee: single.raw, reason: `Matched configured UPI (${cleanCfg}).` };
    }
    if (isPartialMaskedMatch(single, cleanCfg)) {
      return {
        status: 'inconclusive',
        matched: false,
        masked: true,
        detectedPayee: single.raw,
        reason: `Partial/masked UPI (${single.raw}) is inconclusive — manual verification against the actual payment record is required.`,
      };
    }
    return {
      status: 'mismatch',
      matched: false,
      detectedPayee: single.raw,
      reason: `Visible UPI handle (${single.tailDigits ? `****${single.tailDigits}@${single.domain}` : single.raw}) does not match configured shop UPI (${cleanCfg}).`,
    };
  }

  // Fallback: e.g. last 4 digits + @handle appeared inside noisy text where our
  // handle regex couldn't cleanly isolate a candidate. Even inside the receiver field,
  // a masked suffix can collide with another UPI ID, so treat it as inconclusive and
  // require manual verification against the actual payment record.
  const cfg = normalizeHandle(cleanCfg);
  if (cfg && cfg.tailDigits.length >= 4) {
    const suffix = `${cfg.tailDigits.slice(-4)}@${cfg.domain}`;
    const maskedSuffixRe = new RegExp(`(?:^|[^a-z0-9])[a-z0-9.*#+_-]*${escapeRegExp(suffix)}(?![a-z0-9])`, 'i');
    if (receiverFieldTexts(passResults).some((field) => maskedSuffixRe.test(field))) {
      return {
        status: 'inconclusive',
        matched: false,
        masked: true,
        detectedPayee: `*${suffix}`,
        reason: `Partial/masked shop UPI (*${suffix}) in receiver field is inconclusive — manual verification against the actual payment record is required.`,
      };
    }
  }

  return {
    status: 'missing',
    matched: false,
    detectedPayee: null,
    reason: 'Receiver UPI ID could not be read from the screenshot.',
  };
}

function parseIstDate(day, monthIdx, yearRaw, hourRaw, minRaw, ampmRaw) {
  const dayNum = Number(day);
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) return null;
  if (!Number.isInteger(monthIdx) || monthIdx < 0 || monthIdx > 11) return null;

  let year = Number(yearRaw || new Date().getUTCFullYear());
  if (!Number.isInteger(year) || year < 0) return null;
  if (year < 100) year += 2000;

  let hour = hourRaw != null ? Number(hourRaw) : 12;
  const min = minRaw != null ? Number(minRaw) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(min) || min < 0 || min > 59) return null;

  const ampm = String(ampmRaw || '').toLowerCase();
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  // Reject calendar overflows such as Feb 31
  const probe = new Date(Date.UTC(year, monthIdx, dayNum, hour, min, 0));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== monthIdx || probe.getUTCDate() !== dayNum) {
    return null;
  }

  // Convert IST local components to UTC epoch ms
  const utcMs = probe.getTime() - 5.5 * 3600 * 1000;
  return Number.isFinite(utcMs) ? utcMs : null;
}

function extractTimestampMs(combinedText) {
  // Pattern 2 first: "05:16 pm on 07 Dec 2026" (PhonePe) — must run before Pattern 1 or "07 Dec 2026" drops the leading time
  const p2 = combinedText.match(
    /\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\s+on\s+(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s*,?\s*(\d{2,4})?/i
  );
  if (p2) {
    const monthIdx = MONTHS[p2[5].toLowerCase()];
    if (monthIdx !== undefined) {
      return parseIstDate(p2[4], monthIdx, p2[6], p2[1], p2[2], p2[3]);
    }
  }

  // Pattern 1: "7th Dec 26, 05:16 pm" or "7 Dec 2026 at 5:16 pm" (never mistake "12:30 pm" hour for year 2012)
  const p1 = combinedText.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s*,?\s*(\d{2,4}(?!\s*(?:[:.]\d|am\b|pm\b))))?(?:[,\s.]+(?:at\s+)?(\d{1,2})[:.](\d{2})\s*(am|pm)?)?/i
  );
  if (p1) {
    const monthIdx = MONTHS[p1[2].toLowerCase()];
    if (monthIdx !== undefined) {
      return parseIstDate(p1[1], monthIdx, p1[3], p1[4], p1[5], p1[6]);
    }
  }

  // Pattern 3: "Dec 7, 2026, 5:16 pm"
  const p3 = combinedText.match(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{2,4}(?!\s*(?:[:.]\d|am\b|pm\b))))?(?:[,\s.]+(?:at\s+)?(\d{1,2})[:.](\d{2})\s*(am|pm)?)?/i
  );
  if (p3) {
    const monthIdx = MONTHS[p3[1].toLowerCase()];
    if (monthIdx !== undefined) {
      return parseIstDate(p3[2], monthIdx, p3[3], p3[4], p3[5], p3[6]);
    }
  }

  // Pattern 4: "07/12/2026 17:16" or "07-12-2026, 05:16 pm"
  const p4 = combinedText.match(
    /\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[,\s]+(?:at\s+)?(\d{1,2})[:.](\d{2})\s*(am|pm)?)?/i
  );
  if (p4) {
    const monthIdx = Number(p4[2]) - 1;
    if (monthIdx >= 0 && monthIdx <= 11) {
      return parseIstDate(p4[1], monthIdx, p4[3], p4[4], p4[5], p4[6]);
    }
  }

  return null;
}

/**
 * Pure verifier on already-extracted OCR passes (exported for unit tests).
 */
function evaluateOcrPasses(passResults, { expectedPaise, configuredUpiId, utr, proofHash, existingOrders = {}, currentOrderId, nowMs = Date.now() }) {
  const combinedText = passResults.map((p) => p.text).join('\n');
  const statusPositive = POSITIVE_STATUS_RE.test(combinedText);
  const statusNegative = NEGATIVE_STATUS_RE.test(combinedText);
  const statusOk = statusPositive && !statusNegative;

  const detectedAmounts = extractAmountsPaise(passResults);
  const amountMatched = detectedAmounts.includes(expectedPaise);

  const txIds = utr ? [utr] : extractTransactionIds(combinedText);
  const primaryUtr = txIds[0] || null;

  const activeOrderValues = Object.values(existingOrders || {}).filter(
    (o) => o && o.orderId !== currentOrderId && o.status !== 'rejected' && o.status !== 'awaiting_payment'
  );

  const duplicateUtrOrder = primaryUtr
    ? activeOrderValues.find((o) => txIds.some((id) => o.utr && String(o.utr).toLowerCase() === id.toLowerCase()))
    : null;
  const duplicateImageOrder = proofHash
    ? activeOrderValues.find((o) => o.proofHash && o.proofHash === proofHash)
    : null;

  const timestampMs = extractTimestampMs(combinedText);
  const maxAgeMs = 24 * 60 * 60 * 1000;
  const maxFutureMs = 15 * 60 * 1000;
  const timestampStale = timestampMs !== null && (nowMs - timestampMs > maxAgeMs || timestampMs - nowMs > maxFutureMs);

  const payee = checkPayeeMatch(passResults, configuredUpiId);

  const failures = [];
  if (!statusOk) {
    failures.push(statusNegative ? 'Screenshot indicates payment failed/pending.' : 'Payment confirmation wording ("Paid" / "Completed") not found.');
  }
  if (!amountMatched) {
    const seenStr = detectedAmounts.length ? detectedAmounts.map((p) => `₹${(p / 100).toLocaleString('en-IN')}`).join(', ') : 'none';
    failures.push(`Expected ₹${(expectedPaise / 100).toLocaleString('en-IN')}, detected amounts: ${seenStr}.`);
  }
  if (!primaryUtr) {
    failures.push('12-digit UPI Transaction ID / UTR not detected.');
  }
  if (duplicateUtrOrder) {
    failures.push(`UTR \`${primaryUtr}\` was already used on order \`${duplicateUtrOrder.orderId}\`.`);
  }
  if (duplicateImageOrder) {
    failures.push(`This exact screenshot was already submitted for order \`${duplicateImageOrder.orderId}\`.`);
  }
  if (timestampStale) {
    failures.push('Receipt timestamp is older than 24 hours or invalid.');
  }
  if (payee.status !== 'matched') {
    failures.push(payee.reason);
  }

  // Ambiguity: a screenshot showing several different amounts or transaction IDs
  // (a balance, a previous payment, a forwarded receipt) cannot be trusted to
  // describe this payment, so it is flagged for a human.
  const distinctAmounts = [...new Set(detectedAmounts)];
  const distinctUtrs = [...new Set(txIds.map((id) => id.toLowerCase()))];
  const unreadable = combinedText.replace(/\s+/g, '').length < 40;
  const ambiguous = {
    multipleAmounts: distinctAmounts.length > 1,
    multipleUtrs: distinctUtrs.length > 1,
    unreadable,
  };
  if (ambiguous.multipleAmounts) {
    failures.push(`Several different amounts detected (${distinctAmounts.map((p) => `₹${(p / 100).toLocaleString('en-IN')}`).join(', ')}).`);
  }
  if (ambiguous.multipleUtrs) {
    failures.push('Several different transaction IDs detected.');
  }
  if (ambiguous.unreadable) {
    failures.push('Screenshot text is too unreadable to verify.');
  }

  return {
    verified: failures.length === 0,
    // OCR output is an automated hint only. The server never fulfills an order on it.
    manualReviewRequired: true,
    ambiguous,
    statusOk,
    amountMatched,
    detectedAmounts,
    utr: primaryUtr,
    allUtrs: txIds,
    duplicateUtr: Boolean(duplicateUtrOrder),
    duplicateImage: Boolean(duplicateImageOrder),
    timestampMs,
    timestampStale,
    payee,
    failures,
    proofHash,
    ocrPreview: combinedText.slice(0, 600),
  };
}

/**
 * Verifies an uploaded payment screenshot buffer against order expectations,
 * shop UPI configuration, and prior orders to prevent replay/spoofing.
 */
async function verifyPaymentProof({ buffer, order, configuredUpiId, existingOrders }) {
  const proofHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const passResults = await extractProofOcrTexts(buffer);
  return evaluateOcrPasses(passResults, {
    expectedPaise: order.amount,
    configuredUpiId,
    proofHash,
    existingOrders,
    currentOrderId: order.orderId,
  });
}

async function terminateOcrWorker() {
  const pending = workerPromise;
  workerPromise = null;
  if (!pending) return;
  try {
    const worker = await pending;
    if (worker && typeof worker.terminate === 'function') {
      await worker.terminate();
    }
  } catch {}
}

module.exports = {
  verifyPaymentProof,
  evaluateOcrPasses,
  extractProofOcrTexts,
  extractAmountsPaise,
  extractTransactionIds,
  checkPayeeMatch,
  extractTimestampMs,
  terminateOcrWorker,
};
