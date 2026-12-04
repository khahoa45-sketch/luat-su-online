// Lõi xử lý: chạy được cả trên trình duyệt (iPhone) và Node (để test).

// Tách văn bản thành từng "Điều". Văn bản không có "Điều" thì cắt theo đoạn ~1500 ký tự.
export function splitArticles(text, law) {
  text = text.normalize('NFC').replace(/Ð/g, 'Đ').replace(/\r/g, '');
  const parts = text.split(/^(?=[ \t]*Điều\s+\d+[a-zđ]?\s*[.:])/mu)
    .filter(p => /^\s*Điều\s+\d+/u.test(p))
    .map(p => p.trim());
  if (parts.length) return parts.map(t => ({ law, title: t.split('\n')[0].trim(), text: t }));

  const chunks = [];
  let cur = '';
  for (const para of text.split(/\n\s*\n/)) {
    if (cur && cur.length + para.length > 1500) { chunks.push(cur); cur = ''; }
    cur += (cur ? '\n\n' : '') + para.trim();
  }
  if (cur.trim()) chunks.push(cur);
  return chunks.map((t, i) => ({ law, title: `Đoạn ${i + 1}`, text: t }));
}

// Tiếng Việt: từ thường gồm 2 âm tiết ("hợp đồng", "thừa kế") nên dùng cả cặp âm tiết liền nhau.
const words = s => s.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
export const terms = s => { const w = words(s); return [...w, ...w.slice(1).map((x, i) => w[i] + '_' + x)]; };

// BM25
export function buildIndex(docs) {
  const tf = docs.map(d => {
    const m = new Map();
    for (const t of terms(d.law + '\n' + d.text)) m.set(t, (m.get(t) || 0) + 1);
    return m;
  });
  const len = tf.map(m => [...m.values()].reduce((a, b) => a + b, 0));
  const avg = len.reduce((a, b) => a + b, 0) / (len.length || 1);
  const df = new Map();
  for (const m of tf) for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);
  return { docs, tf, len, avg, df };
}

export function search(idx, query, k = 5) {
  const N = idx.docs.length;
  const qs = [...new Set(terms(query))];
  return idx.docs
    .map((d, i) => {
      let score = 0;
      for (const t of qs) {
        const f = idx.tf[i].get(t);
        if (!f) continue;
        const n = idx.df.get(t);
        score += Math.log(1 + (N - n + 0.5) / (n + 0.5)) * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * idx.len[i] / idx.avg));
      }
      return { ...d, score };
    })
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// Model miễn phí, xếp theo thứ tự ưu tiên. Model đang dùng hết lượt thì app tự chuyển sang model kế tiếp.
// shortcut: danh sách viết tay theo bảng giá Google ngày 2026-12-04, cần sửa khi Google đổi model miễn phí.
export const FREE_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
const chain = model => [...new Set([model || FREE_MODELS[0], ...FREE_MODELS])];
// Việc nhẹ (phân tích câu hỏi, nhận diện văn bản) dùng model "lite": mặc định chỉ suy nghĩ tối thiểu nên trả lời nhanh.
// Model chính (3.8 flash) suy nghĩ mức trung bình, 4-hydrogen mức cao, nên chậm hơn nhiều.
const FAST_MODEL = 'gemini-3.5-flash-lite';

// history: [{ q, a }] các lượt hỏi đáp trước trong cùng chủ đề, để hiểu câu hỏi tiếp ("nếu quá hạn thì sao?").
const historyText = history => history.length
  ? 'CÁC CÂU HỎI TRƯỚC TRONG CÙNG CHỦ ĐỀ:\n' + history.map(h => `Hỏi: ${h.q}\nĐáp: ${(h.a || '').slice(0, 1500)}`).join('\n\n') + '\n\n'
  : '';

