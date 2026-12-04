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
export const FREE_MODELS = ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const chain = model => [...new Set([model || FREE_MODELS[0], ...FREE_MODELS])];

// Trả về { text, model } — model là model đã thực sự trả lời.
export async function askGemini(question, hits, key, model) {
  if (!key || !hits.length) return null;
  const excerpts = hits.map((h, i) => `[${i + 1}] ${h.law} — ${h.title}\n${h.text.slice(0, 4000)}`).join('\n\n');
  const prompt = `Bạn là trợ lý pháp lý Việt Nam. CHỈ dựa vào các trích đoạn văn bản luật dưới đây để trả lời câu hỏi.
- Trả lời ngắn gọn, đúng trọng tâm, bằng tiếng Việt.
- Mỗi ý phải ghi nguồn dạng [số] theo trích đoạn, và trích nguyên văn câu luật quan trọng nhất trong ngoặc kép “...”, chép đúng từng chữ.
- Chỉ dùng ngoặc kép cho câu trích nguyên văn từ trích đoạn, không dùng cho việc khác.
- Nếu trích đoạn không đủ để trả lời, nói rõ là không tìm thấy quy định phù hợp trong dữ liệu đã nạp. Không được bịa điều luật.

TRÍCH ĐOẠN:
${excerpts}

CÂU HỎI: ${question}`;
  const r = await callGemini([{ text: prompt }], key, model);
  return { text: r.text || null, model: r.model };
}

// Đổi câu hỏi đời thường thành thuật ngữ luật để tìm trúng Điều hơn ("bỏ vợ" → "ly hôn").
// Lỗi thì trả về '' để app vẫn tìm bằng câu hỏi gốc.
export async function expandQuery(question, key, model) {
  if (!key) return '';
  const prompt = `Câu hỏi pháp lý dưới đây có thể dùng từ ngữ đời thường. Hãy liệt kê các thuật ngữ pháp lý tiếng Việt có khả năng xuất hiện trong văn bản luật liên quan (tên chế định, từ đồng nghĩa trong luật). Chỉ trả về MỘT dòng, tối đa 15 cụm từ, cách nhau bởi dấu phẩy, không giải thích.

CÂU HỎI: ${question}`;
  try { return (await callGemini([{ text: prompt }], key, model)).text.split('\n')[0].trim(); } catch { return ''; }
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
async function callGemini(parts, key, model, retries = 0, wait = ms => new Promise(r => setTimeout(r, ms))) {
  let last = '';
  for (let round = 0; round <= retries; round++) {
    if (round) await wait(15000 * round);
    for (const m of chain(model)) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts }] }),
      });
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
  const r = await callGemini([{ text: OCR_PROMPT }, ...images.map(i => ({ inlineData: i }))], key, model, 3);
  if (r.truncated && images.length > 1) {
    const out = [];
    for (const img of images) out.push(await ocrImages([img], key, model));
    return out.join('\n');
  }
  return r.text;
}
