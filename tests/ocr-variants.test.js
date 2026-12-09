// Synthetic screenshot-condition tests for the OCR engine (no real screenshots needed).
// Safety invariant: a screenshot may only verify with the correct amount and UTR.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs');

if (!process.env.TESSDATA_DIR && fs.existsSync('/usr/share/tesseract-ocr/5/tessdata/eng.traineddata')) {
  process.env.TESSDATA_DIR = '/usr/share/tesseract-ocr/5/tessdata';
}
const { verifyPaymentProof, terminateOcrWorker } = require('../lib/paymentProofVerifier');

const ORDER = { orderId: 'order_variant01', amount: 14900 };
const UPI = 'chailounge@upi';

function receiptSvg(amounts) {
  const amountLines = amounts
    .map((a, i) => `<text x="260" y="${120 + i * 50}" text-anchor="middle" font-family="Arial, sans-serif" font-size="40" font-weight="bold" fill="#000">${a}</text>`)
    .join('');
  const b = 60 + amounts.length * 50;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="${b + 260}">
    <rect width="100%" height="100%" fill="#fff"/>
    <text x="260" y="40" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="#000">Paid</text>${amountLines}
    <text x="40" y="${b + 80}" font-family="Arial, sans-serif" font-size="20" fill="#000">To: ${UPI}</text>
    <text x="40" y="${b + 120}" font-family="Arial, sans-serif" font-size="20" fill="#000">UPI transaction ID: 123456789012</text>
    <text x="40" y="${b + 160}" font-family="Arial, sans-serif" font-size="20" fill="#000">Today 10:15 AM</text>
  </svg>`;
}

async function run(buffer) {
  return verifyPaymentProof({ buffer, order: ORDER, configuredUpiId: UPI, existingOrders: {} });
}

describe('OCR screenshot conditions', () => {
  const clean = () => sharp(Buffer.from(receiptSvg(['₹149']))).png().toBuffer();

  it('reads a clean upright receipt and matches the amount and UTR', async () => {
    const res = await run(await clean());
    assert.equal(res.verified, true);
    assert.deepEqual(res.detectedAmounts, [14900]);
    assert.equal(res.utr, '123456789012');
  });

  it('reads rotated (90 and 180 degree) screenshots via the orientation fallback', async () => {
    for (const angle of [90, 180]) {
      const res = await run(await sharp(await clean()).rotate(angle).png().toBuffer());
      assert.equal(res.verified, true, `rotation ${angle} should verify`);
      assert.deepEqual(res.detectedAmounts, [14900]);
    }
  });

  it('reads dark-mode screenshots', async () => {
    const res = await run(await sharp(await clean()).negate({ alpha: false }).png().toBuffer());
    assert.equal(res.verified, true);
  });

  it('flags a screenshot with a second amount (balance) as ambiguous instead of verifying it', async () => {
    const buf = await sharp(Buffer.from(receiptSvg(['₹149', '₹5,000']))).png().toBuffer();
    const res = await run(buf);
    assert.equal(res.verified, false);
    assert.equal(res.ambiguous.multipleAmounts, true);
  });

  it('never verifies a blurred or cropped screenshot with a wrong amount', async () => {
    const base = await clean();
    const meta = await sharp(base).metadata();
    const blurred = await run(await sharp(base).blur(2.5).png().toBuffer());
    const cropped = await run(await sharp(base).extract({ left: 0, top: Math.round(meta.height * 0.2), width: meta.width, height: meta.height - Math.round(meta.height * 0.2) }).png().toBuffer());
    for (const res of [blurred, cropped]) {
      assert.ok(!res.detectedAmounts.some((p) => p !== ORDER.amount), 'no wrong amount may be read as the payment amount');
    }
  });

  after(async () => {
    await terminateOcrWorker();
  });
});