// Trả về { text, model } — model là model đã thực sự trả lời.
export async function askGemini(question, hits, key, model, history = []) {
  if (!key || !hits.length) return null;
  const excerpts = hits.map((h, i) => `[${i + 1}] ${h.law} — ${h.title}\n${h.text.slice(0, 4000)}`).join('\n\n');
  const prompt = `Bạn là trợ lý pháp lý Việt Nam. CHỈ dựa vào các trích đoạn văn bản luật dưới đây để trả lời câu hỏi.
- Trả lời ngắn gọn, đúng trọng tâm, bằng tiếng Việt.
- Mỗi ý phải ghi nguồn dạng [số] theo trích đoạn, và trích nguyên văn câu luật quan trọng nhất trong ngoặc kép “...”, chép đúng từng chữ.
- Chỉ dùng ngoặc kép cho câu trích nguyên văn từ trích đoạn, không dùng cho việc khác.
- Nếu trích đoạn không đủ để trả lời, nói rõ là không tìm thấy quy định phù hợp trong dữ liệu đã nạp. Không được bịa điều luật.

${historyText(history)}TRÍCH ĐOẠN:
${excerpts}

CÂU HỎI: ${question}`;
  const r = await callGemini([{ text: prompt }], key, model);
  return { text: r.text || null, model: r.model };
}

// Đổi câu hỏi đời thường thành thuật ngữ luật để tìm trúng Điều hơn ("bỏ vợ" → "ly hôn").
// Lỗi thì trả về '' để app vẫn tìm bằng câu hỏi gốc.
export async function expandQuery(question, key, model, history = []) {
  if (!key) return '';
  const prompt = `Câu hỏi pháp lý dưới đây có thể dùng từ ngữ đời thường, và có thể là câu hỏi tiếp theo của các câu hỏi trước. Hãy liệt kê các thuật ngữ pháp lý tiếng Việt có khả năng xuất hiện trong văn bản luật liên quan (tên chế định, từ đồng nghĩa trong luật). Chỉ trả về MỘT dòng, tối đa 15 cụm từ, cách nhau bởi dấu phẩy, không giải thích.

${historyText(history)}CÂU HỎI: ${question}`;
  try { return (await callGemini([{ text: prompt }], key, FAST_MODEL, { timeoutMs: 15000 })).text.split('\n')[0].trim(); } catch { return ''; }
}

// Đọc phần đầu văn bản để lấy số hiệu, tên, ngày ban hành, ngày hiệu lực.
// Trả về object (trường nào không có thì là '') hoặc null nếu AI không trả lời được.
const INFO_FIELDS = ['so_hieu', 'ten', 'co_quan', 'ngay_ban_hanh', 'ngay_hieu_luc'];
export async function identifyLaw(text, key, model) {
  const prompt = `Đây là phần đầu một văn bản pháp luật Việt Nam. Trả về DUY NHẤT một đối tượng JSON với các khoá:
"so_hieu" (số hiệu văn bản, ví dụ 91/2015/QH13), "ten" (tên đầy đủ của văn bản), "co_quan" (cơ quan ban hành), "ngay_ban_hanh" (dd/mm/yyyy), "ngay_hieu_luc" (dd/mm/yyyy).
Chỉ lấy thông tin có ghi trong văn bản; không có thì để chuỗi rỗng "". Không đoán.

VĂN BẢN:
${text.slice(0, 3000)}`;
  try {
    const raw = (await callGemini([{ text: prompt }], key, FAST_MODEL, { timeoutMs: 30000 })).text.match(/\{[\s\S]*\}/);
    const obj = JSON.parse(raw[0]);
    return Object.fromEntries(INFO_FIELDS.map(k => [k, typeof obj[k] === 'string' ? obj[k].trim().slice(0, 300) : '']));
  } catch { return null; }
}

