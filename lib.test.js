import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitArticles, buildIndex, search, ocrImages, askGemini, expandQuery, checkQuotes } from './docs/core.js';

// Giả lập Gemini theo model: status[model] = mã lỗi HTTP; model không có trong status thì trả lời OK.
function fakeModels(status) {
  const tried = [];
  globalThis.fetch = async url => {
    const m = decodeURIComponent(url.split('/models/')[1].split(':')[0]);
    tried.push(m);
    if (status[m]) return new Response('lỗi', { status: status[m] });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'trả lời' }] } }] }));
  };
  return tried;
}
const hit = [{ law: 'L', title: 'Điều 1', text: 'x' }];

test('model hết lượt thì tự chuyển sang model miễn phí kế tiếp', async () => {
  const tried = fakeModels({ 'gemini-3.8-flash': 429, 'gemini-4-hydrogen': 404 });
  assert.deepEqual(await askGemini('hỏi', hit, 'key'), { text: 'trả lời', model: 'gemini-3.6-flash' });
  assert.deepEqual(tried, ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.6-flash']);
});

test('model tự chọn được thử trước, không thử lặp lại', async () => {
  const tried = fakeModels({ 'gemini-3.6-flash': 429 });
  assert.equal((await askGemini('hỏi', hit, 'key', 'gemini-3.6-flash')).model, 'gemini-3.8-flash');
  assert.deepEqual(tried, ['gemini-3.6-flash', 'gemini-3.8-flash']);
});

test('tất cả model hết lượt thì báo lỗi dễ hiểu', async () => {
  fakeModels({ 'gemini-3.8-flash': 429, 'gemini-4-hydrogen': 429, 'gemini-3.6-flash': 429, 'gemini-3.5-flash-lite': 503 });
  await assert.rejects(askGemini('hỏi', hit, 'key'), /Tất cả model miễn phí đều đang hết lượt/);
});

test('key sai thì báo lỗi ngay, không đổi model', async () => {
  const tried = fakeModels({ 'gemini-3.8-flash': 400 });
  await assert.rejects(askGemini('hỏi', hit, 'key'), /Gemini lỗi 400/);
  assert.deepEqual(tried, ['gemini-3.8-flash']);
});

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

test('AI đổi câu hỏi đời thường giúp tìm trúng Điều luật', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ly hôn, tòa án, vợ chồng' }] } }] }));
  const idx = buildIndex(splitArticles(sample, 'Luật mẫu'));
  assert.equal(search(idx, 'bỏ nhau').length, 0);
  const terms = await expandQuery('bỏ nhau', 'key');
  assert.equal(terms, 'ly hôn, tòa án, vợ chồng');
  assert.equal(search(idx, 'bỏ nhau\n' + terms)[0].title, 'Điều 3. Ly hôn');
});

test('AI lỗi hoặc chưa có key thì vẫn tìm bằng câu hỏi gốc', async () => {
  globalThis.fetch = async () => new Response('lỗi', { status: 400 });
  assert.equal(await expandQuery('hỏi', 'key'), '');
  assert.equal(await expandQuery('hỏi', ''), '');
});

test('kiểm tra trích dẫn: phát hiện câu AI chép sai', () => {
  const law = ['Điều 2. Thừa kế\n1. Thời hiệu yêu cầu chia di sản thừa kế là 30 năm.\n2. Người thừa kế có quyền từ chối nhận di sản.'];
  const answer = `Theo [1]: “Thời hiệu yêu cầu chia   di sản thừa kế là 30 năm.” Ngoài ra "Người thừa kế ... từ chối nhận di sản". Nhưng “Thời hiệu yêu cầu chia di sản là 10 năm”.`;
  assert.deepEqual(checkQuotes(answer, law), [
    { quote: 'Thời hiệu yêu cầu chia   di sản thừa kế là 30 năm.', found: true },
    { quote: 'Người thừa kế ... từ chối nhận di sản', found: true },
    { quote: 'Thời hiệu yêu cầu chia di sản là 10 năm', found: false },
  ]);
  assert.deepEqual(checkQuotes('Không có trích dẫn, chỉ "ngắn".', law), []);
});
