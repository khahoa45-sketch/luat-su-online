import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitArticles, buildIndex, search } from './docs/core.js';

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
