const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { verifyPaymentProof, evaluateOcrPasses } = require('../lib/paymentProofVerifier');

async function makeSyntheticReceiptPng({ bg = '#ffffff', textColor = '#111111', title, amount, toLine, utr, dateLine, status = 'Completed' }) {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="520" height="420">
      <rect width="520" height="420" fill="${bg}"/>
      <text x="260" y="55" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="${textColor}">${title}</text>
      <text x="260" y="120" text-anchor="middle" font-family="Arial, sans-serif" font-size="44" font-weight="bold" fill="${textColor}">${amount}</text>
      <text x="260" y="165" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" fill="${textColor}">${status}</text>
      <text x="40" y="230" font-family="Arial, sans-serif" font-size="20" fill="${textColor}">${toLine}</text>
      <text x="40" y="275" font-family="Arial, sans-serif" font-size="20" fill="${textColor}">UPI transaction ID: ${utr}</text>
      <text x="40" y="320" font-family="Arial, sans-serif" font-size="20" fill="${textColor}">${dateLine}</text>
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

(async () => {
  // Local uploaded proof regression checks (run when local uploads/*.jpg fixtures exist)
  const sampleFile = (name) => path.join(__dirname, '..', 'uploads', name);

  if (fs.existsSync(sampleFile('order_43370b75a555ba99.jpg'))) {
    // 1. Real BHIM screenshot against differing shop UPI (must flag receiver mismatch, yet extract ₹1 only)
    const bhimBuf = fs.readFileSync(sampleFile('order_43370b75a555ba99.jpg'));
    const realMismatch = await verifyPaymentProof({
      buffer: bhimBuf,
      order: { orderId: 'test_real_1', amount: 100 },
      configuredUpiId: '8281286821@upi',
      existingOrders: {},
    });
    console.log('1. BHIM vs 8281286821@upi:', { verified: realMismatch.verified, detectedAmounts: realMismatch.detectedAmounts, utr: realMismatch.utr, failures: realMismatch.failures });
    assert.strictEqual(realMismatch.statusOk, true);
    assert.deepStrictEqual(realMismatch.detectedAmounts, [100]);
    assert.strictEqual(realMismatch.utr, '171628254427');
    assert.strictEqual(realMismatch.payee.status, 'mismatch');
    assert.strictEqual(realMismatch.verified, false);
  }

  if (fs.existsSync(sampleFile('order_05e853db3da80e49.jpg'))) {
    // 2. Real Google Pay screenshot against configured 9947432711@fam
    const gpayRealBuf = fs.readFileSync(sampleFile('order_05e853db3da80e49.jpg'));
    const gpayRealPass = await verifyPaymentProof({
      buffer: gpayRealBuf,
      order: { orderId: 'test_gpay_real', amount: 100 },
      configuredUpiId: '9947432711@fam',
      existingOrders: {},
    });
    console.log('2. Real GPay ₹1 vs 9947432711@fam:', { verified: gpayRealPass.verified, detectedAmounts: gpayRealPass.detectedAmounts, utr: gpayRealPass.utr, payee: gpayRealPass.payee.reason });
    assert.strictEqual(gpayRealPass.verified, true);
    assert.deepStrictEqual(gpayRealPass.detectedAmounts, [100]);
    assert.strictEqual(gpayRealPass.utr, '670738774894');
  }

  if (fs.existsSync(sampleFile('order_4cec08758820e7f0.jpg'))) {
    // 3. Real BHIM screenshot #2 against 9947432711@fam — must extract ONLY [100] (no 2100/800)
    const bhim2Buf = fs.readFileSync(sampleFile('order_4cec08758820e7f0.jpg'));
    const bhim2Pass = await verifyPaymentProof({
      buffer: bhim2Buf,
      order: { orderId: 'test_bhim2_real', amount: 100 },
      configuredUpiId: '9947432711@fam',
      existingOrders: {},
    });
    console.log('3. Real BHIM2 ₹1 vs 9947432711@fam:', { verified: bhim2Pass.verified, detectedAmounts: bhim2Pass.detectedAmounts, utr: bhim2Pass.utr });
    assert.strictEqual(bhim2Pass.verified, true);
    assert.deepStrictEqual(bhim2Pass.detectedAmounts, [100]);
    assert.strictEqual(bhim2Pass.utr, '174747038437');
  }

  if (fs.existsSync(sampleFile('order_e615460bb04c8762.jpg'))) {
    // 4. Quick popup receipt with no UTR — detects ₹1 and payee, requires manual confirmation due to missing UTR
    const noUtrBuf = fs.readFileSync(sampleFile('order_e615460bb04c8762.jpg'));
    const noUtrRes = await verifyPaymentProof({
      buffer: noUtrBuf,
      order: { orderId: 'test_no_utr', amount: 100 },
      configuredUpiId: '9947432711@fam',
      existingOrders: {},
    });
    console.log('4. GPay quick summary (no UTR):', { verified: noUtrRes.verified, detectedAmounts: noUtrRes.detectedAmounts, failures: noUtrRes.failures });
    assert.strictEqual(noUtrRes.verified, false);
    assert.deepStrictEqual(noUtrRes.detectedAmounts, [100]);
    assert.strictEqual(noUtrRes.payee.matched, true);
  }

function formatFreshIstDateLine(offsetMs = -10 * 60 * 1000) {
  const istMs = Date.now() + offsetMs + 5.5 * 3600 * 1000;
  const d = new Date(istMs);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let h = d.getUTCHours();
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h}:${m} ${ampm}`;
}

  // 5. Synthetic Google Pay light-mode screenshot (₹149 = 14900 paise)
  const gpayBuf = await makeSyntheticReceiptPng({
    title: 'Google Pay',
    amount: 'Rs. 149.00',
    toLine: 'Paid to 8281286821@upi',
    utr: '434218765432',
    dateLine: formatFreshIstDateLine(),
  });
  const gpayRes = await verifyPaymentProof({
    buffer: gpayBuf,
    order: { orderId: 'test_gpay', amount: 14900 },
    configuredUpiId: '8281286821@upi',
    existingOrders: {},
  });
  console.log('5. Synthetic GPay Rs.149:', { verified: gpayRes.verified, utr: gpayRes.utr, payee: gpayRes.payee.reason });
  assert.strictEqual(gpayRes.verified, true);
  assert.strictEqual(gpayRes.utr, '434218765432');

  // 6. Reject duplicate UTR replay
  const dupUtr = await verifyPaymentProof({
    buffer: gpayBuf,
    order: { orderId: 'test_gpay_dup', amount: 14900 },
    configuredUpiId: '8281286821@upi',
    existingOrders: {
      old_1: { orderId: 'old_1', status: 'fulfilled', utr: '434218765432', proofHash: 'other_hash' },
    },
  });
  assert.strictEqual(dupUtr.verified, false);
  assert.strictEqual(dupUtr.duplicateUtr, true);

  // 7. Reject failed payment screenshot even with right amount & UPI
  const failedRes = evaluateOcrPasses(
    [{ name: 'test', text: 'Transaction Failed\nRs. 149.00\nPaid to 8281286821@upi\nUTR: 555666777888\n7 Dec 2026, 5:20 pm' }],
    {
      expectedPaise: 14900,
      configuredUpiId: '8281286821@upi',
      proofHash: 'hash_fail',
      existingOrders: {},
      currentOrderId: 'test_fail',
      nowMs: Date.UTC(2026, 11, 7, 12, 0, 0),
    }
  );
  assert.strictEqual(failedRes.verified, false);
  assert.strictEqual(failedRes.statusOk, false);

  // 8. Reject wrong amount (₹149 screenshot uploaded for ₹21 order, or ₹1 screenshot for ₹21 order)
  const wrongAmtBuf = fs.existsSync(sampleFile('order_4cec08758820e7f0.jpg'))
    ? fs.readFileSync(sampleFile('order_4cec08758820e7f0.jpg'))
    : gpayBuf;
  const wrongAmt21 = await verifyPaymentProof({
    buffer: wrongAmtBuf,
    order: { orderId: 'test_wrong_21', amount: 2100 },
    configuredUpiId: fs.existsSync(sampleFile('order_4cec08758820e7f0.jpg')) ? '9947432711@fam' : '8281286821@upi',
    existingOrders: {},
  });
  assert.strictEqual(wrongAmt21.verified, false);
  assert.strictEqual(wrongAmt21.amountMatched, false);

  console.log('ALL OCR PROOF VERIFIER TESTS PASSED');
  process.exit(0);
})();
