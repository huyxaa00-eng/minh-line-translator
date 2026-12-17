# Minh LINE Translator — Cloudflare Worker (v2)

Webhook LINE tự động dịch tin nhắn văn bản sang tiếng Việt. Bản này bổ sung nhiều provider dịch nối tiếp, timeout, cache KV tùy chọn, xử lý lỗi webhook và log chẩn đoán.

## Cấu trúc
- `src/index.js` — Worker webhook, xác thực chữ ký LINE, dịch và trả lời.
- `wrangler.toml` — cấu hình Worker.

## Thiết lập bắt buộc
Cloudflare Dashboard → Workers & Pages → `minh-line-translator` → Settings → Variables and Secrets:

- `LINE_CHANNEL_SECRET` — Secret từ LINE Developers.
- `LINE_CHANNEL_ACCESS_TOKEN` — Secret access token của LINE Messaging API.

Không đặt token/secret trong source hoặc GitHub. Nếu từng bị lộ, hãy revoke và tạo mới.

## API dịch và thứ tự fallback
Worker thử lần lượt:
1. Google Cloud Translation (nếu đặt `GOOGLE_TRANSLATE_API_KEY`)
2. DeepL (nếu đặt `DEEPL_AUTH_KEY`)
3. Google Web Translate (không key, có thể bị rate-limit)
4. Lingva public instance 1
5. Lingva public instance 2
6. MyMemory

Provider lỗi HTTP, timeout hoặc trả kết quả rỗng sẽ được ghi log và chuyển provider tiếp theo. Không có dịch vụ miễn phí công khai nào đảm bảo luôn hoạt động; Google Web và các public instance có thể thay đổi/chặn truy cập. Để ổn định production, nên cấu hình Google Cloud Translation hoặc DeepL API.

### Tùy chọn API trả phí
- `GOOGLE_TRANSLATE_API_KEY` — Google Cloud Translation API đã bật và có billing.
- `DEEPL_AUTH_KEY` — DeepL API key. Key Free thường kết thúc bằng `:fx`, Worker tự chọn endpoint Free.

## Cache KV (tùy chọn)
Cache giúp giảm lượt gọi dịch lặp lại, giảm nguy cơ HTTP 429.
1. Wrangler: tạo namespace:
   `npx wrangler kv namespace create TRANSLATION_CACHE`
2. Copy namespace ID vào `wrangler.toml` trong binding bên dưới.
3. Hoặc tạo KV binding tên `TRANSLATION_CACHE` trong Dashboard → Settings → Bindings.

Nếu không cấu hình KV, bot vẫn chạy bình thường, chỉ không cache kết quả.

## Triển khai bằng Cloudflare Dashboard
1. Upload các file source lên GitHub hoặc tạo Worker mới, dán `src/index.js`.
2. Deploy.
3. Thêm 2 Secret bắt buộc và các API key tùy chọn.
4. LINE Developers → Messaging API → Webhook URL:
   `https://<worker-name>.<account-subdomain>.workers.dev/callback`
5. Save → Verify → bật Use webhook.

## Kiểm tra
- `GET /` trả JSON trạng thái dịch vụ.
- `GET /health` trả health status.
- `POST /callback` chỉ chấp nhận webhook LINE có chữ ký hợp lệ.

## Log
Cloudflare Dashboard → Worker → Observability → Logs. Tìm:
- `TRANSLATE_PROVIDER_FAILED` — provider và lỗi (429/403/timeout…)
- `TRANSLATE_SUCCESS` — provider thành công
- `TRANSLATE_ALL_PROVIDERS_FAILED` — toàn bộ dịch vụ lỗi
- `LINE_REPLY_FAILED` — lỗi gửi phản hồi LINE

Không ghi nội dung tin nhắn người dùng vào log.

## Lưu ý
- LINE reply token chỉ dùng một lần và có thời hạn ngắn. Worker chỉ thực hiện một lần reply cho mỗi event.
- Worker trả lời tin nhắn text; không tự dịch ảnh, sticker, audio hoặc file.
- Google Web Translate/MyMemory/Lingva là endpoint công khai, không có SLA và có thể thay đổi giới hạn.
