export const deliveryPhoto = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64',
);

// Pad the page content so the upload crosses the ordinary JSON request limit.
const page = 'BT /F1 18 Tf 35 100 Td (Signed by the demo receiving clerk) Tj ET\n' + ' '.repeat(80 * 1024);
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 160] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
];
let document = '%PDF-1.4\n';
const offsets = objects.map((object, index) => {
  const offset = document.length;
  document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  return offset;
});
const start = document.length;
document += 'xref\n0 6\n0000000000 65535 f \n';
for (const offset of offsets) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
document += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
export const signedDeliverySlip = Buffer.from(document);

export function deliveryUpload(receipt, { photo = deliveryPhoto, signedSlip = signedDeliverySlip } = {}) {
  const form = new FormData();
  form.set('receipt', JSON.stringify(receipt));
  form.set('photo', new Blob([photo], { type: 'image/png' }), 'receiving-dock.png');
  form.set('signed-slip', new Blob([signedSlip], { type: 'application/pdf' }), 'signed-slip.pdf');
  return form;
}
