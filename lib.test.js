import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitArticles, buildIndex, search, ocrImages } from './docs/core.js';

// Giả lập Gemini: trả lời lần lượt theo danh sách, ghi lại số ảnh mỗi lần gửi.
function fakeGemini(replies) {
  const calls = [];
  globalThis.fetch = async (url, opt) => {
    calls.push(JSON.parse(opt.body).contents[0].parts.filter(p => p.inlineData).length);
    const [text, finishReason] = replies.shift();
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason }] }));
  };
  return calls;
}
const img = { mimeType: 'image/jpeg', data: 'AAAA' };

test('đọc ảnh: gửi cả nhóm ảnh một lần', async () => {
  const calls = fakeGemini([['Điều 1. A\nĐiều 2. B', 'STOP']]);
  assert.equal(await ocrImages([img, img], 'key'), 'Điều 1. A\nĐiều 2. B');
  assert.deepEqual(calls, [2]);
});

test('đọc ảnh: bị cụt vì quá dài thì đọc lại từng ảnh', async () => {
  const calls = fakeGemini([['Điều 1. cụt', 'MAX_TOKENS'], ['Điều 1. A', 'STOP'], ['Điều 2. B', 'STOP']]);
  assert.equal(await ocrImages([img, img], 'key'), 'Điều 1. A\nĐiều 2. B');
  assert.deepEqual(calls, [2, 1, 1]);
});

test('đọc ảnh: chưa có key thì báo lỗi rõ ràng', async () => {
  await assert.rejects(ocrImages([img], ''), /Cần nhập key Gemini/);
});

// Văn bản giả lập chỉ để kiểm tra, không phải nội dung luật thật.
const sample = `LUẬT MẪU
Chương I
Điều 1. Phạm vi điều chỉnh
Luật này quy định về hợp đồng mua bán.
Điều 2. Thừa kế
1. Thời hiệu yêu cầu chia di sản thừa kế là 30 năm.
2. Người thừa kế có quyền từ chối nhận di sản.
Điều 3. Ly hôn
Vợ chồng có quyền yêu cầu tòa án giải quyết ly hôn.`;

test('tách đúng từng Điều', () => {
  const a = splitArticles(sample, 'Luật mẫu');
  assert.equal(a.length, 3);
  assert.equal(a[1].title, 'Điều 2. Thừa kế');
  assert.match(a[1].text, /30 năm/);
});

test('không có "Điều" thì cắt theo đoạn', () => {
  const a = splitArticles('Đoạn một.\n\nĐoạn hai.', 'X');
  assert.equal(a.length, 1);
  assert.equal(a[0].title, 'Đoạn 1');
});

test('tìm đúng điều luật liên quan', () => {
  const idx = buildIndex(splitArticles(sample, 'Luật mẫu'));
  assert.equal(search(idx, 'chia di sản thừa kế mất bao lâu')[0].title, 'Điều 2. Thừa kế');
  assert.equal(search(idx, 'muốn ly hôn thì làm sao')[0].title, 'Điều 3. Ly hôn');
  assert.equal(search(idx, 'xyz').length, 0);
});
