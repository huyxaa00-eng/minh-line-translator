# Minh LINE Translator (Cloudflare Worker)

Bot webhook LINE dịch tin nhắn văn bản sang tiếng Việt, chạy trên Cloudflare Workers.

## Cấu trúc
- `src/index.js` — Worker webhook và dịch
- `wrangler.toml` — cấu hình Wrangler

## Triển khai bằng Cloudflare Dashboard
1. Tạo repo GitHub và tải lên các file trong thư mục này.
2. Cloudflare Dashboard → Workers & Pages → Create → Worker, rồi Deploy.
3. Worker → Settings → Variables and Secrets, thêm hai biến dạng Secret:
   - `LINE_CHANNEL_SECRET`
   - `LINE_CHANNEL_ACCESS_TOKEN`
4. Save rồi Deploy lại.
5. LINE Developers → Messaging API → Webhook URL:
   `https://<worker-name>.<your-account-subdomain>.workers.dev/callback`
6. Save, Verify và bật Use webhook.

## Kiểm tra
Mở URL gốc của Worker, phải thấy:
`MINH LINE TRANSLATOR RUNNING`

Không đặt token/secret trong source code hoặc GitHub. Nếu token đã từng bị chia sẻ công khai, hãy thu hồi và tạo token mới.