// Giải thích một Điều luật bằng lời dễ hiểu cho người không học luật.
export async function explainArticle(article, key, model) {
  const prompt = `Giải thích Điều luật dưới đây bằng tiếng Việt đơn giản cho người không học luật:
- Nói ngắn gọn Điều này quy định gì, ai phải làm gì hoặc được làm gì.
- Cho 1 ví dụ tình huống đời thường.
- Không thêm quy định nào ngoài nội dung Điều này. Không dùng định dạng markdown.

${article.law} — ${article.text.slice(0, 4000)}`;
  const r = await callGemini([{ text: prompt }], key, model);
  return { text: r.text, model: r.model };
}

// Kiểm tra câu AI trích trong ngoặc kép có thật sự nằm trong văn bản luật không.
// Trả về [{ quote, found }]. Câu trích có "..." thì từng đoạn phải có trong văn bản.
const norm = s => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').replace(/^[\s.,;:]+|[\s.,;:]+$/g, '');
export function checkQuotes(answer, texts) {
  const hay = norm(texts.join('\n'));
  const out = [];
  for (const [, quote] of answer.matchAll(/[“"]([^”"]{15,}?)[”"]/g)) {
    const pieces = quote.split(/\.{3}|…/).map(norm).filter(p => p.length >= 10);
    if (pieces.length) out.push({ quote: quote.trim(), found: pieces.every(p => hay.includes(p)) });
  }
  return out;
}

// Model hết lượt (429), quá tải (503) hoặc đã bị Google gỡ (404) thì thử model miễn phí kế tiếp.
// retries: số vòng thử lại cả danh sách (có chờ) khi mọi model đều hết lượt — dùng cho việc đọc ảnh dài.
// timeoutMs: chờ tối đa bao lâu mỗi lần gọi, để app không bị treo khi mạng hoặc Google không phản hồi.
async function callGemini(parts, key, model, { retries = 0, timeoutMs = 90000, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let last = '';
  for (let round = 0; round <= retries; round++) {
    if (round) await wait(15000 * round);
    for (const m of chain(model)) {
      let res;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ parts }] }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (e.name === 'TimeoutError') throw new Error(`AI phản hồi quá lâu (hơn ${timeoutMs / 1000} giây). Kiểm tra mạng rồi thử lại.`);
        throw new Error('Không kết nối được tới Gemini. Kiểm tra mạng rồi thử lại.');
      }
      if ([404, 429, 503].includes(res.status)) { last = `${m} lỗi ${res.status}`; continue; }
      if (!res.ok) throw new Error(`Gemini lỗi ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const c = (await res.json()).candidates?.[0];
      return { text: c?.content?.parts?.map(p => p.text || '').join('') || '', truncated: c?.finishReason === 'MAX_TOKENS', model: m };
    }
  }
  throw new Error(`Tất cả model miễn phí đều đang hết lượt hoặc quá tải (${last}). Hãy thử lại sau ít phút; nếu hết lượt trong ngày thì lượt mới có lại khoảng 15h chiều giờ Việt Nam.`);
}

const OCR_PROMPT = `Đây là ảnh các trang văn bản pháp luật tiếng Việt. Hãy chép lại NGUYÊN VĂN toàn bộ chữ theo đúng thứ tự trang.
- Giữ đúng dấu tiếng Việt, số hiệu, ngày tháng, con số.
- Mỗi "Chương", "Điều", "khoản" bắt đầu ở một dòng mới như bản gốc.
- Không thêm, không bớt, không tóm tắt, không giải thích, không dùng định dạng markdown. Chỉ trả về văn bản.`;

// images: [{ mimeType, data (base64) }]. Nếu Gemini chép bị cụt vì quá dài thì chép lại từng ảnh một.
export async function ocrImages(images, key, model) {
  if (!key) throw new Error('Cần nhập key Gemini (mục Cài đặt AI) để đọc file dạng ảnh');
  const r = await callGemini([{ text: OCR_PROMPT }, ...images.map(i => ({ inlineData: i }))], key, model, { retries: 3, timeoutMs: 180000 });
  if (r.truncated && images.length > 1) {
    const out = [];
    for (const img of images) out.push(await ocrImages([img], key, model));
    return out.join('\n');
  }
  return r.text;
}
