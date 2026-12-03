// Chỉ để thử app trên máy tính. Khi dùng thật, app chạy hoàn toàn trên iPhone từ thư mục docs/ đưa lên web.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain' };
const root = path.resolve('docs');

http.createServer(async (req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html')));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': (types[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' }).end(body);
  } catch { res.writeHead(404).end('Không tìm thấy'); }
}).listen(process.env.PORT || 3000, () => console.log(`Mở http://localhost:${process.env.PORT || 3000}`));
