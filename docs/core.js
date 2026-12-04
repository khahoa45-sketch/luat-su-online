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

export async function askGemini(question, hits, key, model = 'gemini-3.5-flash-lite') {
  if (!key || !hits.length) return null;
  const excerpts = hits.map((h, i) => `[${i + 1}] ${h.law} — ${h.title}\n${h.text.slice(0, 4000)}`).join('\n\n');
  const prompt = `Bạn là trợ lý pháp lý Việt Nam. CHỈ dựa vào các trích đoạn văn bản luật dưới đây để trả lời câu hỏi.
- Trả lời ngắn gọn, đúng trọng tâm, bằng tiếng Việt.
- Mỗi ý phải ghi nguồn dạng [số] theo trích đoạn, và trích nguyên văn câu luật quan trọng nhất trong ngoặc kép.
- Nếu trích đoạn không đủ để trả lời, nói rõ "Không tìm thấy quy định phù hợp trong dữ liệu đã nạp". Không được bịa điều luật.

TRÍCH ĐOẠN:
${excerpts}

CÂU HỎI: ${question}`;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  if (!res.ok) throw new Error(`Gemini lỗi ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || null;
}
